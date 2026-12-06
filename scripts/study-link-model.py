"""Train and evaluate a local lexical challenger. Weights are never loaded by the site."""

import argparse
from bisect import bisect_right
import hashlib
import json
from math import log1p, nextafter, inf
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit
from zipfile import ZipFile

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler

from prepare_link_evaluation import make_grouping, prepare_phishvn

PHISHVN_SHA = "4c610431fd275d8348695653eeacdece861dc7dc65ab09a2068d519247988968"
ALERT_BUDGETS = (0.01, 0.05)


def vector(raw):
    try:
        parsed = urlsplit(raw)
        host = parsed.hostname or ""
        host.encode("idna")
    except (ValueError, UnicodeError):
        return None
    path = parsed.path
    query = parsed.query
    # Exclude scheme, exact suffixes, host identifiers, search values, and collection metadata.
    return [
        log1p(len(host)),
        host.count("."),
        host.count("-"),
        sum(character.isdigit() for character in host) / max(1, len(host)),
        int("xn--" in host or not host.isascii()),
        int(bool(parsed.username or parsed.password)),
        int(bool(re.fullmatch(r"[\d.]+", host) or ":" in host)),
        log1p(len(path)),
        path.strip("/").count("/") + int(path not in {"", "/"}),
        log1p(path.count("%")),
        log1p(sum(character.isdigit() for character in path)),
        log1p(query.count("&") + int(bool(query))),
        int(bool(parsed.fragment)),
    ]


def read_features(archive, split, grouping):
    features, labels, groups = [], [], []

    def add(record):
        url, phishing, group, _tier = record
        values = vector(url)
        if values is not None:
            features.append(values)
            labels.append(phishing)
            groups.append(group)

    stats = prepare_phishvn(archive, grouping, add, split)
    return np.asarray(features), np.asarray(labels, dtype=bool), groups, stats


def train(archive, grouping, model_file):
    x, y, _, train_stats = read_features(archive, "train", grouping)
    validation, labels, _, validation_stats = read_features(archive, "val", grouping)
    scale = StandardScaler().fit(x)
    classifier = LogisticRegression(C=1.0, max_iter=1000, class_weight="balanced").fit(scale.transform(x), y)
    coefficients = classifier.coef_[0] / scale.scale_
    intercept = float(classifier.intercept_[0] - scale.mean_ @ coefficients)
    scores = sorted((validation @ coefficients + intercept)[~labels])
    thresholds = {}
    for limit in ALERT_BUDGETS:
        allowed = int(limit * len(scores))
        cutoff = scores[len(scores) - allowed - 1]
        threshold = nextafter(float(cutoff), inf)
        thresholds[str(limit)] = threshold
    model = {
        "archiveSha256": PHISHVN_SHA,
        "training": train_stats,
        "validation": validation_stats,
        "trainingRows": len(y),
        "validationRows": len(labels),
        "featureWeights": coefficients.tolist(),
        "intercept": intercept,
        "decisionFunctionThresholds": thresholds,
        "validationFpr": {key: (len(scores) - bisect_right(scores, nextafter(value, -inf))) / len(scores)
                          for key, value in thresholds.items()}
    }
    model_file.write_text(json.dumps(model, sort_keys=True, indent=2) + "\n")


def safe_divide(numerator, denominator):
    return numerator / denominator if denominator else None


def measure(labels, alerts):
    tp = int(np.count_nonzero(alerts & labels))
    fp = int(np.count_nonzero(alerts & ~labels))
    fn = int(np.count_nonzero(~alerts & labels))
    tn = int(np.count_nonzero(~alerts & ~labels))
    return {
        "tp": tp, "fp": fp, "fn": fn, "tn": tn,
        "precision": safe_divide(tp, tp + fp), "recall": safe_divide(tp, tp + fn),
        "f1": safe_divide(2 * tp, 2 * tp + fn + fp), "fpr": safe_divide(fp, fp + tn),
        "fnr": safe_divide(fn, fn + tp), "accuracy": safe_divide(tp + tn, len(labels))
    }


def confidence95(labels, alerts, groups):
    grouped = {}
    for label, alert, group in zip(labels, alerts, groups):
        counts = grouped.setdefault(group, [0, 0, 0, 0])
        index = (0 if alert else 2) if label else (1 if alert else 3)
        counts[index] += 1
    strata = [
        np.asarray([v for v in grouped.values() if (bool(v[0] + v[2]), bool(v[1] + v[3])) == mix])
        for mix in [(True, False), (False, True), (True, True)]
    ]
    rng = np.random.default_rng(20261206)
    sums = np.zeros((2000, 4), dtype=np.int64)
    for stratum in strata:
        if len(stratum):
            indices = rng.integers(len(stratum), size=(len(sums), len(stratum)))
            sums += stratum[indices].sum(axis=1)
    tp, fp, fn, tn = sums.T
    pairs = {
        "precision": (tp, tp + fp), "recall": (tp, tp + fn), "f1": (2 * tp, 2 * tp + fp + fn),
        "fpr": (fp, fp + tn), "fnr": (fn, fn + tp), "accuracy": (tp + tn, tp + fp + fn + tn)
    }
    intervals = {}
    for name, (numerator, denominator) in pairs.items():
        defined = denominator != 0
        intervals[name] = (np.quantile(numerator[defined] / denominator[defined], [0.025, 0.975]).tolist()
                           if defined.any() else None)
    return {"groups": len(grouped), "resamples": len(sums), "seed": 20261206, "intervals": intervals}


def test(archive, grouping, model_file):
    data = model_file.read_bytes()
    model = json.loads(data)
    if model["archiveSha256"] != PHISHVN_SHA:
        raise ValueError("Unexpected training archive")
    features, labels, groups, stats = read_features(archive, "test", grouping)
    weights = np.asarray(model["featureWeights"])
    scores = features @ weights + model["intercept"]
    outcomes = {}
    for key, threshold in model["decisionFunctionThresholds"].items():
        alerts = scores >= threshold
        outcomes[key] = {**measure(labels, alerts), "confidence95": confidence95(labels, alerts, groups)}
    print(json.dumps({
        "frozenModelSha256": hashlib.sha256(data).hexdigest(),
        "testRows": len(labels),
        "data": stats,
        "unassessable": stats.get("phishing", 0) + stats.get("benign", 0) - len(labels),
        "operatingPoints": outcomes
    }, indent=2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=["train", "test"])
    parser.add_argument("archive", type=Path)
    parser.add_argument("model", type=Path)
    args = parser.parse_args()
    with args.archive.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != PHISHVN_SHA:
            raise ValueError("Unexpected archive version")
    with ZipFile(args.archive) as archive:
        action = train if args.stage == "train" else test
        action(archive, make_grouping(), args.model)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Local model study failed. Check the archive, output paths and tool versions.")
