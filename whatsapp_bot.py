"""Optional, user-initiated WhatsApp Cloud API link checks."""

import hashlib
import hmac
import ipaddress
import json
import logging
import os
import re
import secrets
import time
import unicodedata
from collections import OrderedDict
from dataclasses import dataclass, field
from http.client import HTTPException
from itertools import islice
from pathlib import Path
from queue import Full, Queue
from threading import Lock, Thread
from urllib.error import HTTPError
from urllib.parse import parse_qsl, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from flask import Blueprint, Response, request

WEBHOOK_PATH = "/webhooks/whatsapp"
MAX_PAYLOAD_BYTES = 16 * 1024
MAX_LINK_LENGTH = 2048
MAX_MESSAGE_LENGTH = 4000
CUSTOMER_WINDOW_SECONDS = 24 * 60 * 60
GRAPH_ORIGIN = "https://graph.facebook.com"
API_ID = re.compile(r"[1-9][0-9]{4,29}")
SENDER_ID = re.compile(r"[1-9][0-9]{6,14}")
MESSAGE_ID = re.compile(r"wamid\.[A-Za-z0-9_+/=-]{1,240}")
DNS_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
SHORTENERS = {"bit.ly", "cutt.ly", "goo.gl", "is.gd", "ow.ly", "rb.gy", "rebrand.ly", "t.co", "tinyurl.com"}
REDIRECT_KEYS = {"continue", "destination", "next", "redirect", "redirect_uri", "redirect_url", "return", "target", "url"}
COMMAND = re.compile(r"(?:افحص|فحص|check)(?:[ \t]+([\s\S]+))?", re.IGNORECASE)
MESSAGE_COMMAND = re.compile(r"(?:رسالة|message)(?:\s+([\s\S]+))?", re.IGNORECASE)
MESSAGE_LINK = re.compile(r"(?:https?://|www\.)[^\s<>«»]+", re.IGNORECASE)
ARABIC_FOLD = str.maketrans("أإآٱىة", "اااايه", "ـ")
LOGGER = logging.getLogger(__name__)

VOICE_LINES = {
    "high": "رصدنا مؤشرات مرتفعة. لا تتبع الطلب ولا تشارك بياناتك. راجع الجهة من تطبيقها أو موقعها الرسمي.",
    "medium": "رصدنا مؤشرات تستدعي الحذر. تحقق من المرسل والجهة عبر قناة رسمية قبل اتخاذ إجراء.",
    "low": "لم نرصد مؤشرات قوية في المحتوى المرسل. هذه النتيجة ليست ضماناً للأمان. تحقق من المصدر.",
    "invalid": "تعذرت قراءة المحتوى. أرسل رابط ويب واحداً بعد كلمة افحص، أو أرسل النص بعد كلمتي افحص رسالة. احذف البيانات الحساسة قبل الإرسال.",
}
FORWARD_PROMPT = (
    "لا تنخدع: يمكنك إعادة توجيه رسالة نصية واحدة خلال خمس دقائق لتتلقى نتيجة تحليل بالعربية، "
    "وقد يصاحبها رد صوتي. إذا احتوت الرسالة على بيانات شخصية أو أسرار، احذفها والصق النص بعد «افحص رسالة» "
    "بدلاً من إعادة التوجيه. يمكنك ترك الطلب دون متابعة."
)
AUDIO_DIR = Path(__file__).resolve().with_name("_whatsapp_audio")
MAX_AUDIO_BYTES = 512 * 1024


