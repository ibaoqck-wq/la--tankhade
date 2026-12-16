"""Google Safe Browsing v5 HTTPS broker for an explicitly enabled non-commercial site."""

import base64
import binascii
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
import http.client
import json
import os
import re
import secrets
import threading
import time
from urllib.parse import urlencode, urlsplit

from flask import Blueprint, current_app, jsonify, request
from werkzeug.exceptions import BadRequest, UnsupportedMediaType

HOST = "safebrowsing.googleapis.com"
PATH = "/v5/hashes:search"
THREAT_TYPES = frozenset({
    "MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION",
})
MAX_BODY = 512 * 1024
MAX_PREFIXES = 30
MAX_CACHE = 8192
PREFIX = re.compile(r"[a-f0-9]{8}\Z")
KEY_FORMAT = re.compile(r"[a-zA-Z0-9_-]{20,150}\Z")


def secure_origin(value):
    if not isinstance(value, str):
        return None
    try:
        uri = urlsplit(value)
        if (uri.scheme == "https" and uri.hostname and not uri.username and not uri.password
                and not uri.query and not uri.fragment and value == f"https://{uri.netloc}"):
            return value
    except ValueError:
        pass
    return None


def utc_text(value):
    return value.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def lookup_google(prefixes, key):
    """Never open a submitted URL. The only network destination is Google's fixed HTTPS endpoint."""
    query = urlencode([("hashPrefixes", base64.b64encode(bytes.fromhex(item)).decode("ascii"))
                       for item in prefixes])
    connection = http.client.HTTPSConnection(HOST, timeout=2.0)
    try:
        connection.request("GET", f"{PATH}?{query}", headers={
            "X-Goog-Api-Key": key, "Accept": "application/json", "Accept-Encoding": "identity",
        })
        response = connection.getresponse()
        if response.status != 200 or response.getheader("Content-Type", "").split(";")[0].strip() != "application/json":
            raise ValueError("provider unavailable")
        declared = response.getheader("Content-Length")
        if declared is not None and int(declared) > MAX_BODY:
            raise ValueError("oversized provider response")
        deadline = time.monotonic() + 2.0
        body = bytearray()
        while time.monotonic() < deadline:
            chunk = response.read1(min(16384, MAX_BODY + 1 - len(body)))
            if not chunk:
                return json.loads(body)
            body.extend(chunk)
            if len(body) > MAX_BODY:
                raise ValueError("oversized provider response")
        raise TimeoutError("provider unavailable")
    finally:
        connection.close()


def parse_response(reply, requested):
    if type(reply) is not dict or type(reply.get("fullHashes", [])) is not list:
        raise ValueError("invalid provider reply")
    duration = reply.get("cacheDuration")
    if not isinstance(duration, str) or not re.fullmatch(r"\d{1,9}(?:\.\d{1,9})?s", duration):
        raise ValueError("invalid duration")
    duration = min(1800, float(duration[:-1]))
    if len(reply.get("fullHashes", [])) > 4096:
        raise ValueError("too many hashes")
    result = {}
    for hit in reply.get("fullHashes", []):
        if type(hit) is not dict or not isinstance(hit.get("fullHash"), str):
            raise ValueError("invalid hit")
        digest = base64.b64decode(hit["fullHash"], validate=True).hex()
        if len(digest) != 64 or digest[:8] not in requested:
            raise ValueError("unrequested prefix")
        details = hit.get("fullHashDetails")
        if type(details) is not list or len(details) > 32:
            raise ValueError("invalid threat details")
        for detail in details:
            if type(detail) is not dict or type(detail.get("attributes", [])) is not list:
                raise ValueError("invalid detail")
            # FRAME_ONLY and CANARY are outside this top-level decision contract.
            if not detail.get("attributes") and detail.get("threatType") in THREAT_TYPES:
                result.setdefault(digest, set()).add(detail["threatType"])
    return duration, [{"hash": digest, "types": sorted(types)} for digest, types in sorted(result.items())]


