"""Replay the one frozen fusion gate on the independent October development partition."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

import study_generalization as study
import study_link_calibration as calibration


def read_calibrator(args):
    payload = args.calibrator.read_bytes()
    if hashlib.sha256(payload).hexdigest() != args.calibrator_sha:
        raise ValueError("The calibration artifact must match its sealed hash")
    indexed = json.loads(payload)
    if (indexed["modelSha256"] != calibration.MODEL_SHA or indexed["developmentSha256"] != calibration.DEVELOPMENT_SHA or
            indexed["scriptSha256"] != study.digest_file(Path(calibration.__file__)) or
            indexed["dependencies"] != calibration.dependency_metadata(args.repo)):
        raise ValueError("A frozen calibration dependency changed")
    return indexed


def study_development(args):
    artifact = read_calibrator(args)
    prepare, prior = study.import_repo(args.repo)
    grouping = prepare.make_grouping()
    rows, preparation = calibration.prepare_rows(args, prepare, grouping)
    clusters = study.clusters(rows)
    audit_mask = calibration.development_partitions(clusters)["dev_audit"]
    audit = [case for case, selected in zip(rows, audit_mask) if selected]
    groups = [group for group, selected in zip(clusters, audit_mask) if selected]
    _, (feature_set, fitted, original_thresholds) = calibration.load_numeric_model(args.model)
    scores = study.probabilities(fitted, study.matrices(audit, prior)[feature_set])

    # The earlier PhreshPhish sources contain no dated rows before October 1.
    # Use the same baseline plumbing without manufacturing a retrospective list.
    records = calibration.stack_payload(audit, scores, groups, original_thresholds, artifact["alertControl"],
                                        "october-dev-fusion", calibration.DEVELOPMENT_MONTH + "-01")
    data = "\n".join(json.dumps(entry, ensure_ascii=True, separators=(",", ":")) for entry in records) + "\n"
    runner = args.repo / "scripts/evaluate-link-fusion.cjs"
    process = subprocess.run(["node", str(runner)], input=data, text=True, cwd=args.repo, capture_output=True,
                             check=True, timeout=180)
    outcome = json.loads(process.stdout)
    if outcome["examples"] != len(audit):
        raise ValueError("The paired evaluator did not retain the development cohort")
    return {
        "sourceSha256": args.source_sha, "calibratorSha256": args.calibrator_sha, "modelSha256": calibration.MODEL_SHA,
        "adapterSha256": study.digest_file(Path(__file__)), "fusionScriptSha256": study.digest_file(runner),
        "structuralScriptSha256": study.digest_file(args.repo / "link-scanner.js"),
        "transferEvaluatorSha256": study.digest_file(args.repo / "scripts/evaluate-link-transfer.cjs"),
        "preparation": preparation, "auditCohort": study.counts_for(audit), "evaluation": outcome
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[1])
    for key in ("model", "phishvn", "uci", "source", "calibrator"):
        parser.add_argument(f"--{key}", type=Path, required=True)
    parser.add_argument("--known-phresh", type=Path, action="append", required=True)
    parser.add_argument("--calibrator-sha", required=True)
    parser.set_defaults(stage="calibrate", source_sha=calibration.DEVELOPMENT_SHA)
    args = parser.parse_args()
    args.repo = args.repo.resolve()
    print(json.dumps(study_development(args), indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Parsing errors can include addresses. Expose only the error type.
        sys.exit(f"Offline development fusion study failed ({type(error).__name__}).")
