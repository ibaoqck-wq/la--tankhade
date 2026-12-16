"""Opt-in impact study. Flask installations can enable shared anonymous aggregates.

Study rows use a keyed digest of a browser-generated code digest. The public
API returns only explicitly released, thresholded snapshots. Operators should
restrict server and backup access and approve retention before enabling collection.
"""

import hashlib
import hmac
import json
import os
import re
import sqlite3
import threading
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import click
from flask import Blueprint, current_app, g, jsonify, request

impact = Blueprint("impact", __name__, url_prefix="/api/impact")
EPOCH = date(1970, 1, 1)
RIYADH = timezone(timedelta(hours=3))
MIN_COHORT = 5
WINDOW_START = 21
WINDOW_END = 28
PHASES = ("pre", "post", "followup")
RIGHT_CHOICES = ("b", "c", "a")
TWO_FACTOR = ("already-active", "activated", "inactive", "unsure", "skip")
PILOT_COLUMNS = ("pilot_detection", "pilot_reporting", "pilot_ease", "pilot_satisfaction")
PILOT_FIELDS = {"detection", "reporting", "ease", "satisfaction"}
NEEDS_OPTIONS = {
    "topic": ("impersonation", "banking", "shopping", "jobs", "privacy", "unsure"),
    "barrier": ("identify", "verify", "report", "account", "unsure"),
    "format": ("examples", "workshop", "family", "guide", "unsure"),
    "exposure": ("none", "one", "multiple", "unsure"),
}


def register_impact(app):
    enabled = app.config.get("IMPACT_STUDY_ENABLED", os.environ.get("IMPACT_STUDY_ENABLED") == "1")
    if not enabled:
        return
    secret = app.config.get("IMPACT_STUDY_SECRET") or os.environ.get("IMPACT_STUDY_SECRET", "")
    if len(secret.encode()) < 32:
        raise ValueError("An enabled impact study requires a stable, high-entropy IMPACT_STUDY_SECRET.")
    default_path = os.environ.get("IMPACT_STUDY_DB_PATH") or Path(app.instance_path) / "impact.db"
    app.extensions["impact_study"] = {
        "secret": secret.encode(),
        "path": Path(app.config.get("IMPACT_STUDY_DATABASE", default_path)),
        "lock": threading.Lock(),
        "initialized": False,
    }
    app.teardown_appcontext(close_impact_database)
    app.register_blueprint(impact)


def close_impact_database(error):
    db = g.pop("impact_db", None)
    if db is not None:
        db.close()


def impact_database():
    if "impact_db" not in g:
        state = current_app.extensions["impact_study"]
        path = state["path"]
        with state["lock"]:
            if not state["initialized"]:
                path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                try:
                    descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                except FileExistsError:
                    pass
                else:
                    os.close(descriptor)
            g.impact_db = sqlite3.connect(path.resolve().as_uri() + "?mode=rw", uri=True)
            g.impact_db.row_factory = sqlite3.Row
            if not state["initialized"]:
                initialize_impact_database(g.impact_db)
                state["initialized"] = True
    return g.impact_db


def initialize_impact_database(db):
    with db:
        db.executescript(
            """
            BEGIN IMMEDIATE;
            CREATE TABLE IF NOT EXISTS impact_stages (
                participant TEXT NOT NULL,
                phase TEXT NOT NULL CHECK(phase IN ('pre', 'post', 'followup')),
                day INTEGER NOT NULL,
                score INTEGER NOT NULL CHECK(score BETWEEN 0 AND 3),
                two_factor TEXT,
                PRIMARY KEY(participant, phase)
            );
            CREATE TABLE IF NOT EXISTS impact_needs (
                respondent TEXT PRIMARY KEY,
                topic TEXT NOT NULL,
                barrier TEXT NOT NULL,
                format TEXT NOT NULL,
                exposure TEXT NOT NULL,
                day INTEGER
            );
            CREATE TABLE IF NOT EXISTS impact_public_report (
                id INTEGER PRIMARY KEY CHECK(id = 1),
                cutoff INTEGER NOT NULL,
                payload TEXT NOT NULL
            );
            """
        )
        columns = {row["name"] for row in db.execute("PRAGMA table_info(impact_needs)")}
        if "day" not in columns:
            # Keep earlier survey rows without inventing dates for publication.
            db.execute("ALTER TABLE impact_needs ADD COLUMN day INTEGER")
        stages = {row["name"] for row in db.execute("PRAGMA table_info(impact_stages)")}
        for column, bounds in zip(PILOT_COLUMNS, ((0, 1), (0, 1), (1, 3), (1, 3))):
            if column not in stages:
                lower, upper = bounds
                db.execute(f"ALTER TABLE impact_stages ADD COLUMN {column} INTEGER "
                           f"CHECK({column} BETWEEN {lower} AND {upper})")