class GoogleBroker:
    def __init__(self, key, request_budget, transport):
        self.key = key
        self.request_budget = request_budget
        self.transport = transport
        self.cache = OrderedDict()
        self.lock = threading.Lock()
        self.parallel = threading.BoundedSemaphore(4)
        self.day = None
        self.requests = 0

    def check(self, requested):
        now = datetime.now(timezone.utc)
        monotonic = time.monotonic()
        found = {}
        with self.lock:
            for prefix in requested:
                entry = self.cache.get(prefix)
                if entry is not None:
                    if entry[0] <= monotonic:
                        del self.cache[prefix]
                    else:
                        found[prefix] = entry
                        self.cache.move_to_end(prefix)
            missing = set(requested) - found.keys()
            if missing:
                if now.date() != self.day:
                    self.day = now.date()
                    self.requests = 0
                if self.requests >= self.request_budget or not self.parallel.acquire(blocking=False):
                    return None
                self.requests += 1

        if missing:
            to_query = set(missing)
            while len(to_query) < MAX_PREFIXES:
                to_query.add(secrets.token_hex(4))
            try:
                duration, hits = parse_response(self.transport(sorted(to_query), self.key), to_query)
            except (OSError, ValueError, TypeError, http.client.HTTPException, binascii.Error, OverflowError):
                return None
            finally:
                self.parallel.release()

            now = datetime.now(timezone.utc)
            expiry = now + timedelta(seconds=max(1, int(duration)))
            expiration = time.monotonic() + int(duration)
            by_prefix = {prefix: [] for prefix in to_query}
            for hit in hits:
                by_prefix[hit["hash"][:8]].append(hit)
            with self.lock:
                for prefix, hashes in by_prefix.items():
                    entry = (expiration, now, expiry, hashes)
                    if prefix in missing:
                        found[prefix] = entry
                    if duration >= 1:
                        self.cache[prefix] = entry
                        self.cache.move_to_end(prefix)
                while len(self.cache) > MAX_CACHE:
                    self.cache.popitem(last=False)
        return {
            "status": "match-data",
            "hashes": [hit for prefix in requested for hit in found[prefix][3]],
            "checkedAt": utc_text(min(entry[1] for entry in found.values())),
            "expiresAt": utc_text(min(entry[2] for entry in found.values())),
        }


def google_reputation_available():
    state = current_app.extensions.get("google_reputation")
    return bool(state and request.is_secure and request.host_url.rstrip("/") == state["origin"])


def register_google_reputation(app, rate_limiter):
    app.config.setdefault("SAFE_BROWSING_ENABLED", os.environ.get("SAFE_BROWSING_ENABLED") == "1")
    app.config.setdefault("SAFE_BROWSING_NONCOMMERCIAL_CONFIRMED", os.environ.get("SAFE_BROWSING_NONCOMMERCIAL_CONFIRMED") == "1")
    app.config.setdefault("GOOGLE_SAFE_BROWSING_API_KEY", os.environ.get("GOOGLE_SAFE_BROWSING_API_KEY"))
    app.config.setdefault("SAFE_BROWSING_ORIGIN", os.environ.get("SAFE_BROWSING_ORIGIN"))
    try:
        daily_limit = int(os.environ.get("SAFE_BROWSING_DAILY_REQUESTS", "1000"))
    except ValueError:
        daily_limit = 0
    app.config.setdefault("SAFE_BROWSING_DAILY_REQUESTS", daily_limit)
    key = app.config["GOOGLE_SAFE_BROWSING_API_KEY"]
    origin = secure_origin(app.config["SAFE_BROWSING_ORIGIN"])
    if (app.config["SAFE_BROWSING_ENABLED"] is not True or app.config["SAFE_BROWSING_NONCOMMERCIAL_CONFIRMED"] is not True
            or not isinstance(key, str) or not KEY_FORMAT.fullmatch(key) or not origin):
        return
    budget = app.config["SAFE_BROWSING_DAILY_REQUESTS"]
    if type(budget) is not int or not 1 <= budget <= 10_000:
        return
    transport = app.config.get("SAFE_BROWSING_TEST_TRANSPORT", lookup_google) if app.testing else lookup_google
    broker = GoogleBroker(key, budget, transport)
    limiter = rate_limiter(8, 60)
    app.extensions["google_reputation"] = {"origin": origin}
    blueprint = Blueprint("google_reputation", __name__)

    def no_store(status, payload=None, retry=None):
        response = jsonify(payload) if payload is not None else current_app.response_class()
        response.status_code = status
        response.headers["Cache-Control"] = "private, no-store"
        if retry is not None:
            response.headers["Retry-After"] = str(retry)
        return response

    @blueprint.get("/api/link-reputation/availability")
    def availability():
        return no_store(204 if google_reputation_available() else 404)

    @blueprint.post("/api/link-reputation")
    def check_link_reputation():
        if not google_reputation_available():
            return no_store(404)
        if request.headers.get("Origin") != origin or request.headers.get("X-Reputation-Consent") != "1":
            return no_store(403)
        if request.mimetype != "application/json" or request.content_length is None or request.content_length > 1024:
            return no_store(400)
        try:
            payload = request.get_json()
        except (BadRequest, UnsupportedMediaType):
            return no_store(400)
        if type(payload) is not dict or set(payload) != {"prefixes"}:
            return no_store(400)
        prefixes = payload["prefixes"]
        if (type(prefixes) is not list or not 1 <= len(prefixes) <= MAX_PREFIXES
                or any(not isinstance(item, str) or not PREFIX.fullmatch(item) for item in prefixes)
                or len(set(prefixes)) != len(prefixes)):
            return no_store(400)
        if retry := limiter.retry_after(request.remote_addr or "-"):
            return no_store(429, retry=retry)
        result = broker.check(prefixes)
        if result is None:
            return no_store(503, {"status": "unavailable"})
        return no_store(200, result)

    app.register_blueprint(blueprint)