@dataclass(frozen=True)
class WhatsAppSettings:
    phone_number_id: str
    business_account_id: str
    verify_token: str = field(repr=False)
    app_secret: str = field(repr=False)
    access_token: str = field(repr=False)
    graph_version: str = "v27.0"
    audio_enabled: bool = False

    def __post_init__(self):
        formats = {
            "WHATSAPP_PHONE_NUMBER_ID": (API_ID, self.phone_number_id),
            "WHATSAPP_BUSINESS_ACCOUNT_ID": (API_ID, self.business_account_id),
            "WHATSAPP_VERIFY_TOKEN": (r"[A-Za-z0-9_-]{24,128}", self.verify_token),
            "WHATSAPP_APP_SECRET": (r"[A-Za-z0-9]{24,128}", self.app_secret),
            "WHATSAPP_ACCESS_TOKEN": (r"[A-Za-z0-9._~+/=-]{20,4096}", self.access_token),
            "WHATSAPP_GRAPH_API_VERSION": (r"v[1-9][0-9]{0,2}\.0", self.graph_version),
        }
        for name, (pattern, value) in formats.items():
            if not re.fullmatch(pattern, value):
                raise ValueError(f"Invalid or missing {name}")

    @classmethod
    def from_env(cls, env):
        if env.get("WHATSAPP_ENABLED", "0") == "0":
            return None
        if env.get("WHATSAPP_ENABLED") != "1" or env.get("WHATSAPP_AUDIO_ENABLED", "0") not in {"0", "1"}:
            raise ValueError("WhatsApp enable settings must be 0 or 1")
        return cls(
            phone_number_id=env.get("WHATSAPP_PHONE_NUMBER_ID", ""),
            business_account_id=env.get("WHATSAPP_BUSINESS_ACCOUNT_ID", ""),
            verify_token=env.get("WHATSAPP_VERIFY_TOKEN", ""),
            app_secret=env.get("WHATSAPP_APP_SECRET", ""),
            access_token=env.get("WHATSAPP_ACCESS_TOKEN", ""),
            graph_version=env.get("WHATSAPP_GRAPH_API_VERSION", "v27.0"),
            audio_enabled=env.get("WHATSAPP_AUDIO_ENABLED") == "1",
        )


def inspect_link(link):
    if not link or len(link) > MAX_LINK_LENGTH or any(
        char.isspace() or char == "\\" or unicodedata.category(char).startswith("C") for char in link
    ):
        return "invalid", ()
    explicit_scheme = re.match(r"[a-z][a-z0-9+.-]*://", link, re.IGNORECASE)
    try:
        parsed = urlsplit(link if explicit_scheme else f"https://{link}")
        hostname = (parsed.hostname or "").rstrip(".").encode("idna").decode("ascii").lower()
        port = parsed.port
    except (UnicodeError, ValueError):
        return "invalid", ()
    if parsed.scheme not in {"https", "http"} or not hostname:
        return "invalid", ()

    try:
        address = ipaddress.ip_address(hostname)
    except ValueError:
        address = None
    labels = hostname.split(".")
    if address is None and (
        len(hostname) > 253 or ("." not in hostname and hostname != "localhost")
        or not all(DNS_LABEL.fullmatch(label) for label in labels)
    ):
        return "invalid", ()

    findings = []
    if parsed.username is not None:
        findings.append((65, "يتضمن العنوان بيانات اعتماد قد تجعل اسم الوجهة مربكاً."))
    if address:
        findings.append((30 if address.is_global else 65, "يستخدم الرابط عنواناً رقمياً للوجهة."))
    elif hostname == "localhost" or hostname.endswith((".localhost", ".local", ".internal", ".home.arpa")):
        findings.append((65, "يشير العنوان إلى اسم مخصص عادةً للشبكات الداخلية."))
    if parsed.scheme == "http":
        findings.append((30, "يستخدم الرابط اتصال HTTP غير مشفّر."))
    if port is not None and port != (443 if parsed.scheme == "https" else 80):
        findings.append((20, "يستخدم الرابط منفذاً غير معتاد للويب."))
    if hostname.removeprefix("www.") in SHORTENERS:
        findings.append((35, "الرابط مختصر والوجهة النهائية غير ظاهرة في العنوان."))
    if any(label.startswith("xn--") for label in labels):
        findings.append((30, "يتضمن اسم النطاق أحرفاً دولية. قارنه بدقة مع عنوان الجهة الرسمي."))
    try:
        query = parse_qsl(parsed.query, max_num_fields=32)
    except ValueError:
        query = []
        findings.append((20, "يحتوي الرابط على عدد كبير من المعاملات."))
    if any(key.lower() in REDIRECT_KEYS and value.lower().startswith(("http://", "https://", "//"))
           for key, value in query):
        findings.append((35, "يتضمن الرابط مؤشراً إلى إعادة التوجيه."))

    score = sum(weight for weight, _ in findings)
    level = "high" if score >= 60 else "medium" if score >= 30 else "low"
    return level, tuple(reason for _, reason in findings)