def current_day():
    return (datetime.now(RIYADH).date() - EPOCH).days


def date_label(day):
    return (EPOCH + timedelta(days=day)).isoformat()


def dates_for_followup(post_day):
    return {"start": date_label(post_day + WINDOW_START), "end": date_label(post_day + WINDOW_END)}


def pseudonym(code_hash, purpose):
    if not isinstance(code_hash, str) or re.fullmatch(r"[a-f0-9]{64}", code_hash) is None:
        return None
    key = current_app.extensions["impact_study"]["secret"]
    message = f"la-tankhade-impact:{purpose}:v1:{code_hash}".encode()
    return hmac.new(key, message, hashlib.sha256).hexdigest()


@impact.before_request
def protect_study_writes():
    if request.method != "POST":
        return None
    allowed = current_app.config["ASSESSMENT_ORIGIN"] or request.host_url.rstrip("/")
    origin = request.headers.get("Origin")
    fetch_site = request.headers.get("Sec-Fetch-Site")
    if (origin is not None and origin != allowed) or fetch_site not in (None, "same-origin", "none"):
        return jsonify(error="origin"), 403
    limiter = current_app.extensions["assessment_rate_limiter"]
    retry_after = limiter.retry_after(request.remote_addr or "")
    if retry_after:
        return jsonify(error="rate"), 429, {"Retry-After": str(retry_after)}
    if not request.is_json:
        return jsonify(error="content_type"), 415
    return None


def read_payload(fields, optional=()):
    try:
        value = request.get_json(silent=True)
    except RecursionError:
        return None
    if not isinstance(value, dict) or not fields <= value.keys() <= fields.union(optional):
        return None
    return value


def score_pilot(pilot, phase):
    if not isinstance(pilot, dict) or pilot.keys() != PILOT_FIELDS or phase == "followup":
        return None
    detection, reporting = pilot["detection"], pilot["reporting"]
    if (detection is None) != (reporting is None):
        return None
    if detection is not None and (detection not in ("a", "b", "c") or reporting not in ("a", "b", "c")):
        return None
    ratings = (pilot["ease"], pilot["satisfaction"])
    if any(value is not None and (phase != "post" or type(value) is not int or not 1 <= value <= 3) for value in ratings):
        return None
    knowledge = (None, None) if detection is None else (int(detection == "b"), int(reporting == "a"))
    return (*knowledge, *ratings)


