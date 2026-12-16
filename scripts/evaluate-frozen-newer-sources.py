"""Evaluate frozen research policies on the Dec 15 sealed URL-text cohorts."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

import numpy as np
from sklearn.metrics import average_precision_score

import study_link_calibration as calibration
from reproduce_link_model import FUNCTIONAL_SHA, load_numeric_model


CALIBRATOR_SHA = "110e83ca1011fcd4f56622ee7fe6138fc469eef0224431a2e9a58bd0db66339c"
COHORTS = {
    "url-phish-v2": "520bc545c0e2297bc5a7daf182a42a547bb0215d2d0bc8cea79715c71fffbda8",
    "zenodo-23477065-v2": "1cc548b2c4ab197e9f39c2565bc4223b99f17c0445df96dcfe0b42b333d0ad8d",
}
MODEL_NAMES = ("original-01", "np-01", "original-05", "np-05")
METRICS = (
    "tp", "fp", "tn", "fn", "precision", "recall", "f1", "fpr", "fnr",
    "abstentions", "abstentionsWithAlert", "confidence95",
)
FROZEN_BASELINE = "8c8988970b35e9a93bcb68e66320db913525e561"
FROZEN_CANONICALIZER = "4dff8d1a30dccb6a5c1d1b3904df0e86e1fca5ba"
BASELINE = """
globalThis.fetch = () => { throw new Error('Network unavailable in the offline study'); };
const fs = require('node:fs');
const { compare, fromCommit } = require('./scripts/evaluate-links.cjs');
const cases = JSON.parse(fs.readFileSync(0, 'utf8')).cases;
const { execFileSync } = require('node:child_process');
const { runInNewContext } = require('node:vm');
const priorModule = { exports: {} };
runInNewContext(execFileSync('git', ['show', process.argv[2] + ':link-intelligence.js'], {encoding: 'utf8'}),
  { module: priorModule, URL });