def selected_input(body):
    command = COMMAND.fullmatch(body.strip())
    if command:
        content = (command.group(1) or "").strip()
        selected = MESSAGE_COMMAND.fullmatch(content)
        if selected:
            message = (selected.group(1) or "").strip()
            return ("message", message) if message else ("permission", "")
        return "link", content
    return None, ""


def message_signal(terms):
    return re.compile(r"(?<!\w)(?:" + "|".join(terms) + r")(?!\w)")


DISCLOSE = message_signal(["ارسل", "ارسلوا", "اكتب", "ادخل", "شارك", "زودنا", "اعطنا", "يطلب", "مطلوب"])
SECRET = message_signal(["رمز التحقق", "رمز الدخول", "كلمه المرور", "بيانات البطاقه", "رقم البطاقه", "otp", "cvv"])
PROTECT = message_signal(["لا ترسل", "لا تشارك", "لا تدخل", "لن نطلب", "تجنب مشاركه", "لا تعطي"])
PRESSURE = message_signal(["عاجل", "الان", "فورا", "خلال ساعه", "اخر فرصه", "سيتم ايقاف", "تجميد الحساب"])
ACTION = message_signal(["اضغط", "افتح الرابط", "حدث بياناتك", "اعتمد", "اتصل"])
PAYMENT = message_signal(["ادفع", "حول", "التحويل", "سدد", "رسوم", "عربون", "دفعه"])
UNUSUAL = message_signal(["مقدما", "حساب شخصي", "قبل استلام", "رقم جديد", "خارج التطبيق", "رسوم التفعيل"])
REWARD = message_signal(["جائزه", "مكافاه", "ربحت", "فزت"])


def inspect_message(message):
    if not message or len(message) > MAX_MESSAGE_LENGTH:
        return "invalid", ()
    normalized = unicodedata.normalize("NFKC", message).casefold().translate(ARABIC_FOLD)
    normalized = "".join(char for char in normalized if unicodedata.category(char) not in {"Mn", "Cf"})
    findings = {}
    for sentence in re.split(r"[.!?؟؛\n]", normalized):
        sentence = " ".join(sentence.split())
        protective = PROTECT.search(sentence)
        disclosure = DISCLOSE.search(sentence)
        payment = PAYMENT.search(sentence)
        pressure = PRESSURE.search(sentence)
        if disclosure and SECRET.search(sentence) and not protective:
            findings["secret"] = (65, "ورد طلب لمشاركة رمز تحقق أو بيانات حساسة.")
        if payment and (pressure or UNUSUAL.search(sentence)) and not protective:
            findings["payment"] = (40, "ارتبط طلب دفع بضغط زمني أو بطريقة دفع تستدعي التحقق.")
        if pressure and (disclosure or payment or ACTION.search(sentence)) and not protective:
            findings["urgency"] = (30, "اجتمع ضغط زمني أو تهديد مع طلب إجراء.")
        if REWARD.search(sentence) and (payment or disclosure) and not protective:
            findings["reward"] = (35, "ارتبط وعد بجائزة أو مكافأة بطلب دفع أو مشاركة بيانات.")

    link_levels = {
        inspect_link(link.group(0).rstrip(".,!؟،);]"))[0]
        for link in islice(MESSAGE_LINK.finditer(message), 4)
    }
    if "high" in link_levels or "medium" in link_levels:
        findings["link"] = (60 if "high" in link_levels else 30, "رصدنا مؤشرات تستدعي الحذر في رابط داخل النص.")
    score = sum(weight for weight, _ in findings.values())
    level = "high" if score >= 60 else "medium" if score >= 30 else "low"
    return level, tuple(reason for _, reason in findings.values())


