import hashlib
import math
import os
import sqlite3
import stat
import threading
import time
from pathlib import Path

from flask import Blueprint, Flask, abort, current_app, g, jsonify, redirect, request, send_from_directory
from flask.json.provider import DefaultJSONProvider

from impact import register_impact
from voice_transcription import register_voice, voice_available_for_request
from whatsapp_bot import create_whatsapp_blueprint, reject_nonfinite, unique_object

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_ASSETS = frozenset({
    "app.js",
    "authority-identity.js",
    "authority-registry.js",
    "assets/vendor/tldts-7.6.5.umd.min.js",
    "assets/vendor/tldts-LICENSE.txt",
    "assets/vendor/tldts-NOTICE.txt",
    "assets/vendor/public-suffix-list-LICENSE.txt",
    "domain-boundaries.js",
    "link-scanner.js",
    "link-intelligence.js",
    "threat-snapshot-loader.js",
    "platform.css",
    "experience.css",
    "experience.js",
    "fraud-analyzer.js",
    "analysis-worker.js",
    "message-ocr.js",
    "assets/ocr/v7/tesseract.min.js",
    "assets/ocr/v7/worker.min.js",
    "assets/ocr/v7/tesseract-core-lstm.wasm.js",
    "assets/ocr/v7/ara.traineddata.gz",
    "assets/ocr/v7/eng.traineddata.gz",
    "accessibility.css",
    "accessibility.js",
    "voice-commands.js",
    "voice-backup.js",
    "voice-pcm-processor.js",
    "pwa.js",
    "sw.js",
    "manifest.webmanifest",
    "assets/pwa/icon-192.png",
    "assets/pwa/icon-512.png",
    "assets/pwa/icon-maskable-512.png",
    "training.css",
    "training.js",
    "assets/training/call.mp3",
    "assets/training/call-applied.mp3",
    "assets/training/call-expert.mp3",
    "assets/training/call-expert-followup.mp3",
    "community.css",
    "community.js",
    "assets/community/qr-stop.png",
    "assets/community/qr-code.png",
    "assets/community/qr-family.png",
    "assets/community/share.png",
    "impact.css",
    "impact.js",
    "styles.css",
    "assets/vendor/chart.umd-4.6.2.min.js",
    "assets/vendor/chartjs-LICENSE.md",
    "assets/vendor/kurkle-color-LICENSE.txt",
    "assets/fonts/cairo-LICENSE.txt",
    "assets/fonts/tajawal-LICENSE.txt",
    "assets/fonts/fonts.css",
    "assets/fonts/cairo-arabic-wght-normal.woff2",
    "assets/fonts/cairo-latin-ext-wght-normal.woff2",
    "assets/fonts/cairo-latin-wght-normal.woff2",
    "assets/fonts/tajawal-arabic-400-normal.woff2",
    "assets/fonts/tajawal-latin-400-normal.woff2",
    "assets/fonts/tajawal-arabic-500-normal.woff2",
    "assets/fonts/tajawal-latin-500-normal.woff2",
    "assets/fonts/tajawal-arabic-700-normal.woff2",
    "assets/fonts/tajawal-latin-700-normal.woff2",
})
CONTENT_SECURITY_POLICY = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'sha256-GE51+3z4sUPGxVXhBuKaV+L7NA249DnZGYxIalH9eEQ='; font-src 'self'; "
    "img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; "
    "object-src 'none'; manifest-src 'self'; worker-src 'self'; media-src 'self'; frame-ancestors 'none'"
)
OPTIONAL_SNAPSHOT_ASSETS = {
    "assets/threat-snapshot/snapshot.json": ("application/json", 2 * 1024 * 1024),
    "assets/threat-snapshot/snapshot.sig": ("application/octet-stream", 64),
}
ASSESSMENT_FIELDS = frozenset({
    "pre_score", "post_score", "retention_score", "challenge_score", "senior_mode",
})
site = Blueprint("site", __name__)


