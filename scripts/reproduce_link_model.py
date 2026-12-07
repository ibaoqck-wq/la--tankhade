"""Reproduce the frozen URL experiment as deterministic, non-executable numeric JSON."""

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import pickle
import sys

import numpy as np
from scipy.sparse import issparse
from scipy.special import expit
from sklearn.utils.extmath import safe_sparse_dot
from sklearn.utils.sparsefuncs import inplace_csr_column_scale
from threadpoolctl import threadpool_limits

import study_generalization as study


TRUSTED_LOCAL_PICKLE_SHA = "26badcfa27e73e45784c2d4335cc19486ab7dd0b9d4d72d734ebf5d02c4475d1"
FROZEN_STUDY_SHA = "b4bed601f8590bd52c5881c322eb88dade647cf61697128a51c600fa4550e8b0"
FROZEN_PREPARER_SHA = "8e8bf147d35fab5f70cbec56ad4281a84c227c40df2300d19b999435f105c0fb"
FROZEN_LEGACY_FEATURES_SHA = "99ef079e22a37acb664012cc6381f75b9f1d1f09fbed5b1510a129208f27ffe8"
SELECTED_MODEL = "hashed_shape_logistic"
FEATURE_SET = "shape"
FUNCTIONAL_SHA = "4cabaa1c6aebc33a2efeb14a45e76f223416a1e37b6d2c99fac324d50d347aa5"


def numeric_record(fitted, thresholds):
    scale, classifier = fitted
    if scale.with_mean or list(map(bool, classifier.classes_)) != [False, True]:
        raise ValueError("Unexpected scaling or class convention")
    return {
        "formatVersion": 1, "modelSelection": SELECTED_MODEL, "featureSet": FEATURE_SET,
        "sourceSha256": study.PHISHVN_SHA, "studySha256": FROZEN_STUDY_SHA,
        "scaleHex": [float(value).hex() for value in scale.scale_],
        "coefficientsHex": [float(value).hex() for value in classifier.coef_[0]],
        "interceptHex": float(classifier.intercept_[0]).hex(),
        "probabilityThresholdsHex": {str(key): float(value).hex() for key, value in thresholds.items()}
    }


def canonical_record(record):
    return (json.dumps(record, sort_keys=True, separators=(",", ":"), ensure_ascii=True) + "\n").encode()


class NumericLogit:
    """The same one-layer logistic function with only numeric state."""

    def __init__(self, record):
        if record["formatVersion"] != 1 or record["modelSelection"] != SELECTED_MODEL or record["featureSet"] != FEATURE_SET:
            raise ValueError("Unexpected numeric model format")
        self.scale = np.asarray([float.fromhex(value) for value in record["scaleHex"]])
        self.coefficients = np.asarray([float.fromhex(value) for value in record["coefficientsHex"]]).reshape(1, -1)
        self.intercept = float.fromhex(record["interceptHex"])
        if self.scale.shape != self.coefficients[0].shape or not np.isfinite(self.scale).all() or np.any(self.scale <= 0):
            raise ValueError("Invalid scaling in numeric model")
        if not np.isfinite(self.coefficients).all() or not np.isfinite(self.intercept):
            raise ValueError("Invalid numeric model coefficients")

    def predict_proba(self, values):
        if issparse(values):
            normalized = values.tocsr(copy=True)
            inplace_csr_column_scale(normalized, 1 / self.scale)
        else:
            normalized = np.array(values, copy=True)
            normalized /= self.scale
        score = safe_sparse_dot(normalized, self.coefficients.T, dense_output=True).ravel() + self.intercept
        probability = expit(score)
        return np.column_stack((1 - probability, probability))


def load_numeric_model(filename):
    payload = filename.read_bytes()
    if hashlib.sha256(payload).hexdigest() != FUNCTIONAL_SHA:
        raise ValueError("The numeric state does not match the frozen functional fingerprint")
    record = json.loads(payload)
    model = NumericLogit(record)
    thresholds = {key: float.fromhex(value) for key, value in record["probabilityThresholdsHex"].items()}
    return SELECTED_MODEL, (FEATURE_SET, (None, model), thresholds)


