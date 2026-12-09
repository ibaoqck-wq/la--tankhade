"""Collect pinned development, transfer, and confirmation extracts from PhreshPhish."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import sys

PARTITIONS = {
    "development": ((2, 6, 10), "f9d8649308cd06d5c868dc27892d521df26d40ff7ac0f1d1379103343af12b42"),
    "transfer": ((3, 7, 11, 15, 19), "aa2570958e98e3af67cac09245ad469a5d92907b0eac4f5290dc1588b2acdd87"),
    "confirmation": ((14, 18), "0cdf7e4819ad93d3b15f30225fbe5cfcbd3ef3839a77c613274309de1b82f5c3"),
}


def label_date_summary(shards, from_date):
    summary = {}
    for label in ("phish", "benign"):
        dates = [observed for _, rows in shards for _, source_label, observed in rows
                 if source_label == label and observed >= from_date]
        summary[label] = {"rows": len(dates), "first": min(dates, default=None), "last": max(dates, default=None)}
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--partition", choices=PARTITIONS, required=True)
    parser.add_argument("--report-since", type=date.fromisoformat,
                        help="Count source observations on or after this date without changing the extract")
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
    report_since = args.report_since.isoformat() if args.report_since else collector.EARLIEST_DATE
    print(json.dumps({"sha256": digest, "shards": {name: len(rows) for name, rows in shards},
                      "reportedOnOrAfter": report_since, "sourceLabels": label_date_summary(shards, report_since)}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Could not extract the pinned PhreshPhish Phase 3 sample from the official repository")
