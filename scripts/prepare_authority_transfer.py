"""Seal an offline LegitPhish transfer cohort against all prior real-data cohorts."""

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


SOURCE_SHA = "8685e7901c3b4e73eb43c106cb166cc932dd14f76960a032c713c2c32f09dbcd"
SAMPLE_PER_CLASS = 8000
SEED = b"la-tankhade-authority-transfer-v1\0"


def ensure_source(path, expected):
    if calibrated.study.digest_file(path) != expected:
        raise ValueError("Unexpected data source revision")


def sample_rows(cases):
    ordering = sorted(cases, key=lambda case: hashlib.sha256(SEED + case.key).digest())
    classes = Counter()
    selected = []
    for case in ordering:
        if classes[case.phishing] < SAMPLE_PER_CLASS:
            selected.append(case)
            classes[case.phishing] += 1
    if not all(classes.values()) or len(classes) != 2:
        raise ValueError("Both declared classes must occur")
    return selected


def main(args):
    args.repo = args.repo.resolve()
    args.stage = "authority-transfer"
    if args.output.resolve().is_relative_to(args.repo):
        raise ValueError("Keep the raw cohort outside the checkout")
    ensure_source(args.source, SOURCE_SHA)
    for key, expected in (("development", calibrated.DEVELOPMENT_SHA), ("transfer", calibrated.TRANSFER_SHA),
                          ("confirmation", CONFIRMATION_SHA), ("compphish", calibrated.COMPPHISH_SHA)):
        ensure_source(getattr(args, key), expected)

    preparation, _prior = calibrated.study.import_repo(args.repo)
    group = preparation.make_grouping()
    known = calibrated.known_index(args, preparation, group)
    for archive in (args.development, args.transfer, args.confirmation):
        rows = calibrated.phresh_archive_rows(archive, preparation, group)
        calibrated.study.merge_known(known, calibrated.study.index(rows))
    rows = calibrated.private_transfer_rows(args.compphish, preparation, group, "compphish")
    calibrated.study.merge_known(known, calibrated.study.index(rows))

    counts = Counter()
    source_cases = []
    with args.source.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            counts["publishedRows"] += 1
            label = row.get("ClassLabel")
            parsed = preparation.fields(row.get("URL") or "")
            if label not in {"0", "1"}:
                counts["missingOrInvalidLabel"] += 1
            elif parsed is None:
                counts["unparseableSourceUrl"] += 1
            else:
                source_cases.append(calibrated.study.make_case(parsed, label == "0", "", group))

    unique = calibrated.study.dedup(source_cases, counts)
    novel = calibrated.purge_connected(unique, known, counts)
    novel = calibrated.dedup_product_keys(args.repo, novel, counts)
    selected = sample_rows(novel)
    groups = calibrated.study.clusters(novel)
    clusters = {case.key: group_key for case, group_key in zip(novel, groups)}
    sha = hashlib.sha256()
    descriptor = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "wb") as output:
        for case in selected:
            campaign = hashlib.sha256(SEED + clusters[case.key]).hexdigest()
            line = (json.dumps([case.url, case.phishing, campaign], ensure_ascii=True) + "\n").encode()
            output.write(line)
            sha.update(line)
    print(json.dumps({
        "source": "legitphish-v2", "sourceSha256": SOURCE_SHA, "cohortSha256": sha.hexdigest(),
        "separation": "all prior known keys, registrable domains and connected path-template components excluded",
        "novel": calibrated.cohort_counts(novel), "sample": calibrated.cohort_counts(selected),
        "excluded": dict(counts), "sampling": "same deterministic URL hash ordering, maximum 8000 per class",
        "perRowDates": False
    }, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("repo", "source", "phishvn", "uci", "development", "transfer", "confirmation", "compphish", "output"):
        parser.add_argument(f"--{key}", type=Path, required=True)
    parser.add_argument("--known-phresh", type=Path, required=True, action="append")
    try:
        main(parser.parse_args())
    except Exception as error:
        sys.exit(f"Authority transfer preparation failed ({type(error).__name__}).")