def verify_dependencies(repo):
    paths = {
        "study_generalization.py": FROZEN_STUDY_SHA,
        "study-link-model.py": FROZEN_LEGACY_FEATURES_SHA,
        "prepare_link_evaluation.py": FROZEN_PREPARER_SHA
    }
    if any(study.digest_file(repo / "scripts" / name) != digest for name, digest in paths.items()):
        raise ValueError("The original feature/preparation code changed")


def reproduce(repo, archive):
    verify_dependencies(repo)
    if study.digest_file(archive) != study.PHISHVN_SHA:
        raise ValueError("Unexpected fitting source version")
    prepare, prior = study.import_repo(repo)
    cases, _, exclusions = study.read_dated_phishvn(archive, prepare, prepare.make_grouping())
    fit = [case for case in cases if case.date < study.CAL_START]
    calibration = study.disjoint([case for case in cases if case.date >= study.CAL_START], study.index(fit), exclusions)
    values = study.matrices(fit, prior)[FEATURE_SET]
    calibration_values = study.matrices(calibration, prior)[FEATURE_SET]
    labels = np.asarray([case.phishing for case in fit])
    calibration_labels = np.asarray([case.phishing for case in calibration])
    with threadpool_limits(limits=1):
        fitted = study.fit_logistic(values, labels, study.training_weights(fit), 0.25)
        scores = study.probabilities(fitted, calibration_values)
    thresholds = {str(budget): study.choose_threshold(calibration_labels, scores, budget) for budget in study.FPR_BUDGETS}
    record = numeric_record(fitted, thresholds)
    numeric_scores = NumericLogit(record).predict_proba(calibration_values)[:, 1]
    if not np.array_equal(scores, numeric_scores):
        raise ValueError("Numeric predictor differs from the retrained estimator")
    return record, scores, calibration_values, study.counts_for(fit), study.counts_for(calibration)


def verify_trusted_pickle(filename, record, scores, values):
    # This optional migration proof can deserialize only the single pre-recorded local artifact.
    payload = filename.read_bytes()
    if hashlib.sha256(payload).hexdigest() != TRUSTED_LOCAL_PICKLE_SHA:
        raise ValueError("Refusing to deserialize any other artifact")
    bundle = pickle.loads(gzip.decompress(payload))
    feature_set, fitted, thresholds = bundle["models"][SELECTED_MODEL]
    if feature_set != FEATURE_SET or canonical_record(numeric_record(fitted, thresholds)) != canonical_record(record):
        raise ValueError("Trusted prior and retrained numeric content differ")
    if not np.array_equal(study.probabilities(fitted, values), scores):
        raise ValueError("Trusted prior and retrained probabilities differ")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--phishvn", type=Path, required=True)
    parser.add_argument("--output", type=Path, help="New private JSON file outside the repository")
    parser.add_argument("--trusted-original", type=Path, help="Optional, only the exact known local pickle is accepted")
    args = parser.parse_args()
    record, scores, values, fit, calibration = reproduce(args.repo.resolve(), args.phishvn)
    payload = canonical_record(record)
    fingerprint = hashlib.sha256(payload).hexdigest()
    if fingerprint != FUNCTIONAL_SHA:
        raise ValueError("Retraining did not reproduce the frozen numeric state")
    if args.trusted_original:
        verify_trusted_pickle(args.trusted_original, record, scores, values)
    if args.output:
        if args.output.resolve().is_relative_to(args.repo.resolve()):
            raise ValueError("Store the research model outside the checkout")
        descriptor = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(payload)
    print(json.dumps({
        "functionalSha256": fingerprint, "numericBytes": len(payload), "features": len(record["scaleHex"]),
        "fit": fit, "calibration": calibration, "numericProbabilitiesBitIdentical": True,
        "pinnedTrustedComparisonPerformed": bool(args.trusted_original),
        "thresholds": {key: float.fromhex(value) for key, value in record["probabilityThresholdsHex"].items()}
    }, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.exit(f"Frozen URL model reproduction failed ({type(error).__name__}).")
