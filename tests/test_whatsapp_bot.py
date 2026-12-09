import hashlib
import hmac
import io
import json
import time
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError

from flask import Flask

from whatsapp_bot import (
    CUSTOMER_WINDOW_SECONDS,
    MAX_PAYLOAD_BYTES,
    WEBHOOK_PATH,
    DeliveryError,
    GraphClient,
    Reply,
    ReplyDispatcher,
    ReplyLimits,
    WhatsAppSettings,
    create_whatsapp_blueprint,
    inspect_link,
    inspect_message,
    load_audio_clips,
)


SETTINGS = WhatsAppSettings(
    phone_number_id="100000000000001",
    business_account_id="100000000000002",
    verify_token="fixture-verify-token-only-1234",
    app_secret="fixtureAppSecretNotARealSecret",
    access_token="fixtureAccessTokenNotARealToken",
)
SENDER = "12025550123"


class WhatsAppWebhookTests(unittest.TestCase):
    def setUp(self):
        self.submitted = []
        app = Flask(__name__)
        app.config["MAX_CONTENT_LENGTH"] = 1024
        app.register_blueprint(create_whatsapp_blueprint(SETTINGS, submit=self.submitted.append))
        self.client = app.test_client()

    def event(self, body="افحص https://example.test", *, metadata=None, **message_fields):
        message = {
            "from": SENDER,
            "id": "wamid.fixture-1",
            "timestamp": str(int(time.time())),
            "type": "text",
            "text": {"body": body},
            **message_fields,
        }
        return {
            "object": "whatsapp_business_account",
            "entry": [{
                "id": SETTINGS.business_account_id,
                "changes": [{
                    "field": "messages",
                    "value": {
                        "messaging_product": "whatsapp",
                        "metadata": metadata or {"phone_number_id": SETTINGS.phone_number_id},
                        "messages": [message],
                    },
                }],
            }],
        }

    def post(self, payload, *, signature=None, content_type="application/json"):
        raw = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode()
        if signature is None:
            signature = "sha256=" + hmac.new(SETTINGS.app_secret.encode(), raw, hashlib.sha256).hexdigest()
        return self.client.post(
            WEBHOOK_PATH, headers={"X-Hub-Signature-256": signature}, data=raw, content_type=content_type,
        )

    def test_disabled_by_default_and_incomplete_configuration_fails_without_secret_details(self):
        with patch.dict("os.environ", {}, clear=True):
            self.assertIsNone(create_whatsapp_blueprint())
        with patch.dict("os.environ", {"WHATSAPP_ENABLED": "1", "WHATSAPP_ACCESS_TOKEN": "fixture-token"}, clear=True):
            with self.assertRaisesRegex(ValueError, "^Invalid or missing WHATSAPP_PHONE_NUMBER_ID$"):
                create_whatsapp_blueprint()
        self.assertNotIn(SETTINGS.access_token, repr(SETTINGS))
        self.assertNotIn(SETTINGS.app_secret, repr(SETTINGS))
        self.assertNotIn(SETTINGS.verify_token, repr(SETTINGS))

    def test_challenge_requires_subscribe_mode_correct_token_and_plain_decimal(self):
        args = {"hub.mode": "subscribe", "hub.verify_token": SETTINGS.verify_token, "hub.challenge": "12345"}
        valid = self.client.get(WEBHOOK_PATH, query_string=args)
        self.assertEqual((valid.status_code, valid.data, valid.mimetype), (200, b"12345", "text/plain"))
        self.assertEqual(valid.headers["Cache-Control"], "no-store")
        repeated = self.client.get(WEBHOOK_PATH, query_string=[*args.items(), ("hub.verify_token", SETTINGS.verify_token)])
        self.assertEqual(repeated.status_code, 403)
        for field, value in (
            ("hub.mode", "unsubscribe"), ("hub.verify_token", "not-same-token"), ("hub.challenge", "hello"),
        ):
            with self.subTest(field=field):
                self.assertEqual(self.client.get(WEBHOOK_PATH, query_string={**args, field: value}).status_code, 403)

    def test_authentication_is_checked_before_parsing_and_includes_whitespace(self):
        raw = b'{ "object": "whatsapp_business_account" }'
        original = "sha256=" + hmac.new(SETTINGS.app_secret.encode(), raw, hashlib.sha256).hexdigest()
        self.assertEqual(self.post(raw, signature=original).status_code, 200)
        self.assertEqual(self.post(raw + b" ", signature=original).status_code, 403)
        self.assertEqual(self.post(b"not JSON", signature="sha256=" + "0" * 64).status_code, 403)
        self.assertEqual(self.client.post(WEBHOOK_PATH, json=self.event()).status_code, 403)
        self.assertEqual(self.submitted, [])

    def test_rejects_over_limit_or_invalid_signed_json(self):
        self.assertEqual(self.post(b"x" * (MAX_PAYLOAD_BYTES + 1)).status_code, 413)
        for raw in (b"[]", b"{", b'{"same":1,"same":2}', b'{"field":NaN}', b"\xff"):
            with self.subTest(raw=raw):
                self.assertEqual(self.post(raw).status_code, 400)
        self.assertEqual(self.post(self.event(), content_type="text/plain").status_code, 415)
        self.assertEqual(self.submitted, [])

    def test_only_explicit_single_request_gets_one_arabic_result_without_raw_input(self):
        link = "https://example.test/inbox?private_key=sample-only-private-value"
        event = self.event(f"افحص {link}")
        self.assertEqual(self.post(event).status_code, 200)
        self.assertEqual(self.post(event).status_code, 200)
        self.assertEqual(len(self.submitted), 1)
        reply = self.submitted[0]
        self.assertEqual(reply.recipient, SENDER)
        self.assertIn("ضماناً", reply.text)
        self.assertNotIn("example.test", reply.text)
        self.assertNotIn("sample-only-private-value", reply.text)
        self.assertNotIn(SENDER, repr(reply))

    def test_ignores_unrequested_links_groups_media_and_old_messages(self):
        old = str(int(time.time()) - CUSTOMER_WINDOW_SECONDS - 60)
        for event in (
            self.event("https://example.test"),
            self.event("مرحباً"),
            self.event(group_id="fixture-group"),
            self.event(type="audio"),
            self.event(timestamp=old),
            self.event(**{"from": "not-a-phone"}),
            self.event(metadata={"phone_number_id": "100000000000099"}),
        ):
            self.assertEqual(self.post(event).status_code, 200)
        event = self.event()
        event["entry"][0]["id"] = "100000000000099"
        self.assertEqual(self.post(event).status_code, 200)
        self.assertEqual(self.submitted, [])

    def test_status_events_and_invalid_batch_cannot_trigger_a_reply(self):
        event = self.event()
        event["entry"][0]["changes"][0]["value"].pop("messages")
        event["entry"][0]["changes"][0]["value"]["statuses"] = [{"id": "wamid.fixture-1"}]
        self.assertEqual(self.post(event).status_code, 200)
        event = self.event()
        event["entry"].append(None)
        self.assertEqual(self.post(event).status_code, 400)
        self.assertEqual(self.submitted, [])

    def test_inbound_limit_applies_to_new_message_ids_for_same_recipient(self):
        for index in range(ReplyLimits.MAX_PER_SENDER + 2):
            self.assertEqual(self.post(self.event(id=f"wamid.fixture-{index}")).status_code, 200)
        self.assertEqual(len(self.submitted), ReplyLimits.MAX_PER_SENDER)

    def test_explicit_message_analysis_keeps_private_text_out_of_reply(self):
        body = "افحص رسالة تنبيه عاجل: أرسل رمز التحقق. مرجع داخلي غير مخصص للمشاركة"
        self.assertEqual(self.post(self.event(body)).status_code, 200)
        [reply] = self.submitted
        self.assertEqual(reply.level, "high")
        self.assertIn("مشاركة رمز تحقق", reply.text)
        self.assertNotIn("مرجع داخلي", reply.text)

    def test_native_forward_requires_single_use_permission_and_matching_sender(self):
        forwarded = {"context": {"forwarded": True}}
        body = "ادفع الرسوم فوراً إلى حساب شخصي"
        self.assertEqual(self.post(self.event(body, **forwarded)).status_code, 200)
        self.assertEqual(self.submitted, [])
        self.assertEqual(self.post(self.event("افحص رسالة", id="wamid.permission")).status_code, 200)
        self.assertEqual(self.submitted[0].level, "prompt")
        self.assertIn("خمس دقائق", self.submitted[0].text)
        self.assertEqual(self.post(self.event(body, **{**forwarded, "from": "12025550198"})).status_code, 200)
        self.assertEqual(len(self.submitted), 1)
        self.assertEqual(self.post(self.event(body, **forwarded)).status_code, 200)
        self.assertEqual(self.submitted[-1].level, "high")
        self.assertEqual(self.post(self.event(body, id="wamid.second-forward", **forwarded)).status_code, 200)
        self.assertEqual(len(self.submitted), 2)

    def test_forward_permission_expires_without_storing_the_sender_in_clear(self):
        limiter = ReplyLimits()
        requested_at = int(time.time())
        with patch("whatsapp_bot.time.monotonic", return_value=1):
            limiter.allow_forward(SENDER, requested_at)
        self.assertTrue(all(isinstance(key, bytes) for key in limiter.forward_permission))
        with patch("whatsapp_bot.time.monotonic", return_value=1 + ReplyLimits.FORWARD_SECONDS):
            self.assertFalse(limiter.accept(SENDER, "wamid.fixture", requested_at, forwarded=True))
            self.assertEqual(len(limiter.forward_permission), 0)

    def test_forward_requires_opt_in_before_provider_message_timestamp(self):
        now = int(time.time())
        expired = self.event("افحص رسالة", id="wamid.expired", timestamp=str(now - ReplyLimits.FORWARD_SECONDS - 1))
        self.assertEqual(self.post(expired).status_code, 200)
        self.assertEqual(self.submitted, [])
        prompt = self.event("افحص رسالة", id="wamid.prompt", timestamp=str(now))
        self.assertEqual(self.post(prompt).status_code, 200)
        self.assertEqual(len(self.submitted), 1)
        older = self.event("رسالة تدريبية", id="wamid.delayed", timestamp=str(now - 1), context={"forwarded": True})
        self.assertEqual(self.post(older).status_code, 200)
        self.assertEqual(len(self.submitted), 1)
        recent = self.event("رسالة تدريبية", id="wamid.current", timestamp=str(now), context={"forwarded": True})
        self.assertEqual(self.post(recent).status_code, 200)
        self.assertEqual(len(self.submitted), 2)

    def test_message_safety_warning_and_neutral_text_do_not_flag_by_keyword_alone(self):
        self.assertEqual(inspect_message("تنبيه: لا تشارك رمز التحقق مع أحد.")[0], "low")
        self.assertEqual(inspect_message("وصلت الشحنة إلى الفرع وستكون جاهزة غداً.")[0], "low")
        self.assertEqual(inspect_message("أرسل رمز التحقق الآن لتأكيد حسابك.")[0], "high")

    def test_conservative_classification_and_privacy_safe_findings(self):
        samples = {
            "example.test": "low",
            "http://example.test": "medium",
            "http://example.test?next=https%3A%2F%2Fother.test": "high",
            "مرحبا مثال": "invalid",
            "ftp://example.test": "invalid",
        }
        for link, expected in samples.items():
            with self.subTest(link=link):
                level, findings = inspect_link(link)
                self.assertEqual(level, expected)
                self.assertNotIn("example.test", repr(findings))
                self.assertNotIn("other.test", repr(findings))


class WhatsAppDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.reply = Reply(SENDER, int(time.time()), "low", "رد تجريبي")
        self.opener = Mock()
        self.client = GraphClient(SETTINGS, opener=self.opener)

    def test_messages_contain_only_reply_data_and_use_official_fixed_endpoint(self):
        self.opener.open.return_value = io.BytesIO(b'{"messages":[{"id":"wamid.response-test"}]}')
        self.client.send_message(self.reply, "text", {"body": self.reply.text, "preview_url": False})
        args, kwargs = self.opener.open.call_args
        self.assertEqual(kwargs, {"timeout": 4})
        request = args[0]
        self.assertEqual(request.full_url, f"https://graph.facebook.com/v27.0/{SETTINGS.phone_number_id}/messages")
        self.assertEqual(request.get_header("Authorization"), f"Bearer {SETTINGS.access_token}")
        self.assertEqual(json.loads(request.data), {
            "messaging_product": "whatsapp", "recipient_type": "individual", "to": SENDER,
            "type": "text", "text": {"body": self.reply.text, "preview_url": False},
        })

    def test_audio_upload_and_voice_reply_use_valid_media_id(self):
        clips = load_audio_clips()
        self.assertEqual(set(clips), {"low", "medium", "high", "invalid"})
        self.assertTrue(all(b"OpusHead" in audio[:128] and audio[37] == 1 for audio in clips.values()))
        self.opener.open.side_effect = [
            io.BytesIO(b'{"id":"100000000000003"}'),
            io.BytesIO(b'{"messages":[{"id":"wamid.response-test"}]}'),
        ]
        self.client.send_audio(self.reply, clips["low"])
        upload, voice = [call.args[0] for call in self.opener.open.call_args_list]
        self.assertEqual(upload.full_url, f"https://graph.facebook.com/v27.0/{SETTINGS.phone_number_id}/media")
        self.assertIn(b"Content-Type: audio/ogg", upload.data)
        self.assertIn(clips["low"], upload.data)
        self.assertEqual(json.loads(voice.data)["audio"], {"id": "100000000000003", "voice": True})

    def test_provider_failure_has_generic_error_and_invalid_media_id_is_never_followed(self):
        self.opener.open.side_effect = HTTPError("https://graph.facebook.com", 403, "provider content", None, io.BytesIO())
        with self.assertRaisesRegex(DeliveryError, "^Graph API rejected request$"):
            self.client.send_message(self.reply, "text", {"body": self.reply.text})
        self.opener.reset_mock(side_effect=True)
        self.opener.open.return_value = io.BytesIO(b'{"id":"https://example.test"}')
        with self.assertRaisesRegex(DeliveryError, "^Graph API did not return a media ID$"):
            self.client.send_audio(self.reply, b"OggS")
        self.assertEqual(self.opener.open.call_count, 1)

    def test_background_delivery_sends_text_then_optional_audio(self):
        graph = Mock()
        dispatcher = ReplyDispatcher(graph, {"low": b"OggS"})
        with self.assertLogs("whatsapp_bot", level="WARNING") as captured:
            graph.send_audio.side_effect = DeliveryError("simulated private provider response")
            dispatcher.submit(self.reply)
            dispatcher.pending.join()
        self.assertNotIn("simulated private provider response", captured.output[0])
        self.assertEqual([call[0] for call in graph.mock_calls], ["send_message", "send_audio"])


if __name__ == "__main__":
    unittest.main()
