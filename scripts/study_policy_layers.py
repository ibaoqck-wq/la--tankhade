"""Replay the pre-specified structural/model OR policies on the same sealed rows."""

import argparse
from collections import Counter
import gzip
import hashlib
import ipaddress
import json
from pathlib import Path
import pickle
import sys
import time
from urllib.parse import urlsplit

import numpy as np

import study_generalization as study


def prepare_cohort(args, prepare, grouping):
    paths = (
        (args.phishvn, study.PHISHVN_SHA), (args.uci, study.UCI_SHA),
        (args.old_phresh, study.OLD_PHRESH_SHA), (args.fresh, args.fresh_sha)
    )
    if any(study.digest_file(filename) != expected for filename, expected in paths):
        raise ValueError("Unexpected source version")
    _, known, _ = study.read_dated_phishvn(args.phishvn, prepare, grouping)
    study.merge_known(known, study.index(study.rows_phresh(args.old_phresh, prepare, grouping)))
    study.add_known_uci(known, args.uci, prepare, grouping)
    exclusions = Counter()
    rows = list(study.rows_phresh(args.fresh, prepare, grouping))
    unique = study.dedup(rows, exclusions)
    cohort = study.disjoint(unique, known, exclusions)
    # Historical exact list membership is intentionally zero after strict novelty exclusions.
    archived_membership = np.asarray([case.key in known[0] for case in cohort], dtype=bool)
    return cohort, archived_membership, exclusions


def error_breakdown(cases, y, outcomes, grouping):
    path, query, subdomains = [], [], []
    for case in cases:
        url = urlsplit(case.url)
        path.append("root" if url.path in {"", "/"} else "has_path")
        query.append("has_query" if url.query else "no_query")
        hostname = url.hostname.rstrip(".").encode("idna").decode("ascii").lower()
        try:
            ipaddress.ip_address(hostname)
        except ValueError:
            site = grouping(hostname)
            depth = hostname.removeprefix("www.").count(".") - site.count(".")
            subdomains.append("two_or_more" if depth >= 2 else "one" if depth == 1 else "none")
        else:
            subdomains.append("ip_literal")

    result = {}
    for name, values in (("path", path), ("query", query), ("subdomains_excluding_www", subdomains)):
        labels = np.asarray(values)
        result[name] = {}
        for group in sorted(set(values)):
            mask = labels == group
            result[name][group] = {
                "phishing": int(np.count_nonzero(y[mask])),
                "legitimate": int(np.count_nonzero(~y[mask])),
                "outcomes": {key: study.summary(study.score_counts(y[mask], alert[mask]))
                             for key, alert in outcomes.items()}
            }
    return result


def replay(args):
    begin = time.perf_counter()
    payload = args.model.read_bytes()
    if hashlib.sha256(payload).hexdigest() != args.model_sha:
        raise ValueError("Unexpected locally generated model")
    artifact = pickle.loads(gzip.decompress(payload))
    if artifact["metadata"]["scriptSha256"] != study.digest_file(Path(study.__file__)):
        raise ValueError("The frozen study script changed")
    prepare, prior = study.import_repo(args.repo)
    grouping = prepare.make_grouping()
    cases, list_hits, exclusions = prepare_cohort(args, prepare, grouping)
    y = np.asarray([case.phishing for case in cases])

    structural = study.previous_scanner(cases, args.repo, args.previous)
    picked = artifact["metadata"]["selectedChallenger"]
    feature_set, fitted, thresholds = artifact["models"][picked]
    features = study.matrices(cases, prior)[feature_set]
    model_scores = study.probabilities(fitted, features)

    outcomes, metrics = {}, {"structural": study.summary(study.score_counts(y, structural))}
    for budget, threshold in thresholds.items():
        model = model_scores >= threshold
        fused = structural | model
        outcomes[f"prior13_logistic@{budget}"] = structural  # Reference slot for the paired bootstrap.
        outcomes[f"model@{budget}"] = model
        outcomes[f"structural_or_model@{budget}"] = fused
        metrics[f"model@{budget}"] = study.summary(study.score_counts(y, model))
        metrics[f"structural_or_model@{budget}"] = study.summary(study.score_counts(y, fused))
        metrics[f"structural_or_historical_list_or_model@{budget}"] = study.summary(
            study.score_counts(y, fused | list_hits)
        )

    conf = study.bootstrap(y, outcomes, study.clusters(cases))
    intervals = {key.replace("prior13_logistic", "structural"): bounds for key, bounds in conf["intervals"].items()}
    diagnostic_outcomes = {"structural": structural, "model@0.01": outcomes["model@0.01"],
                           "structural_or_model@0.01": outcomes["structural_or_model@0.01"]}
    print(json.dumps({
        "modelSha256": args.model_sha, "freshSha256": args.fresh_sha, "previous": args.previous,
        "cohort": study.counts_for(cases), "exclusions": dict(exclusions),
        "modelChallenger": picked,
        "historicalList": {"observedMatches": int(list_hits.sum()),
                           "interpretation": "zero by historical-address exclusion; no independent list measured"},
        "evaluation": metrics,
        "confidence95": {"clusters": conf["groups"], "resamples": conf["resamples"],
                         "seed": conf["seed"], "intervals": intervals,
                         "pairedDeltaVsStructural": conf["pairedDeltaVsPrior13"]},
        "retrospectiveErrorBreakdown": error_breakdown(cases, y, diagnostic_outcomes, grouping),
        "totalSeconds": time.perf_counter() - begin
    }, indent=2))


def main():
    parser = argparse.ArgumentParser()
    for key in ("repo", "phishvn", "old-phresh", "fresh", "uci", "model"):
        parser.add_argument(f"--{key}", type=Path, required=True)
    parser.add_argument("--model-sha", required=True)
    parser.add_argument("--fresh-sha", required=True)
    parser.add_argument("--previous", default="a5c56f3")
    replay(parser.parse_args())


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.exit(f"Offline policy replay failed ({type(error).__name__}).")
