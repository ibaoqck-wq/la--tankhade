"""Compare local message baselines and fixed lightweight classifiers without deploying a model."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import time
import unicodedata

import numpy as np
import sklearn
from scipy.sparse import csr_matrix, hstack
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, confusion_matrix

ROOT = Path(__file__).resolve().parent.parent
CORPUS = ROOT / "data/fraud-benchmark.json"
ALERT_CUTOFF = 0.5
POSITIVE = {"fraud", "suspicious"}
ORDINARY = {"ordinary", "benign", "legitimate"}
RULES_REVISION = "8e400cb4d9200156aec499a5c0e2f0dd92d4c277"


def read_corpus(path, expected_digest=None):
    content = path.read_bytes()
    digest = sha256(content).hexdigest()
    if expected_digest and digest != expected_digest:
        raise ValueError("frozen corpus digest did not match")
    document = json.loads(content)
    rows = document.get("items") or document.get("cases")
    if not isinstance(rows, list) or not rows:
        raise ValueError("missing corpus items")
    for row in rows:
        if (not isinstance(row.get("text"), str) or not 1 <= len(row["text"]) <= 8000
                or row.get("label") not in POSITIVE | ORDINARY):
            raise ValueError("invalid corpus item")
    return rows, digest


def normalized(text):
    result = unicodedata.normalize("NFKC", text).casefold()
    result = re.sub(r"[\u0640\u064b-\u065f\u0670]", "", result)
    result = result.translate(str.maketrans("أإآى", "اااي"))
    return " ".join(result.split())


def local_result(texts):
    executable = """
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const vm = require('node:vm');
const source = execFileSync('git', ['show', process.argv[1] + ':fraud-analyzer.js'], {encoding: 'utf8'});
const analyzer = vm.runInNewContext(source + '\\nFraudAnalyzer.analyzeMessage', {URL});
const inspector = require('./link-scanner.js').inspectUrl;
const texts = JSON.parse(fs.readFileSync(0, 'utf8'));
const values = texts.map((text) => {
  const result = analyzer(text, {inspectLink: inspector});
  return [result.score ?? 0, result.level === 'medium' || result.level === 'high',
          result.indicators?.length ?? 0, result.valid === true];
});
process.stdout.write(JSON.stringify(values));
"""
    code = subprocess.run(["node", "-e", executable, RULES_REVISION], cwd=ROOT,
                          input=json.dumps(texts), text=True, capture_output=True, timeout=45, check=True)
    return np.array(json.loads(code.stdout), dtype=float)


def divide(numerator, denominator):
    return float(numerator / denominator) if denominator else None


def report(labels, predictions, scores):
    tn, fp, fn, tp = confusion_matrix(labels, predictions, labels=[0, 1]).ravel()
    return {**dict(zip(("tp", "fp", "tn", "fn"), (int(tp), int(fp), int(tn), int(fn)))),
            "recall": divide(tp, tp + fn), "precision": divide(tp, tp + fp),
            "f1": divide(2 * tp, 2 * tp + fp + fn), "fpr": divide(fp, fp + tn),
            "fnr": divide(fn, fn + tp), "averagePrecision": float(average_precision_score(labels, scores))}


def rule_features(results):
    return csr_matrix(np.column_stack((results[:, 0] / 100, results[:, 1], np.minimum(results[:, 2], 10) / 10)))


def study(blind=None, expected_digest=None):
    known, training_hash = read_corpus(CORPUS)
    train = [item for item in known if item.get("split") == "development"]
    validation = [item for item in known if item.get("split") == "heldout"]
    named = {"validation": (validation, training_hash)}
    if blind:
        blind_rows, digest = read_corpus(blind, expected_digest)
        normalized_known = {normalized(row["text"]) for row in known}
        unique = {normalized(row["text"]) for row in blind_rows}
        if len(unique) != len(blind_rows) or not unique.isdisjoint(normalized_known):
            raise ValueError("frozen blind dataset overlaps with development or has duplicates")
        named["blind"] = (blind_rows, digest)

    train_text = [row["text"] for row in train]
    train_rules = local_result(train_text)
    train_labels = np.array([row["label"] in POSITIVE for row in train])
    char = TfidfVectorizer(preprocessor=normalized, analyzer="char", ngram_range=(3, 5), max_features=20_000)
    words = TfidfVectorizer(preprocessor=normalized, analyzer="word", ngram_range=(1, 2), max_features=12_000)
    char_train = char.fit_transform(train_text)
    word_train = words.fit_transform(train_text)
    combined = hstack([char_train, word_train], format="csr")
    variants = {
        "character": LogisticRegression(C=1.0, solver="liblinear", random_state=16).fit(char_train, train_labels),
        "character-word": LogisticRegression(C=1.0, solver="liblinear", random_state=16).fit(combined, train_labels),
        "character-word-rules": LogisticRegression(C=1.0, solver="liblinear", random_state=16)
            .fit(hstack([combined, rule_features(train_rules)], format="csr"), train_labels)
    }

    checks = {}
    for name, (rows, digest) in named.items():
        texts = [row["text"] for row in rows]
        labels = np.array([row["label"] in POSITIVE for row in rows])
        rules = local_result(texts)
        measured_at = time.perf_counter()
        chars = char.transform(texts)
        combined_text = hstack([chars, words.transform(texts)], format="csr")
        matrices = {"character": chars, "character-word": combined_text,
                    "character-word-rules": hstack([combined_text, rule_features(rules)], format="csr")}
        methods = {"local-rules": report(labels, rules[:, 1], rules[:, 0])}
        for method, model in variants.items():
            estimates = model.predict_proba(matrices[method])[:, 1]
            methods[method] = report(labels, estimates >= ALERT_CUTOFF, estimates)
        checks[name] = {"examples": len(rows), "positive": int(sum(labels)), "sourceSha256": digest,
                        "parseAbstentions": int(sum(rules[:, 3] == 0)), "methods": methods,
                        "allResearchTransformsAndScoresMsPerExample": (time.perf_counter() - measured_at) * 1000 / len(rows)}
    return {
        "developmentExamples": len(train), "developmentSourceSha256": training_hash, "scikitLearn": sklearn.__version__,
        "methodSha256": sha256(Path(__file__).read_bytes()).hexdigest(), "baselineRevision": RULES_REVISION,
        "fixedAlertCutoff": ALERT_CUTOFF, "dimensions": {"character": len(char.vocabulary_), "word": len(words.vocabulary_)},
        "cohorts": checks
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--blind", type=Path)
    parser.add_argument("--blind-sha256")
    args = parser.parse_args()
    if bool(args.blind) != bool(args.blind_sha256):
        parser.error("provide both the sealed blind corpus and its preregistered digest")
    print(json.dumps(study(args.blind, args.blind_sha256), indent=2))


if __name__ == "__main__":
    main()
