"""Extract only the pinned URL-label CSV from a local official Zenodo archive."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
from zipfile import ZipFile

MEMBER = "Phishing dataset/url/merged_features_final.csv"
CSV_SIZE = 6779081
CSV_CRC32 = 0x7a96c403
CSV_SHA256 = "83bca273fd7f3a778d3c83f0cba2085998231c258081c37253f9f2f56adf06ac"


def extract_csv(filename):
    with ZipFile(filename) as archive:
        member = archive.getinfo(MEMBER)
        if member.file_size != CSV_SIZE or member.CRC != CSV_CRC32:
            raise ValueError("Unexpected publisher CSV metadata")
        with archive.open(member) as source:
            csv = source.read(CSV_SIZE + 1)
    if len(csv) != CSV_SIZE or hashlib.sha256(csv).hexdigest() != CSV_SHA256:
        raise ValueError("The CSV differs from the pinned source")
    return csv


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Phishing dataset V2.0.zip from DOI 10.5281/zenodo.23477065")
    parser.add_argument("output", type=Path, help="Private destination outside the repository")
    args = parser.parse_args()
    if args.output.resolve().is_relative_to(Path(__file__).resolve().parents[1]):
        raise ValueError("Keep the source data outside the checkout")
    csv = extract_csv(args.archive)
    descriptor = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "wb") as output:
        output.write(csv)
    print(json.dumps({"source": "10.5281/zenodo.23477065", "sha256": CSV_SHA256, "bytes": CSV_SIZE}))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.exit(f"Pinned Zenodo CSV extraction failed ({type(error).__name__}).")