@impact.post("/stage")
def save_stage():
    data = read_payload({"codeHash", "phase", "choices", "twoFactor", "consent"}, {"pilot"})
    if data is None or data["consent"] is not True:
        return jsonify(error="invalid"), 400
    participant = pseudonym(data["codeHash"], "stages")
    phase, choices, two_factor = data["phase"], data["choices"], data["twoFactor"]
    if participant is None or phase not in PHASES or not isinstance(choices, list):
        return jsonify(error="invalid"), 400
    if len(choices) != len(RIGHT_CHOICES) or any(choice not in ("a", "b", "c") for choice in choices):
        return jsonify(error="invalid"), 400
    if (phase == "pre" and two_factor is not None) or (phase != "pre" and two_factor not in TWO_FACTOR):
        return jsonify(error="invalid"), 400
    pilot = score_pilot(data["pilot"], phase) if "pilot" in data else (None,) * len(PILOT_COLUMNS)
    if pilot is None:
        return jsonify(error="invalid"), 400
    score = sum(choice == correct for choice, correct in zip(choices, RIGHT_CHOICES))
    db = impact_database()
    with db:
        db.execute("BEGIN IMMEDIATE")
        today = current_day()
        prior = {row["phase"]: row for row in db.execute(
            "SELECT phase, day, score, two_factor, pilot_detection, pilot_reporting, pilot_ease, pilot_satisfaction "
            "FROM impact_stages WHERE participant = ?", (participant,),
        )}
        post_day = prior["post"]["day"] if "post" in prior else None
        followup = dates_for_followup(post_day) if post_day is not None else None
        if phase in prior:
            old = prior[phase]
            same_pilot = "pilot" not in data or tuple(old[column] for column in PILOT_COLUMNS) == pilot
            if old["score"] == score and old["two_factor"] == two_factor and same_pilot:
                return jsonify(status="recorded", score=score, followup=followup), 200
            return jsonify(error="already_recorded", followup=followup), 409
        if phase != "pre" and "pre" not in prior:
            return jsonify(error="pre_required"), 409
        if phase != "pre" and today < prior["pre"]["day"]:
            return jsonify(error="calendar"), 409
        if phase == "followup":
            if post_day is None:
                return jsonify(error="post_required"), 409
            if not WINDOW_START <= today - post_day <= WINDOW_END:
                return jsonify(error="followup_window", followup=followup), 409
        db.execute(
            "INSERT INTO impact_stages (participant, phase, day, score, two_factor, "
            "pilot_detection, pilot_reporting, pilot_ease, pilot_satisfaction) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (participant, phase, today, score, two_factor, *pilot),
        )
    if phase == "post":
        followup = dates_for_followup(today)
    return jsonify(status="recorded", score=score, followup=followup), 201


@impact.post("/needs")
def save_needs():
    data = read_payload({"codeHash", "consent", *NEEDS_OPTIONS})
    if data is None or data["consent"] is not True:
        return jsonify(error="invalid"), 400
    respondent = pseudonym(data["codeHash"], "needs")
    if respondent is None or any(data[key] not in values for key, values in NEEDS_OPTIONS.items()):
        return jsonify(error="invalid"), 400
    values = tuple(data[key] for key in NEEDS_OPTIONS)
    db = impact_database()
    with db:
        db.execute("BEGIN IMMEDIATE")
        old = db.execute(
            "SELECT topic, barrier, format, exposure FROM impact_needs WHERE respondent = ?", (respondent,),
        ).fetchone()
        if old is not None:
            if tuple(old) == values:
                return jsonify(status="recorded"), 200
            return jsonify(error="already_recorded"), 409
        db.execute(
            "INSERT INTO impact_needs (respondent, topic, barrier, format, exposure, day) VALUES (?, ?, ?, ?, ?, ?)",
            (respondent, *values, current_day()),
        )
    return jsonify(status="recorded"), 201


def public_count(count):
    return count if count >= MIN_COHORT else None


def summarize_pair(db, cutoff, followup=False):
    if followup:
        row = db.execute(
            """
            SELECT COUNT(*) AS n, AVG(pre.score) AS pre, AVG(post.score) AS post, AVG(later.score) AS followup
            FROM impact_stages AS pre
            JOIN impact_stages AS post ON post.participant = pre.participant AND post.phase = 'post'
            JOIN impact_stages AS later ON later.participant = pre.participant AND later.phase = 'followup'
            WHERE pre.phase = 'pre' AND pre.day <= ? AND post.day <= ? AND later.day <= ?
            """,
            (cutoff, cutoff, cutoff),
        ).fetchone()
    else:
        row = db.execute(
            """
            SELECT COUNT(*) AS n, AVG(pre.score) AS pre, AVG(post.score) AS post
            FROM impact_stages AS pre
            JOIN impact_stages AS post ON post.participant = pre.participant AND post.phase = 'post'
            WHERE pre.phase = 'pre' AND pre.day <= ? AND post.day <= ?
            """,
            (cutoff, cutoff),
        ).fetchone()
    if not public_count(row["n"]):
        return None
    return {"n": row["n"], **{key: round(row[key], 2) for key in row.keys() if key != "n"}}