class APIJSONProvider(DefaultJSONProvider):
    def loads(self, data, **kwargs):
        kwargs.setdefault("object_pairs_hook", unique_object)
        kwargs.setdefault("parse_constant", reject_nonfinite)
        return super().loads(data, **kwargs)


class AssessmentRateLimiter:
    window_seconds = 60

    def __init__(self, per_address_limit, overall_limit):
        self.per_address_limit = per_address_limit
        self.overall_limit = overall_limit
        self.key = os.urandom(32)
        self.lock = threading.Lock()
        self.window_end = 0
        self.total = 0
        self.counts = {}

    def retry_after(self, address):
        client = hashlib.blake2s(address.encode(), key=self.key, digest_size=16).digest()
        with self.lock:
            now = time.monotonic()
            if now >= self.window_end:
                self.window_end = now + self.window_seconds
                self.total = 0
                self.counts.clear()
            count = self.counts.get(client, 0)
            if count >= self.per_address_limit or self.total >= self.overall_limit:
                return math.ceil(self.window_end - now)
            self.counts[client] = count + 1
            self.total += 1
            return 0


def create_app(config=None):
    app = Flask(__name__, static_folder=None)
    app.json = APIJSONProvider(app)
    legacy_database = BASE_DIR / "assessment.db"
    default_database = Path(app.instance_path) / "assessment.db"
    if legacy_database.is_file():
        default_database = legacy_database
    app.config.from_mapping(
        MAX_CONTENT_LENGTH=1024,
        ASSESSMENT_DATABASE=os.environ.get("ASSESSMENT_DB_PATH") or default_database,
        ASSESSMENT_ORIGIN=os.environ.get("ASSESSMENT_ORIGIN"),
        ASSESSMENT_REQUESTS_PER_ADDRESS=15,
        ASSESSMENT_REQUESTS_TOTAL=120,
    )
    if config:
        app.config.update(config)
    app.extensions["assessment_database"] = {"lock": threading.Lock(), "initialized": False}
    app.extensions["assessment_rate_limiter"] = AssessmentRateLimiter(
        app.config["ASSESSMENT_REQUESTS_PER_ADDRESS"], app.config["ASSESSMENT_REQUESTS_TOTAL"],
    )
    app.teardown_appcontext(close_db)
    app.register_blueprint(site)
    register_impact(app)
    register_voice(app, AssessmentRateLimiter)
    if whatsapp := create_whatsapp_blueprint():
        app.register_blueprint(whatsapp)
    return app


def close_db(error):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def verify_assessment_file(path, *, create):
    if create:
        try:
            descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            pass
        else:
            os.close(descriptor)
    if not stat.S_ISREG(path.lstat().st_mode):
        raise OSError("Assessment database must be a regular file")

    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    descriptor = os.open(path, flags)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or not os.path.samestat(info, path.lstat()):
            raise OSError("Assessment database was replaced")
        if hasattr(os, "fchmod") and info.st_mode & 0o077:
            os.fchmod(descriptor, stat.S_IMODE(info.st_mode) & 0o700)
    finally:
        os.close(descriptor)


def get_db():
    if "db" not in g:
        state = current_app.extensions["assessment_database"]
        with state["lock"]:
            try:
                opening_first_time = not state["initialized"]
                if opening_first_time:
                    configured = Path(current_app.config["ASSESSMENT_DATABASE"])
                    configured.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                    database_path = configured.parent.resolve(strict=True) / configured.name
                else:
                    database_path = state["path"]

                verify_assessment_file(database_path, create=opening_first_time)
                g.db = sqlite3.connect(database_path.as_uri() + "?mode=rw", uri=True)
                g.db.row_factory = sqlite3.Row
                if opening_first_time:
                    init_db(g.db)
                    state["path"] = database_path
                    state["initialized"] = True
            except (OSError, RuntimeError, sqlite3.Error):
                current_app.logger.warning("Assessment database unavailable")
                abort(503)
    return g.db


