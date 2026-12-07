"""Study score reliability and alert thresholds without changing frozen model weights."""

import argparse
from collections import Counter
import ctypes
import ctypes.util
import gzip
import hashlib
import json
from pathlib import Path
import pickle
import subprocess
import sys

import numpy as np
import scipy
import sklearn
from scipy.optimize import minimize
from scipy.special import expit, logit
from scipy.stats import binom

import study_generalization as study


MODEL_SHA = "26badcfa27e73e45784c2d4335cc19486ab7dd0b9d4d72d734ebf5d02c4475d1"
DEVELOPMENT_SHA = "f9d8649308cd06d5c868dc27892d521df26d40ff7ac0f1d1379103343af12b42"
TRANSFER_SHA = "aa2570958e98e3af67cac09245ad469a5d92907b0eac4f5290dc1588b2acdd87"
COMPPHISH_SHA = "019e04cf76c6163ac2f41696787b7d08fa418f9f73d1e41bae95a001bf95e072"
OLD_COMPLEMENTARY_SHA = "403f77ef1d2413381e11ad77c39e251d9030b8d29b760681234374a538f30fba"
DEVELOPMENT_MONTH = "2025-10"
TRANSFER_CUTOFF = "2025-11-01"
GROUP_SEED = b"la-tankhade-phase3-calibration-v1\0"
BUDGETS = (0.01, 0.05)
FAILURE_PROBABILITY = 0.05
BINS = 10


def load_frozen_model(filename):
    payload = filename.read_bytes()
    if hashlib.sha256(payload).hexdigest() != MODEL_SHA:
        raise ValueError("Expected the known locally generated model")
    artifact = pickle.loads(gzip.decompress(payload))
    if artifact["metadata"]["scriptSha256"] != study.digest_file(Path(study.__file__)):
        raise ValueError("The frozen feature generator changed")
    name = artifact["metadata"]["selectedChallenger"]
    return name, artifact["models"][name]


def dependency_metadata(repo):
    library_name = ctypes.util.find_library("psl")
    if not library_name:
        raise RuntimeError("libpsl is required")
    psl = ctypes.CDLL(library_name)
    psl.psl_get_version.restype = ctypes.c_char_p
    psl.psl_builtin_sha1sum.restype = ctypes.c_char_p
    return {
        "python": ".".join(map(str, sys.version_info[:3])), "numpy": np.__version__, "scipy": scipy.__version__,
        "scikitLearn": sklearn.__version__, "pslVersion": psl.psl_get_version().decode(),
        "pslBuiltinSha1": psl.psl_builtin_sha1sum().decode(),
        "node": subprocess.check_output(["node", "--version"], text=True).strip(),
        "linkCanonicalizerSha256": study.digest_file(repo / "link-intelligence.js"),
        "sourceFilesSha256": {name: study.digest_file(repo / "scripts" / name) for name in
                              ("study_generalization.py", "study-link-model.py", "prepare_link_evaluation.py")}
    }


def phresh_archive_rows(filename, prepare, grouping):
    with filename.open() as source:
        for line in source:
            raw, label, date = json.loads(line)
            if label not in {"phish", "benign"}:
                continue
            parsed = prepare.fields(raw)
            if parsed is not None:
                yield study.make_case(parsed, label == "phish", prepare.event_date(date) or "", grouping)


def known_index(args, prepare, grouping):
    expected = ((args.phishvn, study.PHISHVN_SHA), (args.uci, study.UCI_SHA))
    if any(study.digest_file(path) != wanted for path, wanted in expected):
        raise ValueError("A historical source changed")
    if sorted(study.digest_file(path) for path in args.known_phresh) != sorted((study.OLD_PHRESH_SHA, OLD_COMPLEMENTARY_SHA)):
        raise ValueError("Expected both previously evaluated PhreshPhish sources")
    _, seen, _ = study.read_dated_phishvn(args.phishvn, prepare, grouping)
    if args.stage != "evaluate-uci":
        study.add_known_uci(seen, args.uci, prepare, grouping)
    for path in args.known_phresh:
        study.merge_known(seen, study.index(phresh_archive_rows(path, prepare, grouping)))
    return seen


