"""Passive, two-stage URL lexical study. Uses local archives and emits aggregates only."""

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
import gzip
import hashlib
import importlib.util
import json
from math import inf, log1p, nextafter, sqrt
from pathlib import Path
import pickle
import re
import resource
import subprocess
import sys
import time
from urllib.parse import parse_qsl, unquote, urlsplit
from zipfile import ZipFile

import numpy as np
from scipy.sparse import csr_matrix, hstack
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.feature_extraction.text import HashingVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.preprocessing import StandardScaler


PHISHVN_SHA = "4c610431fd275d8348695653eeacdece861dc7dc65ab09a2068d519247988968"
UCI_SHA = "0a639fd03aea6308c5b1c10c92aa23c2ce1505447a9137271865cd0badc9a59a"
OLD_PHRESH_SHA = "3b155861d52ab6ec9d8209aa4b60ffb4436bc9a1f07f5b6db037e294fe70f3c0"
CAL_START = "2023-01-01"
TEST_START = "2025-10-01"
SEED = 20261207
FPR_BUDGETS = (0.01, 0.05)
TEMPLATE_SEED = b"la-tankhade-path-template-v1\0"
VARIABLE_PATH = re.compile(r"[0-9a-f]{12,}|\d{3,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){2,}-[0-9a-f]{4,12}", re.I)
TOKEN_PATH = re.compile(r"[\w]{3,}")
GROUP_METRICS = ("precision", "recall", "f1", "fpr", "fnr", "accuracy")
SHAPE_HASHER = HashingVectorizer(analyzer="char", ngram_range=(2, 4), n_features=256, alternate_sign=False, lowercase=False)


@dataclass(slots=True)
class Case:
    url: str
    phishing: bool
    date: str
    key: bytes
    group: bytes
    template: bytes | None


def digest_file(filename):
    with filename.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def import_repo(repo):
    sys.path.insert(0, str(repo / "scripts"))
    import prepare_link_evaluation as preparation
    spec = importlib.util.spec_from_file_location("prior_lexical", repo / "scripts/study-link-model.py")
    prior = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(prior)
    return preparation, prior


def signature(raw):
    parts = urlsplit(raw)
    template = VARIABLE_PATH.sub("#", unquote(parts.path).casefold().strip("/"))
    # Root, short generic paths, and generic authentication pages do not establish a shared campaign.
    if len(template) < 24 or len(set(TOKEN_PATH.findall(template))) < 3:
        return None
    keys = sorted(set(name.casefold() for name, _ in parse_qsl(parts.query, keep_blank_values=True)))
    return hashlib.sha256(TEMPLATE_SEED + (template + "?" + "&".join(keys)).encode()).digest()


def make_case(parsed, label, date, grouping):
    url, key, host = parsed
    domain_key = hashlib.sha256(grouping(host).encode()).digest()
    return Case(url, label, date, key, domain_key, signature(url))


def dedup(cases, counts):
    labels = {}
    for item in cases:
        if item.key not in labels:
            labels[item.key] = item.phishing
        elif labels[item.key] != item.phishing:
            labels[item.key] = None
    counts["conflictingAddresses"] += sum(value is None for value in labels.values())
    kept = []
    for item in sorted(cases, key=lambda case: case.date):
        if labels.get(item.key) == item.phishing:
            kept.append(item)
            labels.pop(item.key)
        else:
            counts["duplicatesOrConflictsRemoved"] += 1
    return kept


def read_dated_phishvn(filename, prepare, grouping):
    counts = Counter()
    all_groups, all_templates, all_keys = set(), set(), set()
    eligible = []
    with ZipFile(filename) as archive:
        drop_ids = {row["drop_id"] for row in prepare.read_csv(archive, "data/url_duplicates.csv")}
        for row in prepare.read_csv(archive, "data/dataset_url.csv"):
            if row["label"] not in {"benign", "phishing"} or row["tier"] not in {"gold", "silver"}:
                counts["excludedLabelOrTier"] += 1
                continue
            parsed = prepare.phishvn_fields(row.get("url") or "")
            if parsed is None:
                counts["invalidAddress"] += 1
                continue
            date = prepare.event_date(row.get("collected_at"))
            case = make_case(parsed, row["label"] == "phishing", date or "", grouping)
            all_keys.add(case.key)
            all_groups.add(case.group)
            if case.template is not None:
                all_templates.add(case.template)
            if row["id"] in drop_ids:
                counts["publishedDuplicates"] += 1
            elif not date:
                counts["undated"] += 1
            elif date >= TEST_START:
                counts["afterCalibrationWindow"] += 1
            else:
                eligible.append(case)
    return dedup(eligible, counts), (all_keys, all_groups, all_templates), counts