def summarize_two_factor(db, cutoff, phase):
    row = db.execute(
        """
        SELECT COUNT(*) AS n, SUM(two_factor = 'activated') AS activated
        FROM impact_stages
        WHERE phase = ? AND day <= ? AND two_factor IN ('activated', 'already-active', 'inactive')
        """,
        (phase, cutoff),
    ).fetchone()
    activated = row["activated"] or 0
    if not public_count(activated) or not public_count(row["n"] - activated):
        return None
    return {"n": row["n"], "activated": activated}


def summarize_needs(db, cutoff):
    count = db.execute("SELECT COUNT(*) FROM impact_needs WHERE day <= ?", (cutoff,)).fetchone()[0]
    if not public_count(count):
        return None
    summary = {"n": count}
    for field, options in NEEDS_OPTIONS.items():
        # The SQL identifier comes exclusively from the fixed in-module schema.
        counts = dict(db.execute(
            f"SELECT {field}, COUNT(*) FROM impact_needs WHERE day <= ? GROUP BY {field}", (cutoff,),
        ))
        if len(counts) < 2 or any(count < MIN_COHORT for count in counts.values()):
            summary[field] = None
        else:
            summary[field] = {option: counts.get(option, 0) for option in options}
    return summary


def summarize_pilot(db, cutoff):
    knowledge = db.execute(
        """
        SELECT COUNT(*) AS n, AVG(pre.pilot_detection) AS detectionPre, AVG(post.pilot_detection) AS detectionPost,
               AVG(pre.pilot_reporting) AS reportingPre, AVG(post.pilot_reporting) AS reportingPost
        FROM impact_stages AS pre
        JOIN impact_stages AS post ON post.participant = pre.participant AND post.phase = 'post'
        WHERE pre.phase = 'pre' AND pre.day <= ? AND post.day <= ?
          AND pre.pilot_detection IS NOT NULL AND post.pilot_detection IS NOT NULL
        """,
        (cutoff, cutoff),
    ).fetchone()
    ratings = db.execute(
        """
        SELECT COUNT(pilot_ease) AS ease_n, AVG(pilot_ease) AS ease,
               COUNT(pilot_satisfaction) AS satisfaction_n, AVG(pilot_satisfaction) AS satisfaction
        FROM impact_stages WHERE phase = 'post' AND day <= ?
        """,
        (cutoff,),
    ).fetchone()
    return {
        "knowledge": {"n": knowledge["n"], **{key: round(knowledge[key] * 100, 1) for key in knowledge.keys() if key != "n"}}
        if public_count(knowledge["n"]) else None,
        **{field: {"n": ratings[f"{field}_n"], "average": round(ratings[field], 2)}
           if public_count(ratings[f"{field}_n"]) else None for field in ("ease", "satisfaction")},
    }


def empty_report():
    return {
        "asOf": None,
        "minimumGroup": MIN_COHORT,
        "phases": dict.fromkeys(PHASES),
        "postPair": None,
        "followupPair": None,
        "twoFactor": {"post": None, "followup": None},
        "needs": None,
    }


def build_report(db, cutoff):
    counts = dict(db.execute(
        "SELECT phase, COUNT(*) FROM impact_stages WHERE day <= ? GROUP BY phase", (cutoff,),
    ))
    post_pair = summarize_pair(db, cutoff)
    followup_pair = summarize_pair(db, cutoff, followup=True)
    # Publishing both means would reveal the mean of a small complementary group.
    if post_pair and followup_pair and 0 < post_pair["n"] - followup_pair["n"] < MIN_COHORT:
        post_pair = None
    report = {
        "asOf": date_label(cutoff),
        "minimumGroup": MIN_COHORT,
        "phases": {phase: public_count(counts.get(phase, 0)) for phase in PHASES},
        "postPair": post_pair,
        "followupPair": followup_pair,
        "twoFactor": {phase: summarize_two_factor(db, cutoff, phase) for phase in ("post", "followup")},
        "needs": summarize_needs(db, cutoff),
    }
    pilot = summarize_pilot(db, cutoff)
    if any(value is not None for value in pilot.values()):
        report["pilot"] = pilot
    return report


