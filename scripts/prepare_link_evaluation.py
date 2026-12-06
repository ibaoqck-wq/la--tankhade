"""Yield passive benchmark records only to a local evaluator pipe."""

import argparse
from collections import Counter
import csv
import ctypes
import ctypes.util
from datetime import datetime
from functools import lru_cache
import hashlib
import io
import ipaddress
import json
import re
import sys
from urllib.parse import urlsplit
from zipfile import ZipFile

UCI = "PhiUSIIL_Phishing_URL_Dataset.csv"
UCI_SEED = "la-tankhade-uci-967-v1"
DATE_PREFIX = re.compile(r"\d{4}-\d{2}-\d{2}")


def read_csv(archive, member):
    with archive.open(member) as source:
        yield from csv.DictReader(io.TextIOWrapper(source, encoding="utf-8-sig", newline=""))


def fields(raw):
    text = raw.strip()
    if not text or len(text) > 8192:
        return None
    try:
        url = urlsplit(text)
        if url.scheme not in {"http", "https"} or not url.hostname:
            return None
        hostname = url.hostname.rstrip(".").encode("idna").decode("ascii").lower()
        port = str(url.port or (443 if url.scheme == "https" else 80))
    except (ValueError, UnicodeError):
        return None
    if not hostname or any(char.isspace() for char in hostname):
        return None
    userinfo = url.netloc.rpartition("@")[0]
    canonical = "\0".join((url.scheme, userinfo, hostname, port, url.path or "/", url.query))
    return text, hashlib.sha256(canonical.encode()).digest(), hostname


def make_grouping():
    name = ctypes.util.find_library("psl")
    if not name:
        raise RuntimeError("The system libpsl is required")
    library = ctypes.CDLL(name)
    library.psl_builtin.restype = ctypes.c_void_p
    library.psl_registrable_domain.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    library.psl_registrable_domain.restype = ctypes.c_char_p
    context = library.psl_builtin()

    @lru_cache(maxsize=75000)
    def group(hostname):
        try:
            ip = ipaddress.ip_address(hostname)
            return str(ipaddress.ip_network((ip, 24 if ip.version == 4 else 48), strict=False))
        except ValueError:
            registered = library.psl_registrable_domain(context, hostname.encode("ascii"))
            return registered.decode("ascii") if registered else hostname

    return group


def digest_group(seed, group):
    return hashlib.sha256(f"{seed}\0{group}".encode()).digest()


def prepare_uci(archive, grouping, emit):
    labels = {}
    stats = Counter()
    partitions = {"reserved": set(), "holdout": set()}

    for row in read_csv(archive, UCI):
        raw, label = row.get("URL"), row.get("label")
        stats["sourceRows"] += 1
        if not isinstance(raw, str) or label not in {"0", "1"}:
            stats["invalidRows"] += 1
            continue
        stats["sourcePhishing" if label == "0" else "sourceLegitimate"] += 1
        parsed = fields(raw)
        if parsed is None:
            stats["invalidAddressRows"] += 1
            continue
        key = parsed[1]
        if key in labels:
            stats["canonicalRepeatRows"] += 1
            if labels[key] != label:
                labels[key] = None
        else:
            labels[key] = label

    stats["conflictingCanonicalAddresses"] = sum(label is None for label in labels.values())
    for row in read_csv(archive, UCI):
        raw, label = row.get("URL"), row.get("label")
        if not isinstance(raw, str) or label not in {"0", "1"}:
            continue
        parsed = fields(raw)
        if not parsed or labels.get(parsed[1]) != label:
            continue
        url, key, hostname = parsed
        del labels[key]
        group = digest_group(UCI_SEED, grouping(hostname))
        partition = "holdout" if int.from_bytes(group[:8], "big") % 5 == 0 else "reserved"
        stats[partition] += 1
        partitions[partition].add(group)
        if partition == "holdout":
            emit([url, label == "0", group.hex(), "historical"])
    return {**stats, **{name + "Groups": len(groups) for name, groups in partitions.items()}}


def phishvn_fields(raw):
    # The dataset strips schemes asymmetrically by source. Give both labels the same form.
    relative = re.sub(r"^(?:https?:)?//", "", raw.strip(), count=1, flags=re.IGNORECASE)
    return fields("https://" + relative)