@dataclass(frozen=True)
class Reply:
    recipient: str = field(repr=False)
    timestamp: int
    level: str
    text: str


class ReplyLimits:
    """Bounded in-process limits with no stored phone numbers or message IDs."""

    DEDUP_SECONDS = 7 * 24 * 60 * 60
    MAX_SEEN = 8192
    WINDOW_SECONDS = 60
    MAX_PER_SENDER = 3
    MAX_TOTAL = 20
    FORWARD_SECONDS = 5 * 60
    MAX_PENDING_FORWARDS = 128

    def __init__(self):
        self.salt = secrets.token_bytes(32)
        self.lock = Lock()
        self.seen = OrderedDict()
        self.forward_permission = OrderedDict()
        self.sends_by_sender = {}
        self.window_end = 0
        self.sends = 0

    def sender_key(self, sender):
        return hmac.digest(self.salt, b"sender:" + sender.encode("ascii"), "sha256")

    def allow_forward(self, sender, requested_at):
        remaining = min(self.FORWARD_SECONDS, requested_at + self.FORWARD_SECONDS - time.time())
        if remaining <= 0:
            return False
        sender_key = self.sender_key(sender)
        with self.lock:
            self.forward_permission.pop(sender_key, None)
            if len(self.forward_permission) >= self.MAX_PENDING_FORWARDS:
                self.forward_permission.popitem(last=False)
            self.forward_permission[sender_key] = (time.monotonic() + remaining, requested_at)
        return True

    def accept(self, sender, message_id, timestamp, *, forwarded=False):
        sender_key = self.sender_key(sender)
        message_key = hmac.digest(self.salt, b"message:" + message_id.encode("ascii"), "sha256")
        with self.lock:
            now = time.monotonic()
            while self.seen and next(iter(self.seen.values())) <= now:
                self.seen.popitem(last=False)
            expired = [key for key, (expires, _) in self.forward_permission.items() if expires <= now]
            for key in expired:
                del self.forward_permission[key]
            if message_key in self.seen:
                return False
            if forwarded:
                permission = self.forward_permission.get(sender_key)
                if permission is None or not permission[1] <= timestamp < permission[1] + self.FORWARD_SECONDS:
                    return False
            if now >= self.window_end:
                self.window_end = now + self.WINDOW_SECONDS
                self.sends = 0
                self.sends_by_sender.clear()
            sender_count = self.sends_by_sender.get(sender_key, 0)
            if sender_count >= self.MAX_PER_SENDER or self.sends >= self.MAX_TOTAL:
                return False
            if len(self.seen) >= self.MAX_SEEN:
                self.seen.popitem(last=False)
            self.seen[message_key] = now + self.DEDUP_SECONDS
            self.sends_by_sender[sender_key] = sender_count + 1
            self.sends += 1
            if forwarded:
                self.forward_permission.pop(sender_key)
            return True


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class DeliveryError(Exception):
    """Generic failure. Provider responses and credentials never enter logs."""


