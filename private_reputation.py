"""Verify and consult licensed private threat snapshots without publishing their hashes."""

from dataclasses import dataclass
from datetime import datetime, timezone
from hmac import compare_digest
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import threading
import time

from flask import Blueprint, current_app, jsonify, request
from werkzeug.exceptions import BadRequest, UnsupportedMediaType

from google_safe_browsing import secure_origin, utc_text

SOURCES = frozenset({"phishtank", "openphish", "urlhaus-active"})
HASH = re.compile(r"[a-f0-9]{64}\Z")
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9.+-]{0,79}\Z")
MAX_SNAPSHOT = 7_204_096
MAX_AGE_SECONDS = 86400


def bounded_read(path, limit):
    options = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(path, options), "rb") as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
            raise ValueError("unexpected configured file type or size")
        contents = handle.read(limit + 1)
    if len(contents) > limit:
        raise ValueError("configured file exceeds limit")
    return contents


def operator_path(raw):
    if not isinstance(raw, str) or not Path(raw).is_absolute():
        raise ValueError("expected absolute private path")
    result = Path(raw).resolve()
    # Configuration and approved feeds are deployed outside the application's repository and web assets.
    if result.is_relative_to(Path(__file__).resolve().parent):
        raise ValueError("private files must be outside the project")
    return result


def der_signature(signature):
    if len(signature) != 64:
        raise ValueError("expected ECDSA P-256 P1363 signature")
    integers = []
    for start in (0, 32):
        value = signature[start:start + 32].lstrip(b"\0") or b"\0"
        if value[0] & 128:
            value = b"\0" + value
        integers.append(b"\x02" + bytes([len(value)]) + value)
    body = b"".join(integers)
    return b"\x30" + bytes([len(body)]) + body


def verify_signature(openssl, key, contents, signature):
    with tempfile.TemporaryDirectory(prefix="private-feed-") as location:
        folder = Path(location)
        key_file = folder / "public.pem"
        data_file = folder / "snapshot.json"
        signature_file = folder / "snapshot.der"
        key_file.write_bytes(key)
        data_file.write_bytes(contents)
        signature_file.write_bytes(der_signature(signature))
        key_info = subprocess.run([openssl, "pkey", "-pubin", "-in", str(key_file), "-text", "-noout"],
                                  capture_output=True, check=True, timeout=2)
        if b"ASN1 OID: prime256v1" not in key_info.stdout:
            raise ValueError("expected an approved P-256 verification key")
        subprocess.run([openssl, "dgst", "-sha256", "-verify", str(key_file), "-signature",
                        str(signature_file), str(data_file)], capture_output=True, check=True, timeout=3)


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError("incorrect UTC timestamp")
    instant = datetime.fromisoformat(value)
    if instant.tzinfo is None or utc_text(instant) != value:
        raise ValueError("incorrect UTC timestamp")
    return instant


@dataclass(frozen=True)
class Snapshot:
    generated: datetime
    expires: datetime
    sequence: int
    hashes: frozenset
    signature: bytes


def load_snapshot(openssl, source, definition, retained, now):
    location = operator_path(definition["directory"])
    if not location.is_dir():
        raise ValueError("no deployed snapshot directory")
    contents = bounded_read(location / "snapshot.json", MAX_SNAPSHOT)
    signature = bounded_read(location / "snapshot.sig", 64)
    key = bounded_read(operator_path(definition["publicKey"]), 8192)
    verify_signature(openssl, key, contents, signature)
    data = json.loads(contents)
    if (type(data) is not dict or set(data) != {"schemaVersion", "source", "revision", "scope", "license",
            "generatedAt", "expiresAt", "sequence", "hashes"}
            or data["schemaVersion"] != 1 or data["scope"] != "production" or data["source"] != source
            or data["license"] != definition["license"] or not isinstance(data["revision"], str)
            or not IDENTIFIER.fullmatch(data["revision"])):
        raise ValueError("mismatched release metadata")
    generated = timestamp(data["generatedAt"])
    expires = timestamp(data["expiresAt"])
    if generated > now or not 0 < (expires - generated).total_seconds() <= MAX_AGE_SECONDS:
        raise ValueError("invalid validity window")
    sequence = data["sequence"]
    if (type(sequence) is not int or not definition["minimumSequence"] <= sequence <= 2**53 - 1
            or (retained and (sequence < retained.sequence or
                             (sequence == retained.sequence and signature != retained.signature)))):
        raise ValueError("rollback or reused sequence")
    hashes = data["hashes"]
    if (type(hashes) is not list or not 1 <= len(hashes) <= 100_000
            or any(not isinstance(digest, str) or not HASH.fullmatch(digest) for digest in hashes)
            or any(left >= right for left, right in zip(hashes, hashes[1:]))):
        raise ValueError("invalid set of hashes")
    return Snapshot(generated, expires, sequence, frozenset(hashes), signature)


