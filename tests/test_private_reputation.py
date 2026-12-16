import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from app import create_app
from google_safe_browsing import utc_text
from private_reputation import PrivateLists, load_snapshot
from unittest.mock import patch


ORIGIN = "https://pilot.example.org"
GATEWAY_TOKEN = "test-fixture-never-a-gateway-secret"
SAMPLE = "https://training.example.org/passive"
DIGEST = hashlib.sha256(SAMPLE.encode()).hexdigest()


@unittest.skipUnless(shutil.which("openssl") and shutil.which("node"), "private feed check needs openssl and node")
class TestPrivateReputation(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.public_key = self.directory / "public.pem"
        self.private_key = self.directory / "secret.pem"
        subprocess.run(["openssl", "genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                        "-out", str(self.private_key)], check=True, capture_output=True)
        subprocess.run(["openssl", "pkey", "-in", str(self.private_key), "-pubout", "-out", str(self.public_key)],
                        check=True, capture_output=True)
        self.snapshot = self.directory / "release"
        self.snapshot.mkdir()
        self.now = datetime.now(timezone.utc)
        self.write_snapshot(2, self.now - timedelta(minutes=1), self.now + timedelta(hours=1))
        self.definition = {"directory": str(self.snapshot), "publicKey": str(self.public_key),
                           "license": "hosted-fixture-license", "minimumSequence": 2}
        config_file = self.directory / "providers.json"
        config_file.write_text(json.dumps({"openphish": self.definition}))
        config = {
            "TESTING": True, "ASSESSMENT_DATABASE": self.directory / "test.db",
            "PRIVATE_REPUTATION_ORIGIN": ORIGIN, "PRIVATE_REPUTATION_ACCESS_TOKEN": GATEWAY_TOKEN,
            "PRIVATE_REPUTATION_CONFIG": str(config_file),
        }
        self.client = create_app(config).test_client()

    def write_snapshot(self, sequence, generated, expires):
        document = {
            "schemaVersion": 1, "source": "openphish", "scope": "production", "revision": "fixture",
            "license": "hosted-fixture-license", "generatedAt": utc_text(generated), "expiresAt": utc_text(expires),
            "sequence": sequence, "hashes": [DIGEST],
        }
        script = """
            const fs = require('node:fs');
            const { packageSnapshot } = require('./scripts/import-threat-feed.cjs');
            const [key, output] = process.argv.slice(1);
            const snapshot = packageSnapshot(JSON.parse(fs.readFileSync(0, 'utf8')), fs.readFileSync(key));
            fs.writeFileSync(output + '/snapshot.json', snapshot.bytes);
            fs.writeFileSync(output + '/snapshot.sig', snapshot.signature);
        """
        subprocess.run(["node", "-e", script, str(self.private_key), str(self.snapshot)],
                        input=json.dumps(document), text=True, check=True, capture_output=True)

    def post(self, payload, authorization=True, consent=True):
        headers = {"Origin": ORIGIN}
        if authorization:
            headers["X-Private-Reputation-Access"] = GATEWAY_TOKEN
        if consent:
            headers["X-Reputation-Consent"] = "1"
        return self.client.post("/api/reputation/private", base_url=ORIGIN, json=payload, headers=headers)

    def test_only_authorized_approved_lookups_return_source_metadata(self):
        self.assertEqual(self.post({"hash": DIGEST}, authorization=False).status_code, 404)
        self.assertEqual(self.post({"hash": DIGEST}, consent=False).status_code, 403)
        self.assertEqual(self.post({"url": SAMPLE}).status_code, 400)
        hit = self.post({"hash": DIGEST})
        self.assertEqual(hit.status_code, 200)
        self.assertEqual(hit.json["observations"][0]["status"], "match")
        self.assertNotIn(DIGEST.encode(), hit.data)
        self.assertNotIn(GATEWAY_TOKEN.encode(), hit.data)
        self.assertEqual(hit.headers["Cache-Control"], "private, no-store")
        self.assertEqual(self.post({"hash": "f" * 64}).json["observations"][0]["status"], "miss")
        public_page = self.client.get("/", base_url=ORIGIN)
        private_page = self.client.get("/", base_url=ORIGIN, headers={"X-Private-Reputation-Access": GATEWAY_TOKEN})
        self.assertNotIn(b'reputation-private', public_page.data)
        self.assertIn(b'reputation-private', private_page.data)
        self.assertNotIn(GATEWAY_TOKEN.encode(), private_page.data)

    def test_tamper_and_sequence_rollback_fail_closed(self):
        retained = load_snapshot(shutil.which("openssl"), "openphish", self.definition, None, self.now)
        self.write_snapshot(1, self.now - timedelta(minutes=1), self.now + timedelta(hours=1))
        with self.assertRaises(ValueError):
            load_snapshot(shutil.which("openssl"), "openphish", self.definition, retained, self.now)
        self.write_snapshot(3, self.now - timedelta(minutes=1), self.now + timedelta(hours=1))
        path = self.snapshot / "snapshot.json"
        path.write_bytes(path.read_bytes() + b" ")
        self.assertEqual(self.post({"hash": DIGEST}).json["observations"][0]["status"], "unavailable")

    def test_old_list_is_reported_separately_from_a_miss(self):
        self.write_snapshot(3, self.now - timedelta(hours=1), self.now - timedelta(minutes=1))
        self.assertEqual(self.post({"hash": DIGEST}).json["observations"][0]["status"], "stale")

    def test_reader_can_reload_an_operator_snapshot_without_restarting(self):
        reader = PrivateLists({"openphish": self.definition}, shutil.which("openssl"))
        self.assertEqual(reader.lookup(DIGEST)[0]["status"], "match")
        self.write_snapshot(3, self.now - timedelta(hours=1), self.now - timedelta(minutes=1))
        with patch("private_reputation.time.monotonic", return_value=reader.refresh_at + 1):
            self.assertEqual(reader.lookup(DIGEST)[0]["status"], "stale")

    def test_scheduled_import_promotes_only_authorized_pinned_bytes(self):
        incoming = self.directory / "provider.txt"
        incoming.write_text(SAMPLE + "\n")
        output = self.directory / "releases"
        job_path = self.directory / "job.json"
        job = {"source": "openphish", "license": "hosted-fixture-license", "revision": "fixture-5", "sequence": 5,
               "input": str(incoming), "sha256": hashlib.sha256(incoming.read_bytes()).hexdigest(),
               "generatedAt": utc_text(self.now - timedelta(minutes=1)),
               "expiresAt": utc_text(self.now + timedelta(hours=1)), "privateKey": str(self.private_key),
               "publicKey": str(self.public_key), "outputRoot": str(output), "authorizedUse": True}
        command = [sys.executable, "scripts/refresh-private-threat-feed.py", "--job", str(job_path)]
        job_path.write_text(json.dumps(job))
        result = subprocess.run(command, capture_output=True, text=True, check=True, timeout=8)
        self.assertEqual(json.loads(result.stdout)["sequence"], 5)
        self.assertEqual((output / "current").resolve(), output / "release-5")
        self.assertNotIn(DIGEST, result.stdout)
        self.assertNotIn(SAMPLE, result.stdout)
        job_path.write_text(json.dumps({**job, "sequence": 6, "sha256": "0" * 64}))
        self.assertNotEqual(subprocess.run(command, capture_output=True, timeout=8).returncode, 0)
        self.assertEqual((output / "current").resolve(), output / "release-5")