def event_date(value):
    iso = DATE_PREFIX.match(value or "")
    if iso:
        return iso[0]
    try:
        return datetime.strptime(value or "", "%d/%m/%Y").date().isoformat()
    except ValueError:
        return None


def prepare_phishvn(archive, grouping, emit, split):
    discarded = {row["drop_id"] for row in read_csv(archive, "data/url_duplicates.csv")}
    stats = Counter()
    target = list(read_csv(archive, f"data/splits/url_{split}.csv"))
    other = set()
    # Recompute site boundaries across the provided splits to guard against overlaps
    # when the local suffix list or IP grouping differs from the author's.
    earlier_splits = {"train": (), "val": ("train",), "test": ("train", "val")}
    for name in earlier_splits[split]:
        for row in read_csv(archive, f"data/splits/url_{name}.csv"):
            parsed = phishvn_fields(row.get("url") or "")
            if parsed:
                other.add(grouping(parsed[2]))

    group_ids = set()
    dates_by_label = {"benign": [], "phishing": []}
    scrape_dates = []
    seen = set()
    for row in target:
        stats["sourceRows"] += 1
        if row["label"] not in dates_by_label or row["tier"] not in {"gold", "silver"}:
            stats["excludedLabelOrTier"] += 1
            continue
        if row["id"] in discarded:
            stats["publishedRepeatRows"] += 1
            continue
        parsed = phishvn_fields(row.get("url") or "")
        if not parsed:
            stats["invalidAddressRows"] += 1
            continue
        url, key, hostname = parsed
        group = grouping(hostname)
        if group in other:
            stats["earlierSplitDomainOverlap"] += 1
            continue
        if key in seen:
            stats["canonicalRepeatRows"] += 1
            continue
        seen.add(key)
        group_ids.add(group)
        date = event_date(row.get("collected_at"))
        if date:
            dates_by_label[row["label"]].append(date)
        else:
            stats["undatedRows"] += 1
        scraped = event_date(row.get("scraped_at"))
        if scraped:
            scrape_dates.append(scraped)
        stats[row["label"]] += 1
        emit([url, row["label"] == "phishing", digest_group("phishvn-v3.1.1", group).hex(), row["tier"]])
    return {
        **stats, "groups": len(group_ids), "partition": split,
        "eventDateRange": {name: [min(dates), max(dates)] for name, dates in dates_by_label.items() if dates},
        "scrapeDateRange": [min(scrape_dates), max(scrape_dates)] if scrape_dates else None
    }


def prepare_phreshphish(filename, grouping, emit):
    samples = {}
    stats = Counter()
    with open(filename, encoding="ascii") as source:
        for line in source:
            raw, label, date = json.loads(line)
            stats["sourceRows"] += 1
            parsed = fields(raw)
            if not parsed:
                stats["invalidAddressRows"] += 1
                continue
            key = parsed[1]
            if key not in samples:
                samples[key] = (label, date, parsed)
                continue
            stats["canonicalRepeatRows"] += 1
            if samples[key] and samples[key][0] != label:
                samples[key] = None
    stats["conflictingCanonicalAddresses"] = sum(sample is None for sample in samples.values())
    groups = set()
    dated = {"phish": [], "benign": []}
    for sample in samples.values():
        if sample is None:
            continue
        label, date, (url, _, host) = sample
        group = digest_group("phreshphish-test-q4-v1", grouping(host)).hex()
        groups.add(group)
        stats["phishing" if label == "phish" else "benign"] += 1
        dated[label].append(date)
        emit([url, label == "phish", group, date[:7]])
    return {
        **stats, "groups": len(groups),
        "collectionDateRange": {label: [min(dates), max(dates)] for label, dates in dated.items() if dates}
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", choices=["uci", "phishvn", "phreshphish"])
    parser.add_argument("archive")
    args = parser.parse_args()
    if sys.stdout.isatty():
        sys.exit("Run the aggregate evaluator instead of printing URL rows")

    def emit(value):
        print(json.dumps(value, ensure_ascii=True, separators=(",", ":")))

    grouping = make_grouping()
    if args.source == "phreshphish":
        stats = prepare_phreshphish(args.archive, grouping, emit)
    else:
        with ZipFile(args.archive) as archive:
            stats = (prepare_uci(archive, grouping, emit) if args.source == "uci"
                     else prepare_phishvn(archive, grouping, emit, "test"))
    emit({"preparation": stats})


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Invalid benchmark archive or missing libpsl")