class PrivateLists:
    def __init__(self, definitions, openssl):
        self.definitions = definitions
        self.openssl = openssl
        self.lock = threading.Lock()
        self.refresh_at = 0
        self.loaded = {}
        self.checkpoint = {}

    def lookup(self, digest):
        now = datetime.now(timezone.utc)
        with self.lock:
            if time.monotonic() >= self.refresh_at:
                for source, definition in self.definitions.items():
                    previous = self.checkpoint.get(source)
                    try:
                        loaded = load_snapshot(self.openssl, source, definition, previous, now)
                    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
                        self.loaded.pop(source, None)
                    else:
                        self.loaded[source] = loaded
                        self.checkpoint[source] = loaded
                self.refresh_at = time.monotonic() + 60
            rows = []
            for source in self.definitions:
                snapshot = self.loaded.get(source)
                if snapshot is None:
                    rows.append({"source": source, "status": "unavailable"})
                elif now >= snapshot.expires or now < snapshot.generated:
                    rows.append({"source": source, "status": "stale"})
                else:
                    rows.append({"source": source, "status": "match" if digest in snapshot.hashes else "miss",
                                 "observedAt": utc_text(snapshot.generated), "expiresAt": utc_text(snapshot.expires)})
            return rows


def read_definition(filename):
    document = json.loads(bounded_read(operator_path(filename), 16384))
    if type(document) is not dict or not document or not set(document) <= SOURCES:
        raise ValueError("approved source configurations required")
    for definition in document.values():
        if (type(definition) is not dict or set(definition) != {"directory", "publicKey", "license", "minimumSequence"}
                or not isinstance(definition["license"], str) or not IDENTIFIER.fullmatch(definition["license"])
                or type(definition["minimumSequence"]) is not int or definition["minimumSequence"] < 1):
            raise ValueError("invalid provider configuration")
        operator_path(definition["directory"])
        operator_path(definition["publicKey"])
    return document


def private_reputation_available():
    state = current_app.extensions.get("private_reputation")
    supplied = request.headers.get("X-Private-Reputation-Access", "")
    return bool(state and request.is_secure and request.host_url.rstrip("/") == state["origin"]
                and len(supplied) <= 256 and compare_digest(supplied.encode(), state["token"].encode()))


def register_private_reputation(app, limiter_factory):
    app.config.setdefault("PRIVATE_REPUTATION_CONFIG", os.environ.get("PRIVATE_REPUTATION_CONFIG"))
    app.config.setdefault("PRIVATE_REPUTATION_ACCESS_TOKEN", os.environ.get("PRIVATE_REPUTATION_ACCESS_TOKEN"))
    app.config.setdefault("PRIVATE_REPUTATION_ORIGIN", os.environ.get("PRIVATE_REPUTATION_ORIGIN"))
    origin = secure_origin(app.config["PRIVATE_REPUTATION_ORIGIN"])
    token = app.config["PRIVATE_REPUTATION_ACCESS_TOKEN"]
    openssl = shutil.which("openssl")
    if not origin or not isinstance(token, str) or not (32 <= len(token) <= 128 and token.isascii()) or not openssl:
        return
    try:
        definitions = read_definition(app.config["PRIVATE_REPUTATION_CONFIG"])
    except (OSError, TypeError, ValueError):
        return
    app.extensions["private_reputation"] = {"origin": origin, "token": token}
    snapshots = PrivateLists(definitions, openssl)
    limiter = limiter_factory(12, 120)
    blueprint = Blueprint("private_reputation", __name__)

    def response(status, payload=None, retry=None):
        output = jsonify(payload) if payload is not None else current_app.response_class()
        output.status_code = status
        output.headers["Cache-Control"] = "private, no-store"
        if retry:
            output.headers["Retry-After"] = str(retry)
        return output

    @blueprint.get("/api/reputation/private/availability")
    def availability():
        return response(204 if private_reputation_available() else 404)

    @blueprint.post("/api/reputation/private")
    def lookup():
        if not private_reputation_available():
            return response(404)
        if request.headers.get("Origin") != origin or request.headers.get("X-Reputation-Consent") != "1":
            return response(403)
        if request.mimetype != "application/json" or request.content_length is None or request.content_length > 256:
            return response(400)
        try:
            data = request.get_json()
        except (BadRequest, UnsupportedMediaType):
            return response(400)
        if type(data) is not dict or set(data) != {"hash"} or not isinstance(data["hash"], str) or not HASH.fullmatch(data["hash"]):
            return response(400)
        if retry := limiter.retry_after(request.remote_addr or "-"):
            return response(429, retry=retry)
        return response(200, {"observations": snapshots.lookup(data["hash"])})

    app.register_blueprint(blueprint)