class GraphClient:
    def __init__(self, settings, opener=None):
        self.base_url = f"{GRAPH_ORIGIN}/{settings.graph_version}/{settings.phone_number_id}"
        self.access_token = settings.access_token
        self.opener = opener or build_opener(NoRedirect())

    def _post(self, endpoint, body, content_type):
        outbound = Request(
            f"{self.base_url}/{endpoint}", data=body, method="POST",
            headers={"Authorization": f"Bearer {self.access_token}", "Content-Type": content_type},
        )
        try:
            with self.opener.open(outbound, timeout=4) as response:
                raw = response.read(8193)
            if len(raw) > 8192:
                raise DeliveryError("Graph API response too large")
            result = json.loads(raw)
            if not isinstance(result, dict):
                raise DeliveryError("Invalid Graph API response")
            return result
        except HTTPError as error:
            error.close()
            raise DeliveryError("Graph API rejected request") from None
        except (OSError, HTTPException, ValueError, RecursionError):
            raise DeliveryError("Graph API request failed") from None

    def send_message(self, reply, message_type, content):
        payload = {
            "messaging_product": "whatsapp",
            "recipient_type": "individual",
            "to": reply.recipient,
            "type": message_type,
            message_type: content,
        }
        result = self._post("messages", json.dumps(payload).encode("utf-8"), "application/json")
        if not isinstance(result.get("messages"), list) or not result["messages"]:
            raise DeliveryError("Graph API did not acknowledge the message")

    def send_audio(self, reply, audio):
        boundary = secrets.token_hex(24)
        headers = (
            f'--{boundary}\r\nContent-Disposition: form-data; name="messaging_product"\r\n\r\nwhatsapp\r\n'
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="la-tankhade.ogg"\r\n'
            'Content-Type: audio/ogg\r\n\r\n'
        ).encode("ascii")
        body = headers + audio + f"\r\n--{boundary}--\r\n".encode("ascii")
        result = self._post("media", body, f"multipart/form-data; boundary={boundary}")
        media_id = result.get("id")
        if not isinstance(media_id, str) or not API_ID.fullmatch(media_id):
            raise DeliveryError("Graph API did not return a media ID")
        self.send_message(reply, "audio", {"id": media_id, "voice": True})


class ReplyDispatcher:
    def __init__(self, client, clips):
        self.client = client
        self.clips = clips
        self.pending = Queue(maxsize=32)
        self.lock = Lock()
        self.worker = None

    def submit(self, reply):
        with self.lock:
            if self.worker is None:
                self.worker = Thread(target=self._run, name="whatsapp-replies", daemon=True)
                self.worker.start()
        try:
            self.pending.put_nowait(reply)
        except Full:
            LOGGER.warning("WhatsApp reply queue is full")

    def _run(self):
        while True:
            reply = self.pending.get()
            try:
                if time.time() - reply.timestamp < CUSTOMER_WINDOW_SECONDS:
                    self.client.send_message(reply, "text", {"body": reply.text, "preview_url": False})
                    if reply.level in self.clips:
                        self.client.send_audio(reply, self.clips[reply.level])
            except DeliveryError:
                LOGGER.warning("WhatsApp reply delivery failed")
            finally:
                self.pending.task_done()
                del reply


def load_audio_clips():
    clips = {}
    for level in VOICE_LINES:
        with (AUDIO_DIR / f"{level}.ogg").open("rb") as audio_file:
            audio = audio_file.read(MAX_AUDIO_BYTES + 1)
        if not audio.startswith(b"OggS") or len(audio) > MAX_AUDIO_BYTES:
            raise ValueError("Invalid WhatsApp audio clip")
        clips[level] = audio
    return clips


def items(value):
    if not isinstance(value, list) or len(value) > 8 or any(not isinstance(item, dict) for item in value):
        raise ValueError("Invalid webhook list")
    return value


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate webhook field")
        result[key] = value
    return result


def reject_nonfinite(_value):
    raise ValueError("Non-finite numbers are not JSON")