def report_change_is_large_enough(previous, replacement):
    def cohort_change_ok(old, new):
        if old is None or new == old:
            return True
        return new is not None and abs(new["n"] - old["n"]) >= MIN_COHORT

    for phase in PHASES:
        old, new = previous["phases"][phase], replacement["phases"][phase]
        if old is not None and new != old and (new is None or abs(new - old) < MIN_COHORT):
            return False
    for field in ("postPair", "followupPair", "needs"):
        if not cohort_change_ok(previous[field], replacement[field]):
            return False
    for field in ("knowledge", "ease", "satisfaction"):
        if not cohort_change_ok(previous.get("pilot", {}).get(field), replacement.get("pilot", {}).get(field)):
            return False
    return all(cohort_change_ok(previous["twoFactor"][phase], replacement["twoFactor"][phase])
               for phase in ("post", "followup"))


@impact.get("/metrics")
def public_metrics():
    snapshot = impact_database().execute("SELECT payload FROM impact_public_report WHERE id = 1").fetchone()
    report = json.loads(snapshot["payload"]) if snapshot is not None else empty_report()
    if request.args.get("version") != "2":
        report.pop("pilot", None)
    return jsonify(report)


@impact.cli.command("release-report")
@click.option("--through", required=True, help="Last closed Riyadh calendar date (YYYY-MM-DD).")
def release_report(through):
    """Replace the public snapshot after an authorized privacy review."""
    try:
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", through):
            raise ValueError
        cutoff = (date.fromisoformat(through) - EPOCH).days
    except ValueError:
        raise click.ClickException("Use a valid date in YYYY-MM-DD format.") from None
    if not click.confirm("Release this reviewed aggregate report?", default=False):
        raise click.Abort()
    db = impact_database()
    with db:
        db.execute("BEGIN IMMEDIATE")
        if not 0 <= cutoff < current_day():
            raise click.ClickException("The release cutoff must be a closed Riyadh calendar date.")
        old = db.execute("SELECT cutoff, payload FROM impact_public_report WHERE id = 1").fetchone()
        if old is not None and cutoff <= old["cutoff"]:
            raise click.ClickException("A replacement needs a later cutoff than the published report.")
        new = build_report(db, cutoff)
        if old is not None and not report_change_is_large_enough(json.loads(old["payload"]), new):
            raise click.ClickException("A published cohort changed by fewer than the minimum group size.")
        db.execute(
            "INSERT INTO impact_public_report VALUES(1, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET cutoff = excluded.cutoff, payload = excluded.payload",
            (cutoff, json.dumps(new, separators=(",", ":"))),
        )
    click.echo(f"Released the aggregate snapshot through {through}.")


@impact.cli.command("withdraw-participation")
def withdraw_participation():
    """Delete study records identified by a participant's private code."""
    code = click.prompt("Participation code", hide_input=True)
    code = re.sub(r"[\s-]", "", code).lower()
    if re.fullmatch(r"[a-f0-9]{32}", code) is None:
        raise click.ClickException("Invalid participation code format.")
    if not click.confirm("Remove both linked study records from the active database?", default=False):
        raise click.Abort()

    def identifier(purpose):
        digest = hashlib.sha256(f"la-tankhade-impact:{purpose}:v1:{code}".encode()).hexdigest()
        return pseudonym(digest, purpose)

    participant, respondent = identifier("stages"), identifier("needs")
    db = impact_database()
    db.execute("PRAGMA secure_delete = ON")
    with db:
        db.execute("DELETE FROM impact_stages WHERE participant = ?", (participant,))
        db.execute("DELETE FROM impact_needs WHERE respondent = ?", (respondent,))
    click.echo("Completed removal from active study records. Published aggregates remain unchanged.")