def init_db(db):
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS assessment_recorded_totals (
                id INTEGER PRIMARY KEY CHECK(id = 1),
                submissions INTEGER NOT NULL,
                pre_total INTEGER NOT NULL,
                post_total INTEGER NOT NULL,
                retention_total INTEGER NOT NULL,
                challenge_total INTEGER NOT NULL,
                senior_total INTEGER NOT NULL
            )
            """
        )
        if db.execute("SELECT 1 FROM assessment_recorded_totals LIMIT 1").fetchone() is not None:
            return

        # Keep earlier records and aggregates in their original tables.
        db.execute("INSERT INTO assessment_recorded_totals VALUES (1, 0, 0, 0, 0, 0, 0)")


@site.after_app_request
def set_security_headers(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Content-Security-Policy"] = CONTENT_SECURITY_POLICY
    if (request.endpoint == "site.public_asset" and request.view_args.get("asset") == "assets/ocr/v7/worker.min.js"):
        response.headers["Content-Security-Policy"] = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'"
    response.headers["Permissions-Policy"] = "camera=(), geolocation=(), microphone=(self), payment=(), usb=()"
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    if request.is_secure:
        response.headers["Strict-Transport-Security"] = "max-age=31536000"
    if request.path.startswith(("/api/", "/webhooks/")):
        response.headers["Cache-Control"] = "private, no-store"
    return response


def verify_public_file(asset):
    path = BASE_DIR / asset
    try:
        if path.resolve(strict=True) != path or not path.is_file():
            abort(404)
    except (OSError, RuntimeError):
        abort(404)
    return path


@site.get("/")
@site.get("/index.html")
def index():
    page = verify_public_file("index.html").read_text(encoding="utf-8")
    api_markers = ['  <meta name="assessment-api" content="enabled" />']
    if "impact_study" in current_app.extensions:
        api_markers.append('  <meta name="impact-api" content="enabled" />')
    if voice_available_for_request():
        api_markers.append('  <meta name="voice-api" content="enabled" />')
    page = page.replace("</head>", "\n".join(api_markers) + "\n</head>", 1)
    response = current_app.response_class(page, mimetype="text/html")
    response.headers["Cache-Control"] = "no-cache"
    return response


@site.route("/share-target", methods=["GET", "POST"])
def share_target():
    response = redirect("./#accessibility-tools", code=303)
    response.headers["Cache-Control"] = "private, no-store"
    return response


@site.get("/<path:asset>")
def public_asset(asset):
    if asset in OPTIONAL_SNAPSHOT_ASSETS:
        mimetype, limit = OPTIONAL_SNAPSHOT_ASSETS[asset]
        path = verify_public_file(asset)
        size = path.stat().st_size
        if not 0 < size <= limit or (mimetype == "application/octet-stream" and size != limit):
            abort(404)
        return send_from_directory(BASE_DIR, asset, mimetype=mimetype, max_age=0)
    if asset not in PUBLIC_ASSETS:
        abort(404)
    verify_public_file(asset)
    if asset == "sw.js":
        return send_from_directory(BASE_DIR, asset, max_age=0)
    if asset == "manifest.webmanifest":
        return send_from_directory(BASE_DIR, asset, mimetype="application/manifest+json")
    return send_from_directory(BASE_DIR, asset)


def assessment_metrics(db, table):
    row = db.execute(
        f"""
        SELECT
            submissions AS total_participants,
            COALESCE(ROUND(1.0 * pre_total / submissions, 1), 0) AS avg_pre,
            COALESCE(ROUND(1.0 * post_total / submissions, 1), 0) AS avg_post,
            COALESCE(ROUND(1.0 * retention_total / submissions, 1), 0) AS avg_retention,
            COALESCE(ROUND(1.0 * challenge_total / submissions, 1), 0) AS avg_challenge,
            senior_total AS senior_sessions
        FROM {table} WHERE id = 1
        """
    ).fetchone()
    if row is None:
        return None

    avg_pre = float(row["avg_pre"])
    avg_post = float(row["avg_post"])
    relative_gain = round(((avg_post - avg_pre) / avg_pre) * 100, 1) if avg_pre > 0 else 0.0
    return {
        "total_participants": row["total_participants"],
        "avg_pre": avg_pre,
        "avg_post": avg_post,
        "avg_retention": float(row["avg_retention"]),
        "avg_challenge": float(row["avg_challenge"]),
        "relative_gain": relative_gain,
        "senior_sessions": row["senior_sessions"],
    }


@site.get("/api/metrics")
def get_metrics():
    db = get_db()
    metrics = assessment_metrics(db, "assessment_recorded_totals")
    previous = {row[0] for row in db.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('assessment_totals', 'assessments')"
    )}
    legacy = None
    if "assessment_totals" in previous:
        legacy = assessment_metrics(db, "assessment_totals")
    elif "assessments" in previous:
        columns = {row["name"] for row in db.execute("PRAGMA table_info(assessments)")}
        fields = {"avg_pre": "pre_score", "avg_post": "post_score",
                  "avg_retention": "retention_score", "avg_challenge": "challenge_score"}
        measured = ", ".join(f"ROUND(AVG({field}), 1) AS {name}" for name, field in fields.items() if field in columns)
        query = f"SELECT COUNT(*) AS total_participants{', ' + measured if measured else ''} FROM assessments"
        legacy = dict(db.execute(query).fetchone())
    if legacy and legacy["total_participants"]:
        metrics["legacy_metrics"] = legacy
    return jsonify(metrics)


@site.app_errorhandler(413)
def assessment_too_large(error):
    return jsonify(error="حجم طلب التقييم أكبر من الحد المسموح."), 413


@site.post("/api/assessments")
def save_assessment():
    allowed_origin = current_app.config["ASSESSMENT_ORIGIN"] or request.host_url.rstrip("/")
    origin = request.headers.get("Origin")
    fetch_site = request.headers.get("Sec-Fetch-Site")
    expected_origin = origin is None or origin == allowed_origin
    if not expected_origin or fetch_site not in (None, "same-origin", "none"):
        return jsonify(error="يرجى إرسال التقييم من صفحة الموقع نفسها."), 403

    limiter = current_app.extensions["assessment_rate_limiter"]
    retry_after = limiter.retry_after(request.remote_addr or "")
    if retry_after:
        return jsonify(error="بلغت الحد المسموح من المحاولات. حاول بعد قليل."), 429, {
            "Retry-After": str(retry_after),
        }

    if not request.is_json:
        return jsonify(error="يجب إرسال التقييم بتنسيق JSON."), 415
    try:
        data = request.get_json(silent=True)
    except RecursionError:
        data = None
    if not (
        isinstance(data, dict)
        and {"pre_score", "post_score"} <= data.keys() <= ASSESSMENT_FIELDS
    ):
        return jsonify(error="أرسل درجات التقييم بالحقول المحددة فقط."), 400

    scores = (
        data["pre_score"],
        data["post_score"],
        data.get("retention_score", data["post_score"]),
        data.get("challenge_score", 0),
    )
    if any(type(score) is not int or not 0 <= score <= 100 for score in scores):
        return jsonify(error="يجب أن تكون الدرجات أعداداً صحيحة بين 0 و100."), 400
    senior_mode = data.get("senior_mode", 0)
    if type(senior_mode) not in (int, bool) or senior_mode not in (0, 1):
        return jsonify(error="قيمة وضع كبار السن غير صالحة."), 400

    db = get_db()
    with db:
        db.execute(
            """
            UPDATE assessment_recorded_totals SET submissions = submissions + 1, pre_total = pre_total + ?,
                post_total = post_total + ?, retention_total = retention_total + ?,
                challenge_total = challenge_total + ?, senior_total = senior_total + ?
            WHERE id = 1
            """,
            (*scores, int(senior_mode)),
        )
    return jsonify(status="saved", anonymous=True), 201


app = create_app()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)
