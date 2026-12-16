"""Promote an authorized, pinned provider export into the private snapshot directory."""

import argparse
from datetime import datetime, timezone
import fcntl
import json
from pathlib import Path
import os
import secrets
import shutil
import subprocess
import sys

PROJECT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT))

from private_reputation import SOURCES, bounded_read, load_snapshot, operator_path


def refresh(filename):
    job = json.loads(bounded_read(operator_path(filename), 16384))
    fields = {"source", "license", "revision", "sequence", "input", "sha256", "generatedAt", "expiresAt",
              "privateKey", "publicKey", "outputRoot", "authorizedUse"}
    if type(job) is not dict or set(job) != fields or job["authorizedUse"] is not True or job["source"] not in SOURCES:
        raise ValueError("invalid approved update job")
    sequence = job["sequence"]
    if type(sequence) is not int or not 1 <= sequence <= 2**53 - 1:
        raise ValueError("invalid sequence")
    node, openssl = shutil.which("node"), shutil.which("openssl")
    if not node or not openssl:
        raise ValueError("node and openssl required")
    root = operator_path(job["outputRoot"])
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    current = root / "current"
    destination = root / f"release-{sequence}"
    with (root / ".refresh.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        now = datetime.now(timezone.utc)
        definition = {"publicKey": str(operator_path(job["publicKey"])), "license": job["license"], "minimumSequence": 1}
        retained = None
        if current.exists():
            retained = load_snapshot(openssl, job["source"], {**definition, "directory": str(current)}, None, now)
            if sequence <= retained.sequence:
                return {"source": job["source"], "status": "already-current", "sequence": retained.sequence}
        if not destination.exists():
            subprocess.run([node, str(PROJECT / "scripts/import-threat-feed.cjs"), "--source", job["source"],
                            "--revision", job["revision"], "--license", job["license"], "--sequence", str(sequence),
                            "--input", str(operator_path(job["input"])), "--sha256", job["sha256"],
                            "--generated-at", job["generatedAt"], "--expires-at", job["expiresAt"],
                            "--output", str(destination), "--private-key", str(operator_path(job["privateKey"])),
                            "--authorized-use"], check=True, timeout=30, capture_output=True)
        selected = load_snapshot(openssl, job["source"],
                                 {**definition, "directory": str(destination), "minimumSequence": sequence}, retained, now)
        if selected.sequence != sequence or selected.expires <= now:
            raise ValueError("incorrect sequence or expired release")
        temporary_link = root / (".current-" + secrets.token_hex(8))
        try:
            temporary_link.symlink_to(destination.name, target_is_directory=True)
            os.replace(temporary_link, current)
        finally:
            temporary_link.unlink(missing_ok=True)
        return {"source": job["source"], "status": "ready", "sequence": selected.sequence,
                "indicators": len(selected.hashes)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", required=True)
    args = parser.parse_args()
    try:
        result = refresh(args.job)
    except (OSError, TypeError, ValueError, KeyError, subprocess.SubprocessError):
        print("Private feed refresh did not complete. The current release was preserved.", file=sys.stderr)
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