def rows_phresh(filename, prepare, grouping):
    with filename.open() as source:
        for line in source:
            raw, label, date = json.loads(line)
            if label not in {"phish", "benign"} or date < TEST_START:
                continue
            parsed = prepare.fields(raw)
            if parsed is not None:
                yield make_case(parsed, label == "phish", date, grouping)


def index(cases):
    return ({case.key for case in cases}, {case.group for case in cases},
            {case.template for case in cases if case.template is not None})


def disjoint(cases, known, counts):
    keys, groups, templates = known
    kept = []
    for case in cases:
        if case.key in keys:
            counts["knownAddress"] += 1
        elif case.group in groups:
            counts["knownDomain"] += 1
        elif case.template is not None and case.template in templates:
            counts["knownPathTemplate"] += 1
        else:
            kept.append(case)
    return kept


def counts_for(cases):
    labels = Counter(case.phishing for case in cases)
    dates = [case.date for case in cases]
    return {
        "rows": len(cases), "groups": len({case.group for case in cases}),
        "phishing": labels[True], "legitimate": labels[False],
        "dateRange": [min(dates), max(dates)] if dates else None
    }


def char_shape(text):
    return "".join("L" if c.isascii() and c.isalpha() else "N" if c.isdigit() else
                   "U" if not c.isascii() else c if c in ".-/%_" else "?" for c in text)


def extra_features(raw):
    parsed = urlsplit(raw)
    host = (parsed.hostname or "").casefold().strip(".").removeprefix("www.")
    labels = host.split(".")
    left = ".".join(labels[:-1]) or host
    path = parsed.path.strip("/")
    path_tokens = path.split("/") if path else []
    digit_runs = re.findall(r"\d+", left)
    letters = sum(character.isalpha() for character in left)
    host_features = [
        log1p(len(left)), len(labels), log1p(max(map(len, labels), default=0)),
        sum(c.isdigit() for c in left) / max(1, len(left)), left.count("-"), len(digit_runs),
        log1p(max(map(len, digit_runs), default=0)), len(set(left)) / max(1, len(left)),
        letters / max(1, len(left)), int(any(label.startswith("xn--") for label in labels)),
        int(any(not character.isascii() for character in host)), int("@" in parsed.netloc),
        int(":" in host or bool(re.fullmatch(r"[\d.]+", host))), int(parsed.port not in (None, 80, 443)),
        sum(len(label) < 3 for label in labels[:-1]), int(len(labels) > 3)
    ]
    structural = host_features + [
        log1p(len(path)), len(path_tokens), log1p(max(map(len, path_tokens), default=0)),
        path.count("-"), path.count("_"), path.count("."), path.count("%"),
        sum(character.isdigit() for character in path) / max(1, len(path)),
        log1p(parsed.query.count("&") + int(bool(parsed.query))), int(bool(parsed.fragment))
    ]
    # No literal characters from registrable domains, query names/values, or path tokens are learned.
    shape = "^" + char_shape(left[:256]) + "$|^" + char_shape(path[:256]) + "$"
    return host_features, structural, shape


def matrices(cases, prior):
    host, structural, shape = zip(*(extra_features(case.url) for case in cases))
    x_host = np.asarray(host, dtype=np.float32)
    x_structure = np.asarray(structural, dtype=np.float32)
    return {
        "prior13": np.asarray([prior.vector(case.url) for case in cases], dtype=np.float32),
        "host": x_host,
        "combined": x_structure,
        "shape": hstack((csr_matrix(x_structure), SHAPE_HASHER.transform(shape)), format="csr")
    }


def training_weights(cases):
    domain_sizes = Counter(case.group for case in cases)
    group_weight = np.asarray([1.0 / sqrt(domain_sizes[case.group]) for case in cases])
    y = np.asarray([case.phishing for case in cases])
    # Give the classes equal aggregate fitting weight after down-weighting repeated domains.
    for label in (False, True):
        values = y == label
        group_weight[values] *= (len(y) / 2) / group_weight[values].sum()
    return group_weight


