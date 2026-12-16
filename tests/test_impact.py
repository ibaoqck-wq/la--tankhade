import hashlib
import hmac
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from app import create_app
from impact import current_day


BASE_DATE = date(2027, 3, 23)
BASE_DAY = (BASE_DATE - date(1970, 1, 1)).days
TEST_SECRET = "synthetic-impact-study-secret-for-tests-only"


class ImpactStudyTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.database = Path(folder.name) / "private" / "impact.db"
        self.app = self.make_app()
        self.client = self.app.test_client()

    def make_app(self, **overrides):
        return create_app({
            "TESTING": True,
            "IMPACT_STUDY_ENABLED": True,
            "IMPACT_STUDY_SECRET": TEST_SECRET,
            "IMPACT_STUDY_DATABASE": self.database,
            "ASSESSMENT_ORIGIN": None,
            "ASSESSMENT_REQUESTS_PER_ADDRESS": 100,
            "ASSESSMENT_REQUESTS_TOTAL": 100,
            **overrides,
        })

    @staticmethod
    def synthetic_code(participant):
        return f"{participant:032x}"

    def code_hash(self, participant, purpose="stages"):
        material = f"la-tankhade-impact:{purpose}:v1:{self.synthetic_code(participant)}"
        return hashlib.sha256(material.encode()).hexdigest()

    def stage(self, participant, phase, *, day=BASE_DAY, headers=None, **overrides):
        payload = {
            "codeHash": self.code_hash(participant),
            "phase": phase,
            "choices": ["b", "c", "a"],
            "twoFactor": None if phase == "pre" else "skip",
            "consent": True,
            **overrides,
        }
        with patch("impact.current_day", return_value=day):
            return self.client.post("/api/impact/stage", json=payload, headers=headers)

    def survey(self, participant, *, day=BASE_DAY, headers=None, **overrides):
        with patch("impact.current_day", return_value=day):
            return self.client.post("/api/impact/needs", json={
                "codeHash": self.code_hash(participant, "needs"),
                "topic": "banking",
                "barrier": "verify",
                "format": "examples",
                "exposure": "none",
                "consent": True,
                **overrides,
            }, headers=headers)

    def release(self, day=BASE_DAY, *, now=None, confirmation="y\n"):
        through = (date(1970, 1, 1) + timedelta(days=day)).isoformat()
        with patch("impact.current_day", return_value=day + 1 if now is None else now):
            return self.app.test_cli_runner().invoke(args=["impact", "release-report", "--through", through], input=confirmation)

    def public_metrics(self, day=BASE_DAY):
        result = self.release(day)
        self.assertEqual(result.exit_code, 0, result.output)
        response = self.client.get("/api/impact/metrics")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        return response.get_json()

    def test_shared_study_requires_explicit_enable_and_secret(self):
        disabled_app = self.make_app(IMPACT_STUDY_ENABLED=False)
        disabled = disabled_app.test_client()
        self.assertNotIn("impact", disabled_app.blueprints)
        self.assertEqual(disabled.get("/api/impact/metrics").status_code, 404)
        self.assertIn(disabled.post("/api/impact/stage", json={}).status_code, (404, 405))
        self.assertFalse(self.database.exists())
        with self.assertRaises(ValueError):
            self.make_app(IMPACT_STUDY_SECRET="short-test-secret")

    def test_calendar_uses_riyadh_date_at_utc_boundary(self):
        moment = datetime(2027, 3, 22, 21, 0, tzinfo=timezone.utc)
        with patch("impact.datetime") as clock:
            clock.now.side_effect = moment.astimezone
            self.assertEqual(current_day(), BASE_DAY)
            clock.now.assert_called_once_with(timezone(timedelta(hours=3)))

    def test_assessment_requires_consent_hash_and_controlled_choices(self):
        for fields in (
            {"consent": False}, {"consent": 1}, {"codeHash": self.synthetic_code(1)},
            {"choices": ["a", "b"]}, {"choices": ["a", "b", "d"]},
            {"twoFactor": "activated"}, {"comment": "test-only"},
        ):
            with self.subTest(fields=fields):
                rejected = self.stage(1, "pre", **fields)
                self.assertEqual(rejected.status_code, 400)
                self.assertEqual(rejected.get_json(), {"error": "invalid"})
        self.assertFalse(self.database.exists())

    def test_matching_requires_prerequisites_and_uses_post_day(self):
        response = self.stage(1, "post")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.get_json()["error"], "pre_required")
        self.assertEqual(self.stage(1, "pre", day=BASE_DAY - 3).status_code, 201)
        response = self.stage(1, "followup")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.get_json()["error"], "post_required")
        response = self.stage(1, "post")
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.get_json()["followup"], {
            "start": (BASE_DATE + timedelta(days=21)).isoformat(),
            "end": (BASE_DATE + timedelta(days=28)).isoformat(),
        })
        response = self.stage(2, "followup", day=BASE_DAY + 21)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.get_json()["error"], "pre_required")

    def test_followup_includes_21_and_28_and_excludes_adjacent_days(self):
        for participant, (offset, expected) in enumerate(((20, 409), (21, 201), (28, 201), (29, 409)), 1):
            with self.subTest(offset=offset):
                self.assertEqual(self.stage(participant, "pre").status_code, 201)
                self.assertEqual(self.stage(participant, "post").status_code, 201)
                response = self.stage(participant, "followup", day=BASE_DAY + offset)
                self.assertEqual(response.status_code, expected)
                if expected == 409:
                    self.assertEqual(response.get_json()["error"], "followup_window")
                else:
                    self.assertEqual(response.get_json()["status"], "recorded")

    def test_retries_do_not_replace_a_stage_or_restart_followup(self):
        self.assertEqual(self.stage(1, "pre").status_code, 201)
        original = self.stage(1, "post", twoFactor="activated")
        same = self.stage(1, "post", day=BASE_DAY + 7, twoFactor="activated")
        conflict = self.stage(1, "post", choices=["b", "a", "c"], twoFactor="activated")
        self.assertEqual(original.status_code, 201)
        self.assertEqual(same.status_code, 200)
        self.assertEqual(same.get_json(), original.get_json())
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.get_json()["error"], "already_recorded")
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM impact_stages").fetchone()[0], 2)

    def test_needs_is_independent_and_accepts_fixed_categories_only(self):
        for fields in ({"consent": False}, {"topic": "test-only"}, {"extra": "test-only"}):
            with self.subTest(fields=fields):
                self.assertEqual(self.survey(1, **fields).status_code, 400)
        self.assertFalse(self.database.exists())
        self.assertEqual(self.survey(1).status_code, 201)
        self.assertEqual(self.survey(1).status_code, 200)
        changed = self.survey(1, topic="shopping")
        self.assertEqual(changed.status_code, 409)
        self.assertEqual(changed.get_json(), {"error": "already_recorded"})
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM impact_needs").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM impact_stages").fetchone()[0], 0)

    def test_storage_keeps_only_domain_separated_keyed_identifiers(self):
        self.assertEqual(self.stage(1, "pre").status_code, 201)
        self.assertEqual(self.survey(1).status_code, 201)
        expected = []
        for purpose in ("stages", "needs"):
            digest = self.code_hash(1, purpose)
            message = f"la-tankhade-impact:{purpose}:v1:{digest}".encode()
            expected.append(hmac.new(TEST_SECRET.encode(), message, hashlib.sha256).hexdigest())
        with closing(sqlite3.connect(self.database)) as db:
            stored_participant = db.execute("SELECT participant FROM impact_stages").fetchone()[0]
            stored_respondent = db.execute("SELECT respondent FROM impact_needs").fetchone()[0]
            columns = [column[1] for column in db.execute("PRAGMA table_info(impact_stages)")]
        self.assertEqual([stored_participant, stored_respondent], expected)
        self.assertNotEqual(stored_participant, stored_respondent)
        self.assertEqual(columns, ["participant", "phase", "day", "score", "two_factor",
                                   "pilot_detection", "pilot_reporting", "pilot_ease", "pilot_satisfaction"])
        stored_bytes = self.database.read_bytes()
        for secret in (self.synthetic_code(1), self.code_hash(1), self.code_hash(1, "needs"), TEST_SECRET):
            self.assertNotIn(secret.encode(), stored_bytes)
        self.assertEqual(self.client.get("/instance/impact.db").status_code, 404)

    def test_public_metrics_do_not_return_small_groups_or_identifiers(self):
        for participant in range(1, 5):
            self.assertEqual(self.stage(participant, "pre").status_code, 201)
            self.assertEqual(self.stage(participant, "post", twoFactor="activated").status_code, 201)
            self.assertEqual(self.survey(participant).status_code, 201)
        results = self.public_metrics()
        self.assertEqual(results, {
            "asOf": BASE_DATE.isoformat(),
            "minimumGroup": 5,
            "phases": {"pre": None, "post": None, "followup": None},
            "postPair": None,
            "followupPair": None,
            "twoFactor": {"post": None, "followup": None},
            "needs": None,
        })

    def test_only_thresholded_matched_groups_and_behavior_are_aggregated(self):
        reports = ["activated"] * 5 + ["inactive"] * 4 + ["already-active", "unsure", "skip"]
        for participant, activation in enumerate(reports, 1):
            self.assertEqual(self.stage(participant, "pre", choices=["b", "a", "c"]).status_code, 201)
            self.assertEqual(self.stage(participant, "post", twoFactor=activation).status_code, 201)
            if participant <= 5:
                self.assertEqual(self.stage(
                    participant, "followup", day=BASE_DAY + 21,
                    choices=["b", "c", "c"], twoFactor="activated",
                ).status_code, 201)
        self.assertEqual(self.stage(13, "pre").status_code, 201)
        results = self.public_metrics(day=BASE_DAY + 21)
        self.assertEqual(results["phases"], {"pre": 13, "post": 12, "followup": 5})
        self.assertEqual(results["postPair"], {"n": 12, "pre": 1.0, "post": 3.0})
        self.assertEqual(results["followupPair"], {"n": 5, "pre": 1.0, "post": 3.0, "followup": 2.0})
        self.assertEqual(results["twoFactor"], {"post": {"n": 10, "activated": 5}, "followup": None})

    def test_pilot_validates_explicit_answers_and_migrates_existing_stages(self):
        self.database.parent.mkdir()
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("CREATE TABLE impact_stages (participant TEXT, phase TEXT, day INTEGER, score INTEGER, "
                       "two_factor TEXT, PRIMARY KEY (participant, phase))")
            db.execute("INSERT INTO impact_stages VALUES (?, 'pre', ?, 2, NULL)", ("legacy-test-row", BASE_DAY))
        invalid = (
            {"detection": "b", "reporting": None, "ease": None, "satisfaction": None},
            {"detection": "b", "reporting": "a", "ease": 2, "satisfaction": None},
            {"detection": "b", "reporting": "a", "ease": None, "satisfaction": None, "name": "fixture"},
        )
        for item in invalid:
            self.assertEqual(self.stage(1, "pre", pilot=item).status_code, 400)
        pre = {"detection": "a", "reporting": "a", "ease": None, "satisfaction": None}
        self.assertEqual(self.stage(1, "pre", pilot=pre, consent=False).status_code, 400)
        self.assertEqual(self.stage(1, "pre", pilot=pre).status_code, 201)
        self.assertEqual(self.stage(1, "pre", pilot=pre).status_code, 200)
        self.assertEqual(self.stage(1, "pre").status_code, 200)
        self.assertEqual(self.stage(1, "pre", pilot={**pre, "detection": "b"}).status_code, 409)
        self.assertEqual(self.stage(1, "post", pilot={**pre, "ease": True}).status_code, 400)
        self.assertEqual(self.stage(1, "post", pilot={**pre, "ease": 3, "satisfaction": 2}).status_code, 201)
        self.assertEqual(self.stage(1, "followup", day=BASE_DAY + 21, pilot=pre).status_code, 400)
        with closing(sqlite3.connect(self.database)) as db:
            old = db.execute("SELECT score, pilot_detection FROM impact_stages WHERE participant = 'legacy-test-row'").fetchone()
            self.assertEqual(old, (2, None))
            self.assertEqual(db.execute("SELECT pilot_detection, pilot_reporting, pilot_ease, pilot_satisfaction "
                                        "FROM impact_stages WHERE phase = 'post'").fetchone(), (0, 1, 3, 2))

    def test_publish_pilot_only_for_thresholded_cohorts_to_version_two(self):
        for participant in range(1, 7):
            pre = {"detection": "b" if participant == 1 else "a", "reporting": "b", "ease": None, "satisfaction": None}
            self.assertEqual(self.stage(participant, "pre", pilot=pre).status_code, 201)
            if participant < 6:
                post = {"detection": "b", "reporting": "a", "ease": 3, "satisfaction": 2 if participant < 5 else None}
                self.assertEqual(self.stage(participant, "post", pilot=post).status_code, 201)
            else:
                # A participant with only core post answers does not join the paired knowledge cohort.
                self.assertEqual(self.stage(participant, "post").status_code, 201)
        self.assertNotIn("pilot", self.public_metrics())
        report = self.client.get("/api/impact/metrics?version=2").get_json()
        self.assertEqual(report["pilot"], {
            "knowledge": {"n": 5, "detectionPre": 20.0, "detectionPost": 100.0, "reportingPre": 0.0, "reportingPost": 100.0},
            "ease": {"n": 5, "average": 3.0}, "satisfaction": None,
        })
        for participant in range(7, 12):
            self.assertEqual(self.stage(participant, "pre", day=BASE_DAY + 1).status_code, 201)
            if participant == 7:
                ease_only = {"detection": None, "reporting": None, "ease": 2, "satisfaction": None}
                self.assertEqual(self.stage(participant, "post", day=BASE_DAY + 1, pilot=ease_only).status_code, 201)
            else:
                self.assertEqual(self.stage(participant, "post", day=BASE_DAY + 1).status_code, 201)
        blocked = self.release(BASE_DAY + 1)
        self.assertNotEqual(blocked.exit_code, 0)
        self.assertIn("fewer than the minimum", blocked.output)
        self.assertEqual(self.client.get("/api/impact/metrics?version=2").get_json(), report)

    def test_public_snapshot_requires_closed_date_and_does_not_change_with_writes(self):
        for participant in range(1, 6):
            self.assertEqual(self.stage(participant, "pre").status_code, 201)
            self.assertEqual(self.stage(participant, "post").status_code, 201)
        empty = self.client.get("/api/impact/metrics").get_json()
        self.assertIsNone(empty["asOf"])
        self.assertIsNone(empty["postPair"])
        self.assertNotEqual(self.release(now=BASE_DAY).exit_code, 0)
        self.assertNotEqual(self.release(confirmation="n\n").exit_code, 0)

        released = self.public_metrics()
        self.assertEqual(released["postPair"]["n"], 5)
        self.assertEqual(self.stage(6, "pre", day=BASE_DAY + 1).status_code, 201)
        self.assertEqual(self.stage(6, "post", day=BASE_DAY + 1).status_code, 201)
        self.assertEqual(self.client.get("/api/impact/metrics").get_json(), released)
        blocked = self.release(BASE_DAY + 1)
        self.assertNotEqual(blocked.exit_code, 0)
        self.assertIn("fewer than the minimum", blocked.output)
        self.assertEqual(self.client.get("/api/impact/metrics").get_json(), released)

    def test_complementary_pair_and_future_rows_are_not_released(self):
        for participant in range(1, 8):
            self.assertEqual(self.stage(participant, "pre").status_code, 201)
            self.assertEqual(self.stage(participant, "post", day=BASE_DAY + (24 if participant == 7 else 0)).status_code, 201)
            if participant <= 5:
                self.assertEqual(self.stage(participant, "followup", day=BASE_DAY + 21).status_code, 201)
        results = self.public_metrics(day=BASE_DAY + 21)
        self.assertIsNone(results["postPair"])
        self.assertEqual(results["phases"], {"pre": 7, "post": 6, "followup": 5})
        self.assertEqual(results["followupPair"]["n"], 5)

    def test_authorized_withdrawal_removes_only_private_source_records(self):
        for participant in (1, 2):
            self.assertEqual(self.stage(participant, "pre").status_code, 201)
            self.assertEqual(self.survey(participant).status_code, 201)
        released = self.public_metrics()
        code = self.synthetic_code(1)
        runner = self.app.test_cli_runner()
        canceled = runner.invoke(args=["impact", "withdraw-participation"], input=f"{code}\nn\n")
        self.assertNotEqual(canceled.exit_code, 0)
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM impact_stages").fetchone()[0], 2)
        result = runner.invoke(args=["impact", "withdraw-participation"], input=f"{code}\ny\n")
        self.assertEqual(result.exit_code, 0, result.output)
        self.assertNotIn(code, result.output)
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM impact_stages").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM impact_needs").fetchone()[0], 1)
        self.assertEqual(self.client.get("/api/impact/metrics").get_json(), released)
        self.assertEqual(self.stage(2, "post").status_code, 201)
        self.assertEqual(self.stage(1, "post").status_code, 409)

    def test_needs_aggregation_hides_dimensions_with_rare_responses(self):
        for participant in range(1, 11):
            response = self.survey(
                participant,
                topic="banking" if participant <= 5 else "shopping",
                barrier="verify" if participant <= 9 else "report",
                exposure="none" if participant <= 5 else "one",
            )
            self.assertEqual(response.status_code, 201)
        results = self.public_metrics()["needs"]
        self.assertEqual(results["n"], 10)
        self.assertEqual(results["topic"], {
            "banking": 5, "shopping": 5, "impersonation": 0, "jobs": 0, "privacy": 0, "unsure": 0,
        })
        self.assertIsNone(results["barrier"])
        self.assertIsNone(results["format"])
        self.assertEqual(results["exposure"], {"none": 5, "one": 5, "multiple": 0, "unsure": 0})

    def test_write_endpoints_apply_origin_content_type_and_rate_limits(self):
        for path in ("/api/impact/stage", "/api/impact/needs"):
            with self.subTest(path=path):
                response = self.client.post(path, json={}, headers={"Origin": "https://example.test"})
                self.assertEqual(response.status_code, 403)
                response = self.client.post(path, json={}, headers={"Sec-Fetch-Site": "cross-site"})
                self.assertEqual(response.status_code, 403)
                response = self.client.post(path, data="test-only", content_type="text/plain")
                self.assertEqual(response.status_code, 415)
        self.assertFalse(self.database.exists())
        self.client = self.make_app(ASSESSMENT_REQUESTS_PER_ADDRESS=1).test_client()
        headers = {"Origin": "http://localhost", "Sec-Fetch-Site": "same-origin"}
        self.assertEqual(self.stage(1, "pre", headers=headers).status_code, 201)
        response = self.survey(1, headers=headers)
        self.assertEqual(response.status_code, 429)
        self.assertGreater(int(response.headers["Retry-After"]), 0)


if __name__ == "__main__":
    unittest.main()
