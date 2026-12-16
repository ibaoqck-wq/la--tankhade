import io
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import wave

from app import create_app
from voice_transcription import MAX_AUDIO_BYTES, WALL_SECONDS, VoiceUnavailable, transcribe_voice


ORIGIN = "https://voice.example"
ROUTE = "/api/voice/transcribe"
AVAILABILITY_ROUTE = "/api/voice/availability"


def wav_fixture():
    stream = io.BytesIO()
    with wave.open(stream, "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(struct.pack("<h", 16) * 16000)
    return stream.getvalue()


@unittest.skipUnless(hasattr(os, "memfd_create") and shutil.which("prlimit"), "requires Linux voice limits")
class VoiceEndpointTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.model = Path(directory.name) / "fixture-model"
        self.model.touch()
        self.config = {
            "TESTING": True,
            "VOICE_ENABLED": True,
            "VOICE_ORIGIN": ORIGIN,
            "VOICE_WHISPER_BINARY": sys.executable,
            "VOICE_WHISPER_MODEL": str(self.model),
        }
        self.client = create_app(self.config).test_client()
        self.audio = wav_fixture()
        self.headers = {"Origin": ORIGIN, "Sec-Fetch-Site": "same-origin", "X-Voice-Consent": "1"}

    def send(self, *, headers=None, body=None, media_type="audio/wav", base_url=ORIGIN):
        return self.client.post(
            ROUTE, base_url=base_url,
            headers=self.headers if headers is None else headers,
            data=self.audio if body is None else body, content_type=media_type,
        )

    def test_disabled_by_default_or_without_complete_configuration(self):
        for invalid in ({"VOICE_ENABLED": False}, {"VOICE_WHISPER_MODEL": ""}, {"VOICE_ORIGIN": "http://voice.example"}):
            with self.subTest(invalid=invalid):
                client = create_app({**self.config, **invalid}).test_client()
                self.assertNotIn(b'name="voice-api"', client.get("/", base_url=ORIGIN).data)
                self.assertNotIn("voice.transcribe", client.application.view_functions)
                self.assertEqual(client.post(ROUTE, base_url=ORIGIN).status_code, 405)
                self.assertEqual(client.get(AVAILABILITY_ROUTE, base_url=ORIGIN).status_code, 404)

    def test_page_only_advertises_voice_on_the_configured_https_origin(self):
        for base_url in ("http://voice.example", "https://other.example", "https://voice.example:8443"):
            with self.subTest(base_url=base_url):
                page = self.client.get("/", base_url=base_url)
                self.assertEqual(page.status_code, 200)
                self.assertNotIn(b'name="voice-api"', page.data)

    @patch("voice_transcription.transcribe_voice")
    def test_availability_is_empty_private_and_origin_bound(self, engine):
        response = self.client.get(AVAILABILITY_ROUTE, base_url=ORIGIN, headers={"Sec-Fetch-Site": "same-origin"})
        self.assertEqual(response.status_code, 204)
        self.assertEqual(response.data, b"")
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        for base_url, headers in (
            ("https://other.example", {}),
            ("http://voice.example", {}),
            ("https://voice.example:8443", {}),
            (ORIGIN, {"Origin": "https://other.example"}),
            (ORIGIN, {"Sec-Fetch-Site": "cross-site"}),
        ):
            with self.subTest(base_url=base_url, headers=headers):
                response = self.client.get(AVAILABILITY_ROUTE, base_url=base_url, headers=headers)
                self.assertEqual(response.status_code, 404)
                self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        engine.assert_not_called()

    @patch("voice_transcription.transcribe_voice", return_value="افحص الرابط")
    def test_same_origin_https_consent_and_byte_payload(self, engine):
        page = self.client.get("/", base_url=ORIGIN)
        self.assertIn(b'name="voice-api" content="enabled"', page.data)
        response = self.send()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {"text": "افحص الرابط"})
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        self.assertIsNone(response.headers.get("Access-Control-Allow-Origin"))
        command, payload = engine.call_args.args
        self.assertEqual(payload, self.audio)
        self.assertIn("--language", command)
        self.assertIn("ar", command)
        self.assertIn("--as=1610612736", command)
        self.assertEqual(command[-3:], ("--output-txt", "--output-file", "-"))

    @patch("voice_transcription.transcribe_voice")
    def test_reject_cross_origin_plain_http_and_missing_consent(self, engine):
        for headers, base_url in (
            ({**self.headers, "Origin": "https://other.example"}, ORIGIN),
            ({"X-Voice-Consent": "1"}, ORIGIN),
            ({**self.headers, "X-Voice-Consent": "0"}, ORIGIN),
            ({**self.headers, "Sec-Fetch-Site": "cross-site"}, ORIGIN),
            (self.headers, "http://voice.example"),
            (self.headers, "https://other.example"),
            (self.headers, "https://voice.example:8443"),
        ):
            self.assertEqual(self.send(headers=headers, base_url=base_url).status_code, 403)
        engine.assert_not_called()

    @patch("voice_transcription.transcribe_voice")
    def test_strict_audio_shape_and_size_before_inference(self, engine):
        self.assertEqual(self.send(media_type="audio/webm").status_code, 415)
        self.assertEqual(self.send(headers={**self.headers, "Content-Encoding": "gzip"}).status_code, 415)
        self.assertEqual(self.send(body=b"a" * (MAX_AUDIO_BYTES + 1)).status_code, 413)
        self.assertEqual(self.send(body=self.audio[:-2]).status_code, 400)
        self.assertEqual(self.send(body=self.audio[:44] + bytes(len(self.audio) - 44)).status_code, 400)
        engine.assert_not_called()

    @patch("voice_transcription.transcribe_voice", side_effect=["", VoiceUnavailable(), "افحص الرابط"])
    def test_empty_timeout_like_failure_and_rate_limit_are_separate(self, engine):
        self.assertEqual(self.send().status_code, 422)
        self.assertEqual(self.send().get_json(), {"error": "voice-unavailable"})
        self.assertEqual(self.send().status_code, 200)
        throttled = self.send()
        self.assertEqual(throttled.status_code, 429)
        self.assertGreater(int(throttled.headers["Retry-After"]), 0)
        self.assertEqual(engine.call_count, 3)


@unittest.skipUnless(hasattr(os, "memfd_create"), "requires Linux output limits")
class VoiceProcessTests(unittest.TestCase):
    @patch("voice_transcription.subprocess.run")
    def test_inference_receives_audio_on_stdin_with_a_bounded_runtime(self, run):
        def simulate_engine(command, **kwargs):
            kwargs["stdout"].write("  اِفْحَصْ\u202e الرابط\n".encode())

        run.side_effect = simulate_engine
        audio = wav_fixture()
        self.assertEqual(transcribe_voice(("fixture-whisper",), audio), "اِفْحَصْ الرابط")
        kwargs = run.call_args.kwargs
        self.assertEqual(kwargs["input"], audio)
        self.assertEqual(kwargs["timeout"], WALL_SECONDS)
        self.assertEqual(kwargs["stderr"], subprocess.DEVNULL)
        self.assertTrue(kwargs["stdout"].closed)

    @patch("voice_transcription.subprocess.run", side_effect=subprocess.TimeoutExpired("fixture-whisper", 15))
    def test_process_timeout_fails_without_partial_output(self, _run):
        with self.assertRaises(VoiceUnavailable):
            transcribe_voice(("fixture-whisper",), wav_fixture())


if __name__ == "__main__":
    unittest.main()