def purge_connected(cases, known, counts):
    clusters = study.clusters(cases)
    directly_novel = {case.key for case in study.disjoint(cases, known, counts)}
    rejected = {group for case, group in zip(cases, clusters) if case.key not in directly_novel}
    remaining = []
    for case, group in zip(cases, clusters):
        if group not in rejected:
            remaining.append(case)
        elif case.key in directly_novel:
            counts["connectedToKnownGroup"] += 1
    counts["removedConnectedComponents"] = len(rejected)
    return remaining


def prepare_rows(args, prepare, grouping):
    expected_sha = {"calibrate": DEVELOPMENT_SHA, "evaluate": TRANSFER_SHA,
                    "evaluate-uci": args.source_sha, "evaluate-compphish": COMPPHISH_SHA}[args.stage]
    if args.source_sha != expected_sha or study.digest_file(args.source) != expected_sha:
        raise ValueError("The assigned source differs from the sealed sample")
    known = known_index(args, prepare, grouping)
    if args.stage != "calibrate":
        if args.development_source is None or study.digest_file(args.development_source) != DEVELOPMENT_SHA:
            raise ValueError("The pre-registered development source is needed to exclude its groups and templates")
        # Exclude the complete development archive, including rows outside its training month.
        study.merge_known(known, study.index(phresh_archive_rows(args.development_source, prepare, grouping)))
    counts = Counter()
    if args.stage in {"evaluate-uci", "evaluate-compphish"}:
        if args.previous_transfer_source is None or study.digest_file(args.previous_transfer_source) != TRANSFER_SHA:
            raise ValueError("The complete earlier transfer extract is required for exclusions")
        study.merge_known(known, study.index(phresh_archive_rows(args.previous_transfer_source, prepare, grouping)))
        category = "uci-reserved-transfer" if args.stage == "evaluate-uci" else "compphish"
        parsed = list(private_transfer_rows(args.source, prepare, grouping, category))
    else:
        parsed = list(phresh_archive_rows(args.source, prepare, grouping))
    unique = study.dedup(parsed, counts)
    novel = purge_connected(unique, known, counts)
    novel = dedup_product_keys(args.repo, novel, counts)
    if args.stage == "calibrate":
        cases = [case for case in novel if case.date.startswith(DEVELOPMENT_MONTH)]
    elif args.stage == "evaluate":
        cases = [case for case in novel if case.date >= TRANSFER_CUTOFF]
    else:
        cases = novel
    counts["outsideDateWindow"] = len(novel) - len(cases)
    return cases, {"parsed": cohort_counts(parsed), "used": cohort_counts(cases), "excluded": dict(counts)}


def private_transfer_rows(filename, prepare, grouping, source_category):
    # The separate private preparer additionally excludes complete observed extracts.
    with filename.open() as source:
        for line in source:
            raw, label, _group, category = json.loads(line)
            if not isinstance(label, bool) or category != source_category:
                raise ValueError("Unexpected private transfer format")
            parsed = prepare.fields(raw)
            if parsed is None:
                raise ValueError("Transfer preparer emitted an invalid input")
            if source_category == "uci-reserved-transfer":
                partition = prepare.digest_group(prepare.UCI_SEED, grouping(parsed[2]))
                if int.from_bytes(partition[:8], "big") % 5 == 0:
                    raise ValueError("Previously evaluated UCI holdout group selected")
            yield study.make_case(parsed, label, "", grouping)


PRODUCT_KEYS = """
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { canonicalLinkKey } = require(process.argv[1]);
const values = JSON.parse(fs.readFileSync(0, 'utf8'));
const keys = values.map((url) => createHash('sha256').update(canonicalLinkKey(url) || url).digest('hex'));
process.stdout.write(JSON.stringify(keys));
"""


def dedup_product_keys(repo, rows, counts):
    # Match the evaluator's URL identity as well as the Python archive deduplication.
    wire = subprocess.run(["node", "-e", PRODUCT_KEYS, str(repo.resolve() / "link-intelligence.js")],
                          input=json.dumps([case.url for case in rows]), text=True, capture_output=True,
                          check=True, timeout=90)
    keys = json.loads(wire.stdout)
    if len(keys) != len(rows):
        raise ValueError("A canonical identity is missing")
    labels = {}
    for case, key in zip(rows, keys):
        if key not in labels:
            labels[key] = case.phishing
        elif labels[key] != case.phishing:
            labels[key] = None
    counts["productKeyConflicts"] = sum(value is None for value in labels.values())
    novel = []
    for case, key in zip(rows, keys):
        if labels.get(key) == case.phishing:
            novel.append(case)
            del labels[key]
        else:
            counts["productKeyDuplicateOrConflictRows"] += 1
    return novel


