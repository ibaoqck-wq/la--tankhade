"""Confirm frozen link policies on unused dated PhreshPhish shards."""

import argparse
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys

import numpy as np

import study_link_calibration as calibrated
from reproduce_link_model import load_numeric_model


CONFIRMATION_SHA = "0cdf7e4819ad93d3b15f30225fbe5cfcbd3ef3839a77c613274309de1b82f5c3"
CALIBRATOR_SHA = "110e83ca1011fcd4f56622ee7fe6138fc469eef0224431a2e9a58bd0db66339c"
SOURCE = "phreshphish-confirmation"


def check_digest(filename, expected):
    if calibrated.study.digest_file(filename) != expected:
        raise ValueError("A confirmation input differs from the sealed source")


def load_artifact(args):
    check_digest(args.calibrator, CALIBRATOR_SHA)
    data = json.loads(args.calibrator.read_bytes())
    if (data["scriptSha256"] != calibrated.study.digest_file(Path(calibrated.__file__)) or
            data["dependencies"] != calibrated.dependency_metadata(args.repo)):
        raise ValueError("A dependency of the frozen calibration changed")
    return data


def cohort(args, prepare, grouping):
    for path, expected in ((args.holdout, CONFIRMATION_SHA),
                           (args.development_source, calibrated.DEVELOPMENT_SHA),
                           (args.previous_transfer_source, calibrated.TRANSFER_SHA),
                           (args.compphish, calibrated.COMPPHISH_SHA)):
        check_digest(path, expected)

    known = calibrated.known_index(args, prepare, grouping)
    archives = [*args.known_phresh, args.development_source, args.previous_transfer_source]
    for path in (args.development_source, args.previous_transfer_source):
        rows = calibrated.phresh_archive_rows(path, prepare, grouping)
        calibrated.study.merge_known(known, calibrated.study.index(rows))
    comp_rows = calibrated.private_transfer_rows(args.compphish, prepare, grouping, "compphish")
    calibrated.study.merge_known(known, calibrated.study.index(comp_rows))

    parsed = list(calibrated.phresh_archive_rows(args.holdout, prepare, grouping))
    counts = Counter()
    unique = calibrated.study.dedup(parsed, counts)
    novel = calibrated.purge_connected(unique, known, counts)
    novel = calibrated.dedup_product_keys(args.repo, novel, counts)
    confirmation = [case for case in novel if case.date >= calibrated.TRANSFER_CUTOFF]
    counts["outsideDateWindow"] = len(novel) - len(confirmation)
    if {case.phishing for case in confirmation} != {True, False}:
        raise ValueError("Insufficient labelled classes after protected separation")

    def historical():
        for path in archives:
            yield from (case for case in calibrated.phresh_archive_rows(path, prepare, grouping) if case.date)

    return confirmation, historical(), {"parsed": calibrated.cohort_counts(parsed),
                                         "used": calibrated.cohort_counts(confirmation),
                                         "excluded": dict(counts)}


def evaluate_fusion(repo, records):
    data = "\n".join(json.dumps(row, ensure_ascii=True, separators=(",", ":")) for row in records) + "\n"
    process = subprocess.run(
        ["node", str(repo / "scripts/evaluate-link-fusion.cjs")],
        input=data, text=True, capture_output=True, check=True, timeout=180, cwd=repo
    )
    return json.loads(process.stdout)


def class_dates(rows, phishing):
    dates = sorted(case.date for case in rows if case.phishing == phishing)
    return [dates[0], dates[-1]]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("repo", "model", "phishvn", "uci", "holdout", "calibrator", "development-source",
                "previous-transfer-source", "compphish"):
        parser.add_argument(f"--{key}", type=Path, required=True)
    parser.add_argument("--known-phresh", type=Path, action="append", required=True)
    parser.add_argument("--experimental-fusion", action="store_true")
    args = parser.parse_args()
    args.repo = args.repo.resolve()
    args.stage = "confirmation"
    artifact = load_artifact(args)
    _, (feature_set, model, old_thresholds) = load_numeric_model(args.model)
    prepare, prior = calibrated.study.import_repo(args.repo)
    rows, history, preparation = cohort(args, prepare, prepare.make_grouping())

    labels = np.asarray([case.phishing for case in rows], dtype=bool)
    groups = calibrated.study.clusters(rows)
    scores = calibrated.study.probabilities(model, calibrated.study.matrices(rows, prior)[feature_set])
    controls = artifact["alertControl"]
    records = list(calibrated.stack_payload(rows, scores, groups, old_thresholds, controls, SOURCE,
                                            calibrated.TRANSFER_CUTOFF, history))
    stack = calibrated.run_stack(args.repo, records)
    report = {
        "modelSha256": calibrated.MODEL_SHA,
        "calibratorSha256": CALIBRATOR_SHA,
        "sourceSha256": CONFIRMATION_SHA,
        "inputShards": [14, 18],
        "inputDates": {"phishing": class_dates(rows, True), "legitimate": class_dates(rows, False)},
        "preparation": preparation,
        "transfer": calibrated.calibration_report(rows, labels, scores, groups, artifact["platt"],
                                                  old_thresholds, controls),
        "stack": stack
    }
    if args.experimental_fusion:
        report["fusionExperiment"] = evaluate_fusion(args.repo, records)
        report["fusionScriptSha256"] = calibrated.study.digest_file(args.repo / "scripts/evaluate-link-fusion.cjs")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Errors from a source parser must not reveal the underlying row.
        sys.exit(f"Passive confirmation failed ({type(error).__name__}).")