def fit_logistic(values, labels, weights, strength):
    scale = StandardScaler(with_mean=False).fit(values, sample_weight=weights)
    model = LogisticRegression(C=strength, max_iter=1000, random_state=SEED).fit(
        scale.transform(values), labels, sample_weight=weights
    )
    return scale, model


def probabilities(fitted, values):
    scale, model = fitted
    return model.predict_proba(scale.transform(values) if scale is not None else values)[:, 1]


def score_counts(y, alert):
    return np.asarray([
        np.count_nonzero(y & alert), np.count_nonzero(~y & alert),
        np.count_nonzero(y & ~alert), np.count_nonzero(~y & ~alert)
    ], dtype=np.int64)


def metrics(counts):
    tp, fp, fn, tn = np.moveaxis(counts, -1, 0)
    pairs = [(tp, tp + fp), (tp, tp + fn), (2 * tp, 2 * tp + fp + fn), (fp, fp + tn),
             (fn, fn + tp), (tp + tn, tp + fp + fn + tn)]
    return np.stack([np.divide(n, d, out=np.full(np.shape(d), np.nan, dtype=float), where=d != 0)
                     for n, d in pairs], axis=-1)


def summary(counts):
    return {**dict(zip(("tp", "fp", "fn", "tn"), map(int, counts))),
            **{name: float(value) if np.isfinite(value) else None for name, value in zip(GROUP_METRICS, metrics(counts))}}


def choose_threshold(y, scores, fpr):
    negative = np.sort(scores[~y])
    allowed = int(fpr * len(negative))
    return nextafter(float(negative[-allowed - 1]), inf)