def incoming_messages(payload, settings):
    if not isinstance(payload, dict):
        raise ValueError("Invalid webhook object")
    if payload.get("object") != "whatsapp_business_account":
        return
    now = int(time.time())
    for entry in items(payload.get("entry", [])):
        if entry.get("id") != settings.business_account_id:
            continue
        for change in items(entry.get("changes", [])):
            value = change.get("value")
            if not (
                change.get("field") == "messages" and isinstance(value, dict)
                and value.get("messaging_product") == "whatsapp" and "group_id" not in value
            ):
                continue
            metadata = value.get("metadata")
            if not isinstance(metadata, dict) or metadata.get("phone_number_id") != settings.phone_number_id:
                continue
            for message in items(value.get("messages", [])):
                if message.get("type") != "text" or "group_id" in message:
                    continue
                recipient = message.get("from")
                message_id = message.get("id")
                timestamp = message.get("timestamp")
                text = message.get("text")
                if not (
                    isinstance(recipient, str) and SENDER_ID.fullmatch(recipient)
                    and isinstance(message_id, str) and MESSAGE_ID.fullmatch(message_id)
                    and isinstance(timestamp, str) and re.fullmatch(r"[0-9]{1,12}", timestamp)
                    and isinstance(text, dict) and isinstance(text.get("body"), str)
                ):
                    continue
                timestamp = int(timestamp)
                if not -300 <= now - timestamp < CUSTOMER_WINDOW_SECONDS:
                    continue
                context = message.get("context")
                if isinstance(context, dict) and "group_id" in context:
                    continue
                forwarded = isinstance(context, dict) and (
                    context.get("forwarded") is True or context.get("frequently_forwarded") is True
                )
                yield message_id, recipient, timestamp, text["body"], forwarded


def create_whatsapp_blueprint(settings=None, *, submit=None):
    if settings is None:
        settings = WhatsAppSettings.from_env(os.environ)
    if settings is None:
        return None
    if submit is None:
        clips = load_audio_clips() if settings.audio_enabled else {}
        submit = ReplyDispatcher(GraphClient(settings), clips).submit
    limits = ReplyLimits()
    blueprint = Blueprint("whatsapp", __name__)

    @blueprint.after_request
    def disable_cache(response):
        response.headers["Cache-Control"] = "no-store"
        return response

    @blueprint.get(WEBHOOK_PATH)
    def verify():
        fields = ("hub.mode", "hub.verify_token", "hub.challenge")
        if len(request.query_string) > 2048 or any(len(request.args.getlist(key)) != 1 for key in fields):
            return Response(status=403)
        token = request.args.get("hub.verify_token", "")
        challenge = request.args.get("hub.challenge", "")
        if (
            request.args.get("hub.mode") == "subscribe"
            and re.fullmatch(r"[0-9]{1,32}", challenge)
            and re.fullmatch(r"[A-Za-z0-9_-]{24,128}", token)
            and hmac.compare_digest(token, settings.verify_token)
        ):
            return Response(challenge, mimetype="text/plain")
        return Response(status=403)

    @blueprint.post(WEBHOOK_PATH)
    def webhook():
        signature = request.headers.get("X-Hub-Signature-256", "")
        if not re.fullmatch(r"sha256=[a-f0-9]{64}", signature):
            return Response(status=403)
        request.max_content_length = MAX_PAYLOAD_BYTES
        raw = request.get_data(cache=False)
        expected = "sha256=" + hmac.new(settings.app_secret.encode("ascii"), raw, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(signature, expected):
            return Response(status=403)
        if request.mimetype != "application/json" or request.headers.get("Content-Encoding", "identity") != "identity":
            return Response(status=415)
        try:
            payload = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object, parse_constant=reject_nonfinite)
            messages = list(incoming_messages(payload, settings))
        except (ValueError, RecursionError):
            return Response(status=400)
        if len(messages) > 8:
            return Response(status=400)
        for message_id, recipient, timestamp, body, forwarded in messages:
            mode, content = ("message", body) if forwarded else selected_input(body)
            if mode is None or not limits.accept(recipient, message_id, timestamp, forwarded=forwarded):
                continue
            if mode == "permission":
                if limits.allow_forward(recipient, timestamp):
                    submit(Reply(recipient, timestamp, "prompt", FORWARD_PROMPT))
                continue
            level, findings = inspect_message(content) if mode == "message" else inspect_link(content)
            response = VOICE_LINES[level]
            if findings:
                response += "\n\n" + "\n".join(f"• {finding}" for finding in findings)
            submit(Reply(recipient, timestamp, level, response))
        return Response(status=200)

    return blueprint
