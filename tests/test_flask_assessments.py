import os
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from app import PUBLIC_ASSETS, create_app


class FlaskSecurityTests(unittest.TestCase):
    def setUp(self):
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)
        self.database = Path(temporary_directory.name) / "private" / "assessment.db"
        self.app = self.make_app()
        self.client = self.app.test_client()

    def make_app(self, **config):
        return create_app({
            "TESTING": True,
            "ASSESSMENT_DATABASE": self.database,
            "ASSESSMENT_ORIGIN": None,
            **config,
        })

    def test_only_public_site_assets_are_served(self):
        for asset in PUBLIC_ASSETS:
            with self.subTest(asset=asset), self.client.head(f"/{asset}") as response:
                self.assertEqual(response.status_code, 200)
        self.assertNotIn("static", self.app.view_functions)
        self.client.get("/api/metrics")
        self.assertTrue(self.database.is_file())
        for path in ("/assessment.db", "/instance/assessment.db", "/app.py", "/requirements.txt", "/README.md"):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 404)

    def test_page_and_api_security_headers(self):
        for path in ("/", "/index.html"):
            with self.subTest(path=path):
                response = self.client.get(path, base_url="https://example.test")
                self.assertIn(b'<meta name="assessment-api" content="enabled" />', response.data)
                self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
                self.assertEqual(response.headers["X-Frame-Options"], "DENY")
                self.assertEqual(response.headers["Referrer-Policy"], "no-referrer")
                self.assertEqual(response.headers["Cross-Origin-Resource-Policy"], "same-origin")
                self.assertIn("microphone=(self)", response.headers["Permissions-Policy"])
                self.assertIn("camera=()", response.headers["Permissions-Policy"])
                self.assertEqual(response.headers["Strict-Transport-Security"], "max-age=31536000")
                policy = response.headers["Content-Security-Policy"]
                for directive in (
                    "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
                    "connect-src 'self'", "manifest-src 'self'", "worker-src 'self'",
                    "media-src 'self'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
                ):
                    self.assertIn(directive, policy)
                self.assertNotIn("unsafe-inline", policy)
        response = self.client.get("/api/metrics")
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        self.assertNotIn("Strict-Transport-Security", response.headers)
        self.assertNotIn("Access-Control-Allow-Origin", response.headers)

    def test_pwa_assets_and_non_worker_share_fallback(self):
        with self.client.get("/manifest.webmanifest") as manifest:
            self.assertEqual(manifest.mimetype, "application/manifest+json")
            self.assertEqual(manifest.get_json(force=True)["share_target"]["method"], "POST")
        with self.client.get("/sw.js") as worker:
            self.assertEqual(worker.status_code, 200)
            self.assertIn("max-age=0", worker.headers["Cache-Control"])
        response = self.client.post("/share-target", data={"url": "https://example.invalid/private"})
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["Location"], "./#accessibility-tools")
        self.assertIn("no-store", response.headers["Cache-Control"])
        self.assertNotIn(b"example.invalid", response.data)
        self.assertFalse(self.database.exists())

    def test_image_reader_uses_a_dedicated_same_origin_worker_policy(self):
        for path in ("/", "/app.js", "/message-ocr.js", "/assets/ocr/v7/tesseract.min.js"):
            with self.subTest(path=path), self.client.head(path) as response:
                self.assertNotIn("wasm-unsafe-eval", response.headers["Content-Security-Policy"])
        with self.client.head("/assets/ocr/v7/worker.min.js") as worker:
            self.assertEqual(worker.status_code, 200)
            policy = worker.headers["Content-Security-Policy"]
            self.assertIn("script-src 'self' 'wasm-unsafe-eval'", policy)
            self.assertIn("connect-src 'self'", policy)
            self.assertNotIn("'unsafe-eval'", policy)
        self.assertEqual(self.client.post("/assets/ocr/v7/worker.min.js", data=b"image").status_code, 405)

    def test_only_optional_snapshot_files_are_servable_and_bounded(self):
        with tempfile.TemporaryDirectory() as directory, patch("app.BASE_DIR", Path(directory)):
            snapshot = Path(directory) / "assets" / "threat-snapshot"
            snapshot.mkdir(parents=True)
            manifest = snapshot / "snapshot.json"
            signature = snapshot / "snapshot.sig"
            self.assertEqual(self.client.get("/assets/threat-snapshot/snapshot.json").status_code, 404)
            manifest.write_text('{}', encoding='utf-8')
            signature.write_bytes(b'0' * 64)
            (snapshot / "unapproved.txt").write_text('fixture', encoding='utf-8')
            for filename in ("snapshot.json", "snapshot.sig"):
                with self.client.head(f"/assets/threat-snapshot/{filename}") as response:
                    self.assertEqual(response.status_code, 200)
                    self.assertIn("max-age=0", response.headers["Cache-Control"])
            for name in ("unapproved.txt", "archive.json"):
                self.assertEqual(self.client.get(f"/assets/threat-snapshot/{name}").status_code, 404)
            signature.write_bytes(b'0' * 65)
            self.assertEqual(self.client.head("/assets/threat-snapshot/snapshot.sig").status_code, 404)

    def test_valid_scores_retain_zero_and_store_only_aggregates(self):
        response = self.client.post(
            "/api/assessments",
            json={"pre_score": 0, "post_score": 0, "retention_score": 0, "challenge_score": 0, "senior_mode": 1},
            headers={"Origin": "http://localhost", "Sec-Fetch-Site": "same-origin"},
        )
        self.assertEqual(response.status_code, 201)
        self.assertTrue(response.get_json()["anonymous"])
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        with closing(sqlite3.connect(self.database)) as db:
            self.assertIsNone(db.execute("SELECT name FROM sqlite_master WHERE name = 'assessments'").fetchone())
            totals = db.execute("SELECT * FROM assessment_recorded_totals").fetchone()
        self.assertEqual(totals, (1, 1, 0, 0, 0, 0, 1))
        metrics = self.client.get("/api/metrics").get_json()
        self.assertEqual(metrics["total_participants"], 1)
        self.assertEqual(metrics["avg_pre"], 0)
        self.assertNotIn("legacy_metrics", metrics)

    @unittest.skipIf(os.name == "nt", "POSIX permission modes are unavailable on Windows")
    def test_new_database_directory_and_file_are_private(self):
        self.assertEqual(self.client.get("/api/metrics").status_code, 200)
        self.assertEqual(self.database.parent.stat().st_mode & 0o777, 0o700)
        self.assertEqual(self.database.stat().st_mode & 0o777, 0o600)

    @unittest.skipUnless(hasattr(os, "fchmod"), "Descriptor-based file permissions require POSIX")
    def test_existing_regular_database_permissions_are_tightened(self):
        self.database.parent.mkdir()
        self.database.touch()
        self.database.chmod(0o644)
        response = self.client.get("/api/metrics")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["total_participants"], 0)
        self.assertEqual(self.database.stat().st_mode & 0o777, 0o600)

    @unittest.skipIf(os.name == "nt", "Symlinks can require extra privileges on Windows")
    def test_assessment_database_requires_a_direct_regular_file(self):
        self.database.parent.mkdir()
        sample = self.database.parent / "separate-fixture.txt"
        sample.write_text("separate local fixture", encoding="utf-8")
        self.database.symlink_to(sample)
        response = self.client.get("/api/metrics")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        self.assertEqual(sample.read_text(encoding="utf-8"), "separate local fixture")

    def test_missing_initialized_database_remains_unavailable(self):
        self.assertEqual(self.client.get("/api/metrics").status_code, 200)
        self.database.unlink()
        response = self.client.get("/api/metrics")
        self.assertEqual(response.status_code, 503)
        self.assertFalse(self.database.exists())

    def test_invalid_input_does_not_change_metrics(self):
        baseline = self.client.get("/api/metrics").get_json()
        for payload in (
            {}, [], [1], {"pre_score": 50}, {"pre_score": 60, "post_score": "75"},
            {"pre_score": True, "post_score": 75}, {"pre_score": 60.5, "post_score": 75},
            {"pre_score": 101, "post_score": 75}, {"pre_score": 60, "post_score": -1},
            {"pre_score": 60, "post_score": 75, "senior_mode": 2},
            {"pre_score": 60, "post_score": 75, "comment": "example"},
        ):
            with self.subTest(payload=payload):
                self.assertEqual(self.client.post("/api/assessments", json=payload).status_code, 400)
        for body, content_type, expected in (
            ("sample", "text/plain", 415),
            ("{", "application/json", 400),
            ('{"pre_score":50,"pre_score":51,"post_score":70}', "application/json", 400),
            ('{"pre_score":NaN,"post_score":70}', "application/json", 400),
        ):
            with self.subTest(content_type=content_type, status=expected):
                response = self.client.post("/api/assessments", data=body, content_type=content_type)
                self.assertEqual(response.status_code, expected)
                self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        oversized = self.make_app().test_client().post(
            "/api/assessments", data="x" * 1025, content_type="application/json",
        )
        self.assertEqual(oversized.status_code, 413)
        self.assertEqual(self.client.get("/api/metrics").get_json(), baseline)

    @unittest.skipIf(os.name == "nt", "Symlinks can require extra privileges on Windows")
    def test_public_allowlist_rejects_asset_symlinks(self):
        target = self.database.parent.parent / "private-fixture.txt"
        target.write_text("private fixture", encoding="utf-8")
        assets = target.parent / "public"
        assets.mkdir()
        (assets / "styles.css").symlink_to(target)
        (assets / "index.html").symlink_to(target)
        with patch("app.BASE_DIR", assets):
            for route in ("/", "/index.html", "/styles.css"):
                with self.subTest(route=route):
                    response = self.client.get(route)
                    self.assertEqual(response.status_code, 404)
                    self.assertNotIn(b"private fixture", response.data)

    def test_browser_submission_is_scoped_to_same_origin(self):
        data = {"pre_score": 60, "post_score": 75}
        for headers in (
            {"Origin": "https://example.test"},
            {"Sec-Fetch-Site": "cross-site"},
            {"Sec-Fetch-Site": "same-site"},
        ):
            with self.subTest(headers=headers):
                response = self.client.post("/api/assessments", json=data, headers=headers)
                self.assertEqual(response.status_code, 403)
        self.assertFalse(self.database.exists())
        configured_client = self.make_app(ASSESSMENT_ORIGIN="https://example.test").test_client()
        response = configured_client.post(
            "/api/assessments", json=data,
            headers={"Origin": "https://example.test", "Sec-Fetch-Site": "same-origin"},
        )
        self.assertEqual(response.status_code, 201)

    def test_rate_limits_use_direct_address_and_reset(self):
        client = self.make_app(ASSESSMENT_REQUESTS_PER_ADDRESS=1, ASSESSMENT_REQUESTS_TOTAL=2).test_client()
        data = {"pre_score": 60, "post_score": 75}
        with patch("app.time.monotonic", return_value=100) as clock:
            response = client.post("/api/assessments", json=data)
            self.assertEqual(response.status_code, 201)
            response = client.post("/api/assessments", json=data, headers={"X-Forwarded-For": "192.0.2.2"})
            self.assertEqual(response.status_code, 429)
            self.assertEqual(response.headers["Retry-After"], "60")
            response = client.post("/api/assessments", json=data, environ_overrides={"REMOTE_ADDR": "192.0.2.3"})
            self.assertEqual(response.status_code, 201)
            response = client.post("/api/assessments", json=data, environ_overrides={"REMOTE_ADDR": "192.0.2.4"})
            self.assertEqual(response.status_code, 429)
            clock.return_value = 160
            self.assertEqual(client.post("/api/assessments", json=data).status_code, 201)

    def test_legacy_database_schema_and_records_are_preserved(self):
        self.database.parent.mkdir()
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute(
                """CREATE TABLE assessments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    pre_score INTEGER NOT NULL,
                    post_score INTEGER NOT NULL,
                    challenge_score INTEGER NOT NULL,
                    senior_mode INTEGER NOT NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )"""
            )
            db.execute(
                "INSERT INTO assessments (pre_score, post_score, challenge_score, senior_mode, created_at) "
                "VALUES (40, 60, 50, 0, '2000-01-01 00:00:00')"
            )
        metrics = self.client.get("/api/metrics").get_json()
        self.assertEqual(metrics["total_participants"], 0)
        self.assertEqual(metrics["legacy_metrics"], {"total_participants": 1, "avg_pre": 40,
                         "avg_post": 60, "avg_challenge": 50})
        response = self.client.post("/api/assessments", json={"pre_score": 70, "post_score": 90})
        self.assertEqual(response.status_code, 201)
        with closing(sqlite3.connect(self.database)) as db:
            rows = db.execute("SELECT pre_score, post_score, created_at FROM assessments ORDER BY id").fetchall()
            columns = [row[1] for row in db.execute("PRAGMA table_info(assessments)")]
        self.assertEqual(rows, [(40, 60, "2000-01-01 00:00:00")])
        self.assertNotIn("retention_score", columns)
        restarted_metrics = self.make_app().test_client().get("/api/metrics").get_json()
        self.assertEqual(restarted_metrics["total_participants"], 1)
        self.assertEqual(restarted_metrics["avg_retention"], 90)
        self.assertEqual(restarted_metrics["legacy_metrics"], metrics["legacy_metrics"])

    def test_old_aggregates_remain_unclassified_and_new_scores_are_separate(self):
        self.database.parent.mkdir()
        old = (1, 6, 370, 475, 454, 460, 3)
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute(
                """CREATE TABLE assessment_totals (
                    id INTEGER PRIMARY KEY, submissions INTEGER, pre_total INTEGER, post_total INTEGER,
                    retention_total INTEGER, challenge_total INTEGER, senior_total INTEGER
                )"""
            )
            db.execute("INSERT INTO assessment_totals VALUES (?, ?, ?, ?, ?, ?, ?)", old)
        first = self.client.get("/api/metrics").get_json()
        self.assertEqual(first["total_participants"], 0)
        self.assertEqual(first["avg_pre"], 0)
        self.assertEqual(first["legacy_metrics"]["total_participants"], 6)
        self.assertEqual(first["legacy_metrics"]["avg_pre"], 61.7)
        self.assertEqual(self.client.post("/api/assessments", json={"pre_score": 40, "post_score": 60}).status_code, 201)
        restarted = self.make_app().test_client().get("/api/metrics").get_json()
        self.assertEqual(restarted["total_participants"], 1)
        self.assertEqual(restarted["avg_pre"], 40)
        self.assertEqual(first["legacy_metrics"], restarted["legacy_metrics"])
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(db.execute("SELECT * FROM assessment_totals").fetchone(), old)

    def test_two_app_workers_initialize_empty_metrics_consistently(self):
        clients = [self.make_app().test_client(), self.make_app().test_client()]

        def get_metric_count(client):
            return client.get("/api/metrics").get_json()["total_participants"]

        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertEqual(list(executor.map(get_metric_count, clients)), [0, 0])


if __name__ == "__main__":
    unittest.main()
