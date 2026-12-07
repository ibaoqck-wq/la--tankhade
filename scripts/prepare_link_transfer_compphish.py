"""Export the pinned CompPhish URL and label workbook for private offline evaluation."""

import argparse
from collections import Counter
import ctypes
import ctypes.util
import hashlib
import json
import os
from pathlib import Path
import sys

from openpyxl import load_workbook

from prepare_link_evaluation import digest_group, fields, make_grouping

WORKBOOK_SHA256 = "e6dda6a21d925f8aba36090f295b08e9808a5dfe8dd3276bf8cd82022855f14a"
WORKBOOK_BYTES = 635936
DOWNLOAD = (
    "https://data.mendeley.com/public-files/datasets/fmbs4kp9wz/files/"
    "867c433a-8cf3-459e-bb07-54f0f83fea60/file_downloaded"
)
DATASET_DOI = "10.17632/fmbs4kp9wz.4"
GROUP_SEED = "la-tankhade-compphish-v4-transfer-v1"
EXPECTED = {False: 8154, True: 7204}
REPO = Path(__file__).resolve().parents[1]


def sha256(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def suffix_list_sha1():
    psl = ctypes.CDLL(ctypes.util.find_library("psl"))
    psl.psl_builtin_sha1sum.restype = ctypes.c_char_p
    return psl.psl_builtin_sha1sum().decode("ascii")


class OwnedOutputs:
    def __init__(self, paths):
        self.paths = paths
        self.created = []

    def open(self, path):
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        self.created.append(path)
        return os.fdopen(descriptor, "w", encoding="ascii", newline="\n")

    def __enter__(self):
        if len(set(self.paths)) != len(self.paths):
            raise ValueError("Use distinct private paths outside the checkout")
        if any(path.is_relative_to(REPO) for path in self.paths):
            raise ValueError("Use private paths outside the checkout")
        return self

    def __exit__(self, exception_type, _exception, _traceback):
        if exception_type is not None:
            for path in self.created:
                path.unlink(missing_ok=True)


def export_rows(workbook, output, grouping):
    counts = Counter()
    groups = set()
    ungrouped = 0
    table = load_workbook(workbook, read_only=True, data_only=True, keep_links=False)
    try:
        if len(table.worksheets) != 1:
            raise ValueError("Unexpected workbook structure")
        rows = table.active.iter_rows(values_only=True)
        if next(rows) != ("serial_number", "url", "label"):
            raise ValueError("Unexpected URL mapping schema")
        serials = set()
        for serial, url, label in rows:
            if type(serial) is not int or serial in serials or not isinstance(url, str) or type(label) is not int or label not in (0, 1):
                raise ValueError("Unexpected URL mapping row")
            serials.add(serial)
            phishing = label == 1
            parsed = fields(url)
            if parsed is None:
                # Keep every source row. The common evaluator decides eligibility.
                group = f"unparsed:{serial}"
                ungrouped += 1
            else:
                group = grouping(parsed[2])
            opaque = digest_group(GROUP_SEED, group).hex()
            groups.add(opaque)
            counts[phishing] += 1
            output.write(json.dumps([url, phishing, opaque, "compphish"], ensure_ascii=True, separators=(",", ":")) + "\n")
    finally:
        table.close()
    if counts != EXPECTED:
        raise ValueError("Unexpected source label counts")
    return {
        "rows": sum(counts.values()),
        "labels": {"legitimate": counts[False], "phishing": counts[True]},
        "groupCount": len(groups),
        "rowsWithoutParsedGroup": ungrouped,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workbook", type=Path, required=True, help="Original pinned CompPhish v4 Mapping_File.xlsx")
    parser.add_argument("--output", type=Path, required=True, help="New private JSONL outside the checkout")
    parser.add_argument("--manifest", type=Path, required=True, help="New aggregate-only JSON outside the checkout")
    args = parser.parse_args()
    workbook, output, manifest = (path.resolve() for path in (args.workbook, args.output, args.manifest))
    if workbook.stat().st_size != WORKBOOK_BYTES or sha256(workbook) != WORKBOOK_SHA256:
        raise ValueError("Unexpected workbook fingerprint")

    grouping = make_grouping()
    with OwnedOutputs((output, manifest)) as private:
        with private.open(output) as rows:
            counts = export_rows(workbook, rows, grouping)
        summary = {
            "schemaVersion": 1,
            "dataset": "CompPhish v4 URL mapping",
            "datasetId": "compphish",
            "doi": DATASET_DOI,
            "datasetLicense": "CC-BY-4.0",
            "workbookLocation": DOWNLOAD,
            "workbookSha256": WORKBOOK_SHA256,
            "workbookBytes": WORKBOOK_BYTES,
            "preparationScriptSha256": sha256(Path(__file__)),
            "publicSuffixListSha1": suffix_list_sha1(),
            "groupSeed": GROUP_SEED,
            "cohortSha256": sha256(output),
            "perRowDates": False,
            "asOfList": "not-checked",
            "format": ["url", "phishingBoolean", "opaqueGroup", "source"],
            **counts,
        }
        with private.open(manifest) as log:
            json.dump(summary, log, ensure_ascii=True, sort_keys=True, indent=2)
            log.write("\n")
    print(json.dumps(summary, sort_keys=True, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Workbook errors and rows can contain sensitive URLs. Emit type only.
        sys.exit(f"Could not export the private CompPhish transfer data ({type(error).__name__}).")
