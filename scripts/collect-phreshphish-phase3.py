"""Collect the two pinned Phase 3 PhreshPhish URL-only research extracts."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import sys

PARTITIONS = {
    "development": ((2, 6, 10), "f9d8649308cd06d5c868dc27892d521df26d40ff7ac0f1d1379103343af12b42"),
    "transfer": ((3, 7, 11, 15, 19), "aa2570958e98e3af67cac09245ad469a5d92907b0eac4f5290dc1588b2acdd87"),
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--partition", choices=PARTITIONS, required=True)
    parser.add_argument("output", type=Path, help="Private destination outside the repository")
    args = parser.parse_args()
    script = Path(__file__).resolve()
    if args.output.resolve().is_relative_to(script.parents[1]):
        raise ValueError("Store the private sample outside the repository")

    spec = spec_from_file_location("phreshphish_collector", script.with_name("collect-phreshphish-sample.py"))
    collector = module_from_spec(spec)
    spec.loader.exec_module(collector)
    shard_numbers, expected_sha256 = PARTITIONS[args.partition]
    with ThreadPoolExecutor(max_workers=len(shard_numbers)) as workers:
        shards = list(workers.map(collector.sample_shard, shard_numbers))
    content = b"".join((json.dumps(row, ensure_ascii=True) + "\n").encode()
                       for _, rows in shards for row in rows)
    digest = hashlib.sha256(content).hexdigest()
    if digest != expected_sha256:
        raise ValueError("Extracted sample differs from the pinned release")
    with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as output:
        output.write(content)
    print(json.dumps({"sha256": digest, "shards": {name: len(rows) for name, rows in shards}}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Could not extract the pinned PhreshPhish Phase 3 sample from the official repository")