def train(args, prepare, prior, grouping):
    start = time.perf_counter()
    cases, _, exclusions = read_dated_phishvn(args.phishvn, prepare, grouping)
    fit = [case for case in cases if case.date < CAL_START]
    calibration = disjoint([case for case in cases if case.date >= CAL_START], index(fit), exclusions)
    x_fit, x_cal = matrices(fit, prior), matrices(calibration, prior)
    y_fit, y_cal = (np.asarray([case.phishing for case in rows]) for rows in (fit, calibration))
    weights = training_weights(fit)

    definitions = {
        "prior13_logistic": ("prior13", lambda: fit_logistic(x_fit["prior13"], y_fit, weights, 1.0)),
        "host_shape_logistic": ("host", lambda: fit_logistic(x_fit["host"], y_fit, weights, 0.5)),
        "combined_structure_logistic": ("combined", lambda: fit_logistic(x_fit["combined"], y_fit, weights, 0.5)),
        "hashed_shape_logistic": ("shape", lambda: fit_logistic(x_fit["shape"], y_fit, weights, 0.25)),
        "combined_shallow_boosted": ("combined", lambda: (None, HistGradientBoostingClassifier(
            max_iter=40, max_leaf_nodes=8, max_depth=3, min_samples_leaf=24, l2_regularization=1.0,
            learning_rate=0.12, random_state=SEED
        ).fit(x_fit["combined"], y_fit, sample_weight=weights)))
    }
    models, report = {}, {}
    for name, (feature_set, create) in definitions.items():
        before_fit = time.perf_counter()
        fitted = create()
        fit_seconds = time.perf_counter() - before_fit
        scores = probabilities(fitted, x_cal[feature_set])
        thresholds = {str(fpr): choose_threshold(y_cal, scores, fpr) for fpr in FPR_BUDGETS}
        models[name] = (feature_set, fitted, thresholds)
        report[name] = {
            "fitSeconds": fit_seconds, "serializedBytesGzip": len(gzip.compress(pickle.dumps(fitted), mtime=0)),
            "rocAuc": roc_auc_score(y_cal, scores), "averagePrecision": average_precision_score(y_cal, scores),
            "calibration": {key: {"threshold": value, **summary(score_counts(y_cal, scores >= value))}
                            for key, value in thresholds.items()}
        }
    challengers = [name for name in models if name != "prior13_logistic"]
    chosen = max(challengers, key=lambda name: (
        report[name]["calibration"]["0.01"]["recall"], report[name]["calibration"]["0.05"]["recall"],
        -report[name]["serializedBytesGzip"]
    ))
    metadata = {
        "scriptSha256": digest_file(Path(__file__)), "phishvnSha256": PHISHVN_SHA, "seed": SEED,
        "fitting": counts_for(fit), "calibration": counts_for(calibration), "exclusions": dict(exclusions),
        "selectedChallenger": chosen, "models": report
    }
    payload = gzip.compress(pickle.dumps({"models": models, "metadata": metadata}), mtime=0)
    with args.model.open("xb") as stream:
        stream.write(payload)
    print(json.dumps({**metadata, "modelSha256": hashlib.sha256(payload).hexdigest(), "bundleBytes": len(payload),
                      "totalSeconds": time.perf_counter() - start, "maxRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss}, indent=2))


def merge_known(target, additions):
    for current, new in zip(target, additions):
        current.update(new)


def add_known_uci(known, filename, prepare, grouping):
    with ZipFile(filename) as archive:
        for row in prepare.read_csv(archive, prepare.UCI):
            parsed = prepare.fields(row.get("URL") or "")
            if parsed is not None:
                case = make_case(parsed, False, "", grouping)
                known[0].add(case.key)
                known[1].add(case.group)
                if case.template is not None:
                    known[2].add(case.template)


def clusters(cases):
    # A shared, non-generic path template can connect multiple registrable domains.
    parents, template_owner = {}, {}

    def find(group):
        parents.setdefault(group, group)
        while parents[group] != group:
            parents[group] = parents[parents[group]]
            group = parents[group]
        return group

    for case in cases:
        if case.template is not None:
            owner = template_owner.setdefault(case.template, case.group)
            parents[find(case.group)] = find(owner)
    return [find(case.group) for case in cases]


def bootstrap(y, outcomes, groups):
    names = list(outcomes)
    group_indices = {group: index for index, group in enumerate(dict.fromkeys(groups))}
    index_array = np.asarray([group_indices[group] for group in groups])
    layer_count = len(outcomes)
    joint = np.zeros((len(group_indices), layer_count, 4), dtype=np.int32)
    for layer, alert in enumerate(outcomes.values()):
        event = np.where(y, np.where(alert, 0, 2), np.where(alert, 1, 3))
        np.add.at(joint[:, layer, :], (index_array, event), 1)
    phishing = (joint[:, 0, 0] + joint[:, 0, 2]) > 0
    legitimate = (joint[:, 0, 1] + joint[:, 0, 3]) > 0
    strata = [joint[(phishing == p) & (legitimate == n)] for p, n in [(True, False), (False, True), (True, True)]]
    rng = np.random.default_rng(SEED)
    sampled = np.zeros((2000, layer_count, 4), dtype=np.int64)
    for stratum in strata:
        if len(stratum):
            flat = stratum.reshape(len(stratum), layer_count * 4)
            for offset in range(0, len(sampled), 100):
                weights = rng.multinomial(len(stratum), np.full(len(stratum), 1 / len(stratum)), size=100)
                sampled[offset:offset + 100] += (weights @ flat).reshape(100, layer_count, 4)
    rates = metrics(sampled)

    def intervals(array):
        return {key: np.quantile(column[np.isfinite(column)], [0.025, 0.975]).tolist()
                if np.isfinite(column).any() else None for key, column in zip(GROUP_METRICS, array.T)}

    confidence = {name: intervals(rates[:, i]) for i, name in enumerate(names)}
    differences = {}
    for name in names:
        if name.startswith("prior13_logistic") or "@" not in name:
            continue
        baseline = "prior13_logistic@" + name.rsplit("@", 1)[1]
        differences[name] = intervals(rates[:, names.index(name)] - rates[:, names.index(baseline)])
    return {"groups": len(group_indices), "resamples": len(sampled), "seed": SEED,
            "intervals": confidence, "pairedDeltaVsPrior13": differences}


SCANNER_REPLAY = """
const fs = require('node:fs');
const { fromCommit } = require(process.argv[1]);
const { inspectUrl } = fromCommit(process.argv[2]);
const data = JSON.parse(fs.readFileSync(0, 'utf8'));
const alerts = data.map((url) => {
  const result = inspectUrl(url);
  return Boolean(result.suspiciousFormat || (result.valid &&
    (result.riskLevel ? ['medium', 'high'].includes(result.riskLevel) : result.riskScore >= 30)));
});
process.stdout.write(JSON.stringify(alerts));
"""


def previous_scanner(cases, repo, commit):
    result = subprocess.run(
        ["node", "-e", SCANNER_REPLAY, str(repo / "scripts/evaluate-links.cjs"), commit],
        input=json.dumps([case.url for case in cases]), text=True, capture_output=True, check=True, timeout=160
    )
    return np.asarray(json.loads(result.stdout), dtype=bool)


def test(args, prepare, prior, grouping):
    start = time.perf_counter()
    payload = args.model.read_bytes()
    if hashlib.sha256(payload).hexdigest() != args.model_sha:
        raise ValueError("The locally generated model does not match the pre-evaluation fingerprint")
    bundle = pickle.loads(gzip.decompress(payload))
    if bundle["metadata"]["scriptSha256"] != digest_file(Path(__file__)):
        raise ValueError("The evaluator changed after calibration")
    if digest_file(args.fresh) != args.fresh_sha or digest_file(args.old_phresh) != OLD_PHRESH_SHA or digest_file(args.uci) != UCI_SHA:
        raise ValueError("Unexpected source version")
    _, known, _ = read_dated_phishvn(args.phishvn, prepare, grouping)
    merge_known(known, index(rows_phresh(args.old_phresh, prepare, grouping)))
    add_known_uci(known, args.uci, prepare, grouping)
    counts = Counter()
    parsed = list(rows_phresh(args.fresh, prepare, grouping))
    unique = dedup(parsed, counts)
    final = disjoint(unique, known, counts)
    y = np.asarray([case.phishing for case in final])
    timing = time.perf_counter()
    x = matrices(final, prior)
    extraction_seconds = time.perf_counter() - timing
    outcomes, layers = {}, {}
    for name, (feature_set, model, thresholds) in bundle["models"].items():
        timing = time.perf_counter()
        scores = probabilities(model, x[feature_set])
        elapsed = time.perf_counter() - timing
        layers[name] = {"predictionSeconds": elapsed, "microsecondsPerUrlBatch": elapsed * 1e6 / len(y),
                        "rocAuc": roc_auc_score(y, scores), "averagePrecision": average_precision_score(y, scores)}
        for budget, threshold in thresholds.items():
            outcomes[f"{name}@{budget}"] = scores >= threshold
    outcomes[f"scanner_{args.previous}"] = previous_scanner(final, args.repo, args.previous)
    summary_report = {key: summary(score_counts(y, alert)) for key, alert in outcomes.items()}
    confidence = bootstrap(y, outcomes, clusters(final))
    print(json.dumps({
        "frozen": bundle["metadata"], "modelSha256": args.model_sha,
        "freshSha256": args.fresh_sha, "historicalPhreshSha256": OLD_PHRESH_SHA, "uciSha256": UCI_SHA,
        "sources": {"freshParsed": counts_for(parsed), "freshAfterCanonicalDedup": counts_for(unique),
                    "final": counts_for(final), "exclusions": dict(counts),
                    "knownAddressKeys": len(known[0]), "knownDomainGroups": len(known[1]), "knownPathTemplates": len(known[2])},
        "evaluation": summary_report, "confidence95": confidence, "layers": layers,
        "resources": {"extractionSeconds": extraction_seconds, "bundleBytes": len(payload),
                      "totalSeconds": time.perf_counter() - start,
                      "maxRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss}
    }, indent=2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=["train", "test"])
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--phishvn", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--model-sha")
    parser.add_argument("--old-phresh", type=Path)
    parser.add_argument("--fresh", type=Path)
    parser.add_argument("--fresh-sha")
    parser.add_argument("--uci", type=Path)
    parser.add_argument("--previous", default="a5c56f3")
    args = parser.parse_args()
    if digest_file(args.phishvn) != PHISHVN_SHA:
        raise ValueError("Unexpected fitting source version")
    prepare, prior = import_repo(args.repo)
    impact = train if args.stage == "train" else test
    impact(args, prepare, prior, prepare.make_grouping())


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Third-party parsing errors can contain URL text. Never print error payloads or raw rows.
        sys.exit(f"Offline URL model study failed ({type(error).__name__}).")