def cohort_counts(rows):
    result = study.counts_for(rows)
    if result["dateRange"] == ["", ""]:
        result["dateRange"] = None
    return result


def development_partitions(clusters):
    buckets = np.asarray([int.from_bytes(hashlib.sha256(GROUP_SEED + key).digest()[:8], "big") % 4
                          for key in clusters])
    return {"platt_fit": buckets <= 1, "control": buckets == 2, "dev_audit": buckets == 3}


def log_odds(probabilities):
    return logit(np.clip(probabilities, 1e-7, 1 - 1e-7))


def fit_platt(y, raw):
    scores = log_odds(raw)

    def objective(parameters):
        slope, intercept = parameters
        decision = scores * slope + intercept
        residual = expit(decision) - y
        loss = np.mean(np.logaddexp(0, decision) - y * decision)
        gradient = np.asarray([np.mean(residual * scores), residual.mean()])
        return loss, gradient

    solution = minimize(objective, [1.0, 0.0], method="L-BFGS-B", jac=True, bounds=[(0, None), (None, None)])
    if not solution.success or not np.isfinite(solution.x).all():
        raise ValueError("Monotone Platt fit failed")
    return {"slope": float(solution.x[0]), "intercept": float(solution.x[1])}


def platt(raw, mapping):
    return expit(log_odds(raw) * mapping["slope"] + mapping["intercept"])


def reliability(y, probabilities):
    calibration_bins = np.minimum(BINS - 1, (probabilities * BINS).astype(int))
    ece = 0.0
    bins = []
    for index in range(BINS):
        mask = calibration_bins == index
        count = int(mask.sum())
        predicted = float(probabilities[mask].mean()) if count else None
        seen = float(y[mask].mean()) if count else None
        if count:
            ece += count / len(y) * abs(predicted - seen)
        bins.append({"range": [index / BINS, (index + 1) / BINS], "rows": count,
                     "meanPredicted": predicted, "observedPhishing": seen})
    return {"rows": len(y), "prevalence": float(y.mean()), "brier": float(np.mean((probabilities - y) ** 2)),
            "ece10EqualWidth": ece, "reliability": bins}


def benign_maxima(y, probabilities, clusters):
    maximum = {}
    for label, score, group in zip(y, probabilities, clusters):
        if not label:
            maximum[group] = max(maximum.get(group, 0.0), score)
    return np.sort(list(maximum.values()))


def alert_controls(negative_groups):
    n = len(negative_groups)
    if not n:
        raise ValueError("There are no legitimate control groups")
    policies = {}
    for alpha in BUDGETS:
        empirical_rank = n - int(alpha * n)
        events = binom.sf(np.arange(n), n, 1 - alpha)
        eligible = np.flatnonzero(events <= FAILURE_PROBABILITY)
        rank = int(eligible[0]) + 1 if eligible.size else None
        policies[str(alpha)] = {
            "empirical_group_quantile": {"threshold": float(negative_groups[empirical_rank - 1]), "rank": empirical_rank},
            "np_group": {"threshold": float(negative_groups[rank - 1]) if rank else 1.0,
                         "rank": rank, "fprExceedanceBound": float(events[rank - 1]) if rank else 0.0,
                         "conservativeNoAlerts": rank is None}
        }
    return {"legitimateGroups": n, "oneSidedFailureProbability": FAILURE_PROBABILITY, "thresholds": policies}