const { canonicalLinkKey } = require('./link-intelligence.js');
if (cases.some(({ url }) => canonicalLinkKey(url) !== priorModule.exports.canonicalLinkKey(url))) {
  process.exit(1);
}
const baseline = fromCommit(process.argv[1]);
const metrics = compare({ candidate: baseline }, cases, { categories: false, samples: 1500 }).candidate;
const empty = () => ({abstained: 0, noSignal: 0, signalWithoutAlert: 0, alert: 0, cuesWithoutAlert: {}});
const diagnostics = {fraud: empty(), legitimate: empty()};
for (const {url, label} of cases) {
  const result = baseline.inspectUrl(url);
  const counts = diagnostics[label];
  if ((!result.valid && result.suspiciousFormat) || ['medium', 'high'].includes(result.riskLevel)) {
    counts.alert += 1;
  } else if (!result.valid) {
    counts.abstained += 1;
  } else if (result.evidence.length === 0) {
    counts.noSignal += 1;
  } else {
    counts.signalWithoutAlert += 1;
    for (const cue of result.evidence) counts.cuesWithoutAlert[cue] = (counts.cuesWithoutAlert[cue] || 0) + 1;
  }
}
process.stdout.write(JSON.stringify({metrics, diagnostics}));
"""


def pinned_json(path, expected_sha256):
    content = path.read_bytes()
    if hashlib.sha256(content).hexdigest() != expected_sha256:
        raise ValueError("Expected the pre-evaluation fingerprint")
    return json.loads(content)


def measure(repo, source, sealed, feature_set, fitted, original, calibrator):
    study = calibration.study
    prepare, prior = study.import_repo(repo)
    grouping = prepare.make_grouping()
    cases = pinned_json(sealed, COHORTS[source])["cases"]
    by_index = {}
    for index, case in enumerate(cases):
        parsed = prepare.fields(case["url"])
        if parsed is not None:
            by_index[index] = study.make_case(parsed, case["label"] == "fraud", "", grouping)
    labels = np.asarray([case.phishing for case in by_index.values()], dtype=bool)
    features = study.matrices(list(by_index.values()), prior)[feature_set]
    raw = study.probabilities(fitted, features)
    scores = dict(zip(by_index, raw))
    controls = calibrator["alertControl"]["thresholds"]

    def records():
        yield {"metadata": {"source": source, "cutoff": None, "models": MODEL_NAMES}}
        for index, case in enumerate(cases):
            score = scores.get(index, -np.inf)
            alerts = {}
            for budget, suffix in (("0.01", "01"), ("0.05", "05")):
                alerts[f"original-{suffix}"] = bool(score >= original[budget])
                alerts[f"np-{suffix}"] = bool(score > controls[budget]["np_group"]["threshold"])
            yield {"case": {"url": case["url"], "campaign": case["campaign"], "phishing": case["label"] == "fraud",
                            "date": None, "modelAlerts": alerts}}

    stack = calibration.run_stack(repo, records())
    baseline = subprocess.run(
        ["node", "-e", BASELINE, FROZEN_BASELINE, FROZEN_CANONICALIZER], input=sealed.read_bytes(),
        capture_output=True, check=True, timeout=60, cwd=repo,
    )
    if stack["examples"] != len(cases):
        raise ValueError("Evaluation changed sealed rows")
    original_reliability = calibration.reliability(labels, raw)
    fixed_reliability = calibration.reliability(labels, calibration.platt(raw, calibrator["platt"]))
    summary = {name: {key: layer[key] for key in METRICS} for name, layer in stack["layers"].items()}
    baseline_data = json.loads(baseline.stdout)
    summary["structural-at-8c89889"] = {key: baseline_data["metrics"][key] for key in METRICS}
    # No observation dates are available. The empty replay's results are coverage only.
    summary.pop("snapshot")
    summary.pop("structural+snapshot")
    return {
        "sourceSha256": COHORTS[source],
        "cases": len(cases),
        "groups": stack["groups"],
        "snapshot": stack["snapshot"],
        "numericModelRows": len(raw),
        "averagePrecisionNumericModel": float(average_precision_score(labels, raw)),
        "brierNumericModel": {"original": original_reliability["brier"], "platt": fixed_reliability["brier"]},
        "layers": summary,
        "baselineSignalBreakdown": baseline_data["diagnostics"],
        "pairedFusedVsStructural": {name: paired for name, paired in stack["pairedVsStructural"].items()
                                    if name.startswith("structural+snapshot+")},
        "structureByShape": {shape: {"cases": stratum["examples"], "positives": stratum["phishing"],
                                     **{key: stratum["layers"]["structural"][key]
                                        for key in ("tp", "fp", "tn", "fn", "abstentions")}}
                             for shape, stratum in stack["shapeStrata"].items()},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--calibrator", type=Path, required=True)
    parser.add_argument("--url-phish", type=Path, required=True)
    parser.add_argument("--zenodo", type=Path, required=True)
    args = parser.parse_args()
    repo = Path(__file__).resolve().parent.parent
    calibrator = pinned_json(args.calibrator, CALIBRATOR_SHA)
    _, (feature_set, fitted, original) = load_numeric_model(args.model)
    dependencies = calibration.dependency_metadata(repo)
    original_canonicalizer = subprocess.check_output(
        ["git", "show", f"{FROZEN_CANONICALIZER}:link-intelligence.js"], cwd=repo
    )
    dependencies["linkCanonicalizerSha256"] = hashlib.sha256(original_canonicalizer).hexdigest()
    if calibrator["modelSha256"] != FUNCTIONAL_SHA or calibrator["dependencies"] != dependencies:
        raise ValueError("A frozen model dependency changed")
    scanner_files = ["link-scanner.js", "link-intelligence.js", "scripts/evaluate-link-transfer.cjs"]
    pins = {filename: calibration.study.digest_file(repo / filename) for filename in scanner_files}
    cohorts = {"url-phish-v2": args.url_phish, "zenodo-23477065-v2": args.zenodo}
    aggregate = {name: measure(repo, name, path, feature_set, fitted, original, calibrator)
                 for name, path in cohorts.items()}
    if any(calibration.study.digest_file(repo / filename) != digest for filename, digest in pins.items()):
        raise ValueError("A scanner file changed while evaluation was running")
    print(json.dumps({"baseline": FROZEN_BASELINE, "modelSha256": FUNCTIONAL_SHA,
                      "calibratorSha256": CALIBRATOR_SHA, "scannerFiles": pins, "cohorts": aggregate}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Parser and subprocess error details can contain the original sample text.
        sys.exit(f"Offline research evaluation failed ({type(error).__name__}).")
