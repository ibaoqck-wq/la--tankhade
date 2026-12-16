import base64
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

from app import create_app
from google_safe_browsing import lookup_google


ORIGIN = "https://pilot.example.org"
FIXTURE_KEY = "fixture-test-credential-0000"
HASH = "11223344" + "00" * 28


class GoogleReputationTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.calls = []

        def provider(prefixes, key):
            self.calls.append((prefixes, key))
            return {"cacheDuration": "300s", "fullHashes": [{
                "fullHash": base64.b64encode(bytes.fromhex(HASH)).decode("ascii"),
                "fullHashDetails": [{"threatType": "SOCIAL_ENGINEERING"},
                    {"threatType": "MALWARE", "attributes": ["CANARY"]}],
            }]}

        self.config = {
            "TESTING": True, "ASSESSMENT_DATABASE": Path(folder.name) / "test.db",
            "SAFE_BROWSING_ENABLED": True, "SAFE_BROWSING_NONCOMMERCIAL_CONFIRMED": True,
            "GOOGLE_SAFE_BROWSING_API_KEY": FIXTURE_KEY, "SAFE_BROWSING_ORIGIN": ORIGIN,
            "SAFE_BROWSING_TEST_TRANSPORT": provider,
        }
        self.client = create_app(self.config).test_client()

    def post(self, data=None, **kwargs):
        fields = {"base_url": ORIGIN, "headers": {"Origin": ORIGIN, "X-Reputation-Consent": "1"}}
        fields.update(kwargs)
        return self.client.post("/api/link-reputation", json=data, **fields)

    def test_requires_configuration_own_origin_and_button_consent(self):
        client = create_app({**self.config, "SAFE_BROWSING_NONCOMMERCIAL_CONFIRMED": False}).test_client()
        self.assertEqual(client.get("/api/link-reputation/availability", base_url=ORIGIN).status_code, 404)
        self.assertNotIn(b'reputation-api"', client.get("/", base_url=ORIGIN).data)
        landing = self.client.get("/", base_url=ORIGIN)
        self.assertIn(b'name="reputation-api" content="google-safe-browsing"', landing.data)
        self.assertNotIn(FIXTURE_KEY.encode(), landing.data)
        self.assertEqual(self.client.get("/api/link-reputation/availability", base_url=ORIGIN).status_code, 204)
        self.assertEqual(self.post({"prefixes": ["11223344"]}, base_url=ORIGIN.replace("https:", "http:")).status_code, 404)
        self.assertEqual(self.post({"prefixes": ["11223344"]}, headers={"Origin": ORIGIN}).status_code, 403)
        self.assertEqual(self.post({"prefixes": ["11223344"]}, headers={"Origin": "https://other.example.org",
            "X-Reputation-Consent": "1"}).status_code, 403)
        for invalid in [None, {"url": "https://example.org/"}, {"prefixes": ["1"]},
                        {"prefixes": ["11223344", "11223344"]}, {"prefixes": ["11223344"], "url": "example.org"}]:
            self.assertEqual(self.post(invalid).status_code, 400)
        self.assertEqual(self.calls, [])

    def test_pads_filters_exact_candidates_and_uses_memory_cache(self):
        result = self.post({"prefixes": ["11223344"]})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json["hashes"], [{"hash": HASH, "types": ["SOCIAL_ENGINEERING"]}])
        self.assertEqual(result.headers["Cache-Control"], "private, no-store")
        self.assertNotIn(FIXTURE_KEY.encode(), result.data)
        self.assertEqual(len(self.calls[0][0]), 30)
        self.assertEqual(self.calls[0][1], FIXTURE_KEY)
        self.assertEqual(self.post({"prefixes": ["11223344"]}).status_code, 200)
        self.assertEqual(len(self.calls), 1)

    def test_daily_budget_and_upstream_failure(self):
        self.client = create_app({**self.config, "SAFE_BROWSING_DAILY_REQUESTS": 1}).test_client()
        self.assertEqual(self.post({"prefixes": ["11223344"]}).status_code, 200)
        self.assertEqual(self.post({"prefixes": ["aabbccdd"]}).status_code, 503)
        self.assertEqual(len(self.calls), 1)
        self.client = create_app({**self.config, "SAFE_BROWSING_TEST_TRANSPORT":
            lambda *_: {"cacheDuration": [], "fullHashes": {}}}).test_client()
        self.assertEqual(self.post({"prefixes": ["11223344"]}).json, {"status": "unavailable"})

    @patch("google_safe_browsing.http.client.HTTPSConnection")
    def test_transport_uses_only_google_host_no_redirect_or_query_credentials(self, connection):
        service = connection.return_value
        response = service.getresponse.return_value
        response.status = 302
        with self.assertRaises(ValueError):
            lookup_google(["11223344"], FIXTURE_KEY)
        connection.assert_called_once_with("safebrowsing.googleapis.com", timeout=2.0)
        args, kwargs = service.request.call_args
        self.assertEqual(args[0], "GET")
        self.assertTrue(args[1].startswith("/v5/hashes:search?hashPrefixes="))
        self.assertNotIn(FIXTURE_KEY, args[1])
        self.assertEqual(kwargs["headers"]["X-Goog-Api-Key"], FIXTURE_KEY)
        service.request.assert_called_once()
        service.close.assert_called_once()