def policy_results(y, raw, groups, old_thresholds, controls):
    outcomes = {}
    for budget, values in controls["thresholds"].items():
        outcomes[f"prior13_logistic@{budget}"] = raw >= old_thresholds[budget]  # Paired baseline in frozen helper.
        for name, value in values.items():
            outcomes[f"{name}@{budget}"] = raw > value["threshold"]
    conf = study.bootstrap(y, outcomes, groups)
    legitimate_groups = {group for label, group in zip(y, groups) if not label}
    cluster_alerts = {}
    for name, alerts in outcomes.items():
        alerting_groups = {group for label, group, alert in zip(y, groups, alerts) if not label and alert}
        cluster_alerts[name.replace("prior13_logistic", "previous_frozen_policy")] = {
            "clustersWithAnyLegitimateAlert": len(alerting_groups), "legitimateClusters": len(legitimate_groups),
            "rate": len(alerting_groups) / len(legitimate_groups) if legitimate_groups else None
        }
    return {
        "thresholdScale": "frozen original score; calibrated probabilities reported separately",
        "rates": {name.replace("prior13_logistic", "previous_frozen_policy"): study.summary(study.score_counts(y, alerts))
                  for name, alerts in outcomes.items()},
        "legitimateClusterAnyAlert": cluster_alerts,
        "confidence95": {"clusters": conf["groups"], "bootstrapSamples": conf["resamples"], "seed": conf["seed"],
                         "intervals": {name.replace("prior13_logistic", "previous_frozen_policy"): value
                                       for name, value in conf["intervals"].items()},
                         "pairedVsPrevious": conf["pairedDeltaVsPrior13"]}
    }


def partition_sample(rows, labels, raw, groups, mask):
    subset_rows = [case for case, use in zip(rows, mask) if use]
    subset_groups = [group for group, use in zip(groups, mask) if use]
    if not labels[mask].any() or labels[mask].all():
        raise ValueError("A pre-specified development partition lacks a class")
    return subset_rows, labels[mask], raw[mask], subset_groups


def calibration_report(rows, labels, raw, groups, mapping, old_thresholds, controls):
    original = reliability(labels, raw)
    fixed = reliability(labels, platt(raw, mapping))
    return {
        "cohort": cohort_counts(rows), "reliability": {"original": original, "platt": fixed},
        "changes": {name: fixed[name] - original[name] for name in ("brier", "ece10EqualWidth")},
        "alerts": policy_results(labels, raw, groups, old_thresholds, controls)
    }


def stack_payload(rows, raw, groups, old_thresholds, controls, source, cutoff, history=()):
    model_names = ["original-01", "np-01", "original-05", "np-05"]
    yield {"metadata": {"source": source, "cutoff": cutoff, "models": model_names}}
    if cutoff:
        for case in history:
            if case.date and case.date < cutoff:
                yield {"history": {"url": case.url, "date": case.date, "phishing": bool(case.phishing)}}
    for ordinal, (case, group) in enumerate(zip(rows, groups)):
        score = raw[ordinal]
        alerts = {}
        for budget, suffix in (("0.01", "01"), ("0.05", "05")):
            alerts[f"original-{suffix}"] = bool(score >= old_thresholds[budget])
            alerts[f"np-{suffix}"] = bool(score > controls["thresholds"][budget]["np_group"]["threshold"])
        campaign = hashlib.sha256(GROUP_SEED + group).hexdigest()
        yield {"case": {"url": case.url, "phishing": bool(case.phishing), "campaign": campaign,
                        "date": case.date or None, "modelAlerts": alerts}}


def run_stack(repo, records):
    data = "\n".join(json.dumps(row, ensure_ascii=True, separators=(",", ":")) for row in records) + "\n"
    process = subprocess.run(
        ["node", str(repo / "scripts/evaluate-link-transfer.cjs")], input=data, text=True,
        capture_output=True, check=True, timeout=180, cwd=repo
    )
    return json.loads(process.stdout)


