"""Seal an unused URL-label corpus against prior study domains and campaigns."""

import argparse
from collections import Counter
import csv
import hashlib
import json
import os
from pathlib import Path
import sys

import study_link_calibration as calibrated
from confirm_link_transfer import CONFIRMATION_SHA

SOURCE = {
    "url-phish-v2": {
        "sha256": "d68b3cd0648dcf9c775347416ad1a8995e8a025921fbe3871ca6158d4db3c3a1",
        "date": "2026-03-09", "doi": "10.17632/65z9twcx3r.2",
        "address": "url", "label": "label", "classes": {"0": False, "1": True},
        "publisherPositiveObservationRange": ["2024-11", "2025-09"],
    },
    "zenodo-23477065-v2": {
        "sha256": "83bca273fd7f3a778d3c83f0cba2085998231c258081c37253f9f2f56adf06ac",
        "date": "2026-10-19", "doi": "10.5281/zenodo.23477065", "delimiter": ";",
        "address": "url", "label": "label", "classes": {"legitimate": False, "phishing": True},
    },
}
LEGITPHISH_SHA = "8685e7901c3b4e73eb43c106cb166cc932dd14f76960a032c713c2c32f09dbcd"
MAX_ROWS_PER_CLASS = 6000
SEED = b"la-tankhade-fresh-transfer-dec15-v1\0"


def require_digest(filename, expected):
    if calibrated.study.digest_file(filename) != expected:
        raise ValueError("Expected a pinned publisher or cohort file")


def csv_cases(filename, source, prepare, grouping, stats):
    with filename.open(encoding="utf-8-sig", newline="") as stream:
        rows = csv.DictReader(stream, delimiter=source.get("delimiter", ","))
        if not {source["label"], source["address"]} <= set(rows.fieldnames or ()):
            raise ValueError("Missing publisher columns")
        for row in rows:
            label = row.get(source["label"])
            raw = row.get(source["address"]) or ""
            stats["publishedRows"] += 1
            if label not in source["classes"]:
                stats["unlabeledSourceRows"] += 1
                continue
            positive = source["classes"][label]
            stats["sourcePositive" if positive else "sourceNegative"] += 1
            parsed = prepare.fields(raw)
            if parsed is None:
                stats["sourceUnparseablePositive" if positive else "sourceUnparseableNegative"] += 1
                continue
            stats["parsedPositive" if positive else "parsedNegative"] += 1
            yield calibrated.study.make_case(parsed, positive, "", grouping)


def known_index(args, prepare, grouping):
    args.stage = "fresh-dec15"
    known = calibrated.known_index(args, prepare, grouping)
    phase_sources = (
        (args.development, calibrated.DEVELOPMENT_SHA), (args.transfer, calibrated.TRANSFER_SHA),
        (args.confirmation, CONFIRMATION_SHA),
    )
    for archive, expected in phase_sources:
        require_digest(archive, expected)
        cases = calibrated.phresh_archive_rows(archive, prepare, grouping)
        calibrated.study.merge_known(known, calibrated.study.index(cases))
    require_digest(args.compphish, calibrated.COMPPHISH_SHA)
    rows = calibrated.private_transfer_rows(args.compphish, prepare, grouping, "compphish")
    calibrated.study.merge_known(known, calibrated.study.index(rows))
    require_digest(args.legitphish, LEGITPHISH_SHA)
    baseline = {"address": "URL", "label": "ClassLabel", "classes": {"0": True, "1": False}}
    rows = csv_cases(args.legitphish, baseline, prepare, grouping, Counter())
    calibrated.study.merge_known(known, calibrated.study.index(rows))
    if args.name == "zenodo-23477065-v2":
        if args.url_phish is None:
            raise ValueError("The earlier assigned new source is required for inter-cohort exclusions")
        require_digest(args.url_phish, SOURCE["url-phish-v2"]["sha256"])
        rows = csv_cases(args.url_phish, SOURCE["url-phish-v2"], prepare, grouping, Counter())
        calibrated.study.merge_known(known, calibrated.study.index(rows))
    return known


def write_private(filename, data):
    payload = (json.dumps(data, ensure_ascii=True, separators=(",", ":")) + "\n").encode()
    with os.fdopen(os.open(filename, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as output:
        output.write(payload)
    return hashlib.sha256(payload).hexdigest()


def main(args):
    source = SOURCE[args.name]
    args.repo = args.repo.resolve()
    if args.output.resolve().is_relative_to(args.repo):
        raise ValueError("Store samples outside the repository")
    require_digest(args.source, source["sha256"])
    prepare, _prior = calibrated.study.import_repo(args.repo)
    grouping = prepare.make_grouping()
    known = known_index(args, prepare, grouping)
    stats = Counter()
    parsed = list(csv_cases(args.source, source, prepare, grouping, stats))
    uniq = calibrated.study.dedup(parsed, stats)
    novel = calibrated.purge_connected(uniq, known, stats)
    novel = calibrated.dedup_product_keys(args.repo, novel, stats)
    salt = SEED + args.name.encode() + b"\0"
    groups = {case.key: group for case, group in zip(novel, calibrated.study.clusters(novel))}
    priorities = sorted(novel, key=lambda case: hashlib.sha256(salt + case.key).digest())
    selected = []
    classes = Counter()
    for case in priorities:
        if classes[case.phishing] < MAX_ROWS_PER_CLASS:
            classes[case.phishing] += 1
            selected.append(case)
    if not classes[True] or not classes[False]:
        raise ValueError("The held-out source lost a class to decontamination")
    records = [{
        "url": case.url, "label": "fraud" if case.phishing else "legitimate",
        "campaign": hashlib.sha256(salt + groups[case.key]).hexdigest(),
    } for case in selected]
    digest = write_private(args.output, {"name": args.name, "cases": records})
    print(json.dumps({
        "source": args.name, "sourceSha256": source["sha256"], "doi": source["doi"],
        "published": source["date"], "license": "CC BY 4.0", "hasPerObservationDates": False,
        "publisherPositiveObservationRange": source.get("publisherPositiveObservationRange"),
        "cohortSha256": digest, "sourceAndExclusionCounts": dict(stats),
        "novel": calibrated.cohort_counts(novel), "selected": calibrated.cohort_counts(selected),
        "scoringClusters": len({record["campaign"] for record in records}),
        "sampling": f"At most {MAX_ROWS_PER_CLASS:,} per class, deterministic SHA-256 URL key rank",
        "separation": "Exclude prior exact keys, registrable domains and connected non-generic path templates",
        "scoringFields": ["url", "label"],
    }, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--name", required=True, choices=SOURCE)
    for key in ("repo", "source", "phishvn", "uci", "development", "transfer", "confirmation", "compphish", "legitphish", "output"):
        parser.add_argument(f"--{key}", type=Path, required=True)
    parser.add_argument("--known-phresh", type=Path, required=True, action="append")
    parser.add_argument("--url-phish", type=Path)
    try:
        main(parser.parse_args())
    except Exception as error:
        sys.exit(f"Fresh private transfer preparation failed ({type(error).__name__}).")
