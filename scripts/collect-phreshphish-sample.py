"""Extract URL, label and date from fixed official PhreshPhish test shards only."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys

import pyarrow.parquet as parquet

REVISION = "eca603e0ecd4f698f8d4d226c088659e72681239"
OFFICIAL_DATA = f"https://huggingface.co/datasets/phreshphish/phreshphish/resolve/{REVISION}/data/"
EARLIEST_DATE = "2025-10-01"
PARTITIONS = {
    "original": ((0, 4, 8, 12, 16, 20), "3b155861d52ab6ec9d8209aa4b60ffb4436bc9a1f07f5b6db037e294fe70f3c0"),
    "complementary": ((1, 5, 9, 13, 17), "403f77ef1d2413381e11ad77c39e251d9030b8d29b760681234374a538f30fba"),
}
CONTENT_RANGE = re.compile(rb"^content-range: bytes (\d+)-(\d+)/(\d+)\r$", re.MULTILINE | re.IGNORECASE)


def read_range(url, start, end):
    response = subprocess.check_output(
        ["curl", "-q", "-fsSL", "--max-time", "28", "--retry", "1", "-D", "-",
         "-H", f"Range: bytes={start}-{end}", url],
        stderr=subprocess.DEVNULL
    )
    matches = list(CONTENT_RANGE.finditer(response))
    if len(matches) != 1:
        raise ValueError("Expected one HTTP content range")
    matched = matches[0]
    coordinates = tuple(int(number) for number in matched.groups())
    body = response[response.index(b"\r\n\r\n", matched.end()) + 4:]
    if len(body) != coordinates[1] - coordinates[0] + 1:
        raise ValueError("HTTP content length did not match the range")
    return coordinates, body


class RangeFile(io.RawIOBase):
    def __init__(self, url):
        self.url = url
        coordinates, self.footer = read_range(url, "", 8)
        self.size = coordinates[2]
        if len(self.footer) != 8 or self.footer[-4:] != b"PAR1":
            raise ValueError("Expected a Parquet footer")
        self.position = 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.position

    def seek(self, offset, whence=0):
        self.position = offset + (0, self.position, self.size)[whence]
        return self.position

    def read(self, count=-1):
        start = self.position
        if count == 0 or start >= self.size:
            return b""
        end = min(start + count - 1, self.size - 1) if count >= 0 else self.size - 1
        if start >= self.size - len(self.footer):
            body = self.footer[start - self.size + len(self.footer):end - self.size + len(self.footer) + 1]
        else:
            # Range-specific query keys keep intermediary cache entries distinct.
            url = f"{self.url}?download=true&segment={start}-{end}"
            coordinates, body = read_range(url, start, end)
            if coordinates != (start, end, self.size):
                raise ValueError("Unexpected range returned")
        self.position = end + 1
        return body


def sample_shard(shard):
    name = f"test-{shard:03d}.parquet"
    rows = []
    with RangeFile(OFFICIAL_DATA + name) as remote:
        dataset = parquet.ParquetFile(remote)
        date_index = dataset.schema_arrow.get_field_index("date")
        for i in range(dataset.num_row_groups):
            stats = dataset.metadata.row_group(i).column(date_index).statistics
            if stats and stats.has_min_max and str(stats.max)[:10] < EARLIEST_DATE:
                continue
            table = dataset.read_row_group(i, columns=["url", "label", "date"], use_threads=False)
            for row in table.to_pylist():
                date = str(row["date"])[:10]
                if row["url"] and row["label"] in {"phish", "benign"} and date >= EARLIEST_DATE:
                    rows.append([str(row["url"]), row["label"], date])
    return name, rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path, help="Private destination outside the repository")
    parser.add_argument("--partition", choices=PARTITIONS, default="original")
    args = parser.parse_args()
    if args.output.resolve().is_relative_to(Path(__file__).resolve().parents[1]):
        raise ValueError("Store the private sample outside the repository")
    shards_to_read, expected_sha256 = PARTITIONS[args.partition]
    with ThreadPoolExecutor(max_workers=len(shards_to_read)) as pool:
        shards = list(pool.map(sample_shard, shards_to_read))
    content = b"".join((json.dumps(row, ensure_ascii=True) + "\n").encode()
                       for _, rows in shards for row in rows)
    fingerprint = hashlib.sha256(content).hexdigest()
    if fingerprint != expected_sha256:
        raise ValueError("Extracted sample differs from the pinned release")
    with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as output:
        output.write(content)
    print(json.dumps({"sha256": fingerprint, "shards": {name: len(rows) for name, rows in shards}}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Could not extract the pinned PhreshPhish sample from the official repository")