def calibrate(args, rows, y, raw, groups, model_name, old_thresholds, exclusions, dependencies):
    parts = development_partitions(groups)
    fit_rows, fit_y, fit_raw, _ = partition_sample(rows, y, raw, groups, parts["platt_fit"])
    control_rows, control_y, control_raw, control_groups = partition_sample(rows, y, raw, groups, parts["control"])
    audit_rows, audit_y, audit_raw, audit_groups = partition_sample(rows, y, raw, groups, parts["dev_audit"])
    mapping = fit_platt(fit_y, fit_raw)
    controls = alert_controls(benign_maxima(control_y, control_raw, control_groups))
    artifact = {
        "formatVersion": 1, "modelSha256": MODEL_SHA, "modelSelection": model_name,
        "scriptSha256": study.digest_file(Path(__file__)), "developmentSha256": DEVELOPMENT_SHA,
        "transferSha256": TRANSFER_SHA, "platt": mapping, "alertControl": controls,
        "dependencies": dependencies,
        "protocol": {"developmentMonth": DEVELOPMENT_MONTH, "transferOnOrAfter": TRANSFER_CUTOFF,
                     "clusterSeed": GROUP_SEED.rstrip(b"\0").decode(), "partitionsModulo4": {"plattFit": [0, 1], "control": [2], "audit": [3]},
                     "developmentMutuallyExclusive": True, "transferExcludesCompleteDevelopmentArchive": True,
                     "purgeWholeConnectedComponents": True,
                     "npBoundScope": "legitimate cluster exchangeability and stable score distribution; no time or source-shift guarantee"}
    }
    content = (json.dumps(artifact, sort_keys=True, indent=2) + "\n").encode()
    with args.calibrator.open("xb") as output:
        output.write(content)
    print(json.dumps({"calibratorSha256": hashlib.sha256(content).hexdigest(), **artifact,
                      "developmentExclusions": exclusions, "plattFit": study.counts_for(fit_rows),
                      "thresholdControl": study.counts_for(control_rows),
                      "developmentAudit": calibration_report(audit_rows, audit_y, audit_raw, audit_groups, mapping, old_thresholds, controls)}, indent=2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=("calibrate", "evaluate", "evaluate-uci", "evaluate-compphish"))
    for key in ("repo", "model", "phishvn", "uci", "source", "calibrator"):
        parser.add_argument(f"--{key}", type=Path, required=True)
    parser.add_argument("--known-phresh", type=Path, action="append", required=True)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--calibrator-sha")
    parser.add_argument("--development-source", type=Path)
    parser.add_argument("--previous-transfer-source", type=Path, help="Full PhreshPhish transfer extract for UCI exclusions")
    parser.add_argument("--stack", action="store_true", help="Send later cases only through a local evaluator pipe")
    args = parser.parse_args()
    if args.stage == "calibrate" and args.stack:
        parser.error("--stack is available for evaluation only")

    dependency_versions = dependency_metadata(args.repo)
    artifact = None
    if args.stage != "calibrate":
        content = args.calibrator.read_bytes()
        if hashlib.sha256(content).hexdigest() != args.calibrator_sha:
            raise ValueError("Expected the pre-evaluation calibrator fingerprint")
        artifact = json.loads(content)
        if (artifact["modelSha256"] != MODEL_SHA or artifact["scriptSha256"] != study.digest_file(Path(__file__)) or
                artifact["dependencies"] != dependency_versions):
            raise ValueError("A frozen component changed")

    model_name, (feature_set, fitted, old_thresholds) = load_frozen_model(args.model)
    prepare, prior = study.import_repo(args.repo)
    grouping = prepare.make_grouping()
    rows, exclusions = prepare_rows(args, prepare, grouping)
    y = np.asarray([case.phishing for case in rows], dtype=bool)
    groups = study.clusters(rows)
    raw = study.probabilities(fitted, study.matrices(rows, prior)[feature_set])
    if args.stage == "calibrate":
        calibrate(args, rows, y, raw, groups, model_name, old_thresholds, exclusions, dependency_versions)
    else:
        report = {"calibratorSha256": args.calibrator_sha, "modelSha256": MODEL_SHA,
                  "sourceSha256": args.source_sha, "preparation": exclusions,
                  "transfer": calibration_report(rows, y, raw, groups, artifact["platt"], old_thresholds, artifact["alertControl"])}
        if args.stack:
            if args.stage != "evaluate":
                source_name = "uci-reserved-transfer" if args.stage == "evaluate-uci" else "compphish-transfer"
                cutoff, history = None, ()
            else:
                source_name, cutoff = "phreshphish-novel", TRANSFER_CUTOFF
                history = (case for filename in [*args.known_phresh, args.development_source]
                           for case in phresh_archive_rows(filename, prepare, grouping) if case.date)
            records = stack_payload(rows, raw, groups, old_thresholds, artifact["alertControl"], source_name, cutoff, history)
            report["stack"] = run_stack(args.repo, records)
            report["stackScriptSha256"] = study.digest_file(args.repo / "scripts/evaluate-link-transfer.cjs")
        print(json.dumps(report, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Errors from a URL parser can contain source rows. Never echo exception payloads.
        sys.exit(f"Passive calibration study failed ({type(error).__name__}).")
