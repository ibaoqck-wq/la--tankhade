"""Prepare a private, previously reserved PhiUSIIL URL transfer set offline."""

import argparse
from collections import Counter, defaultdict
import ctypes
import ctypes.util
from dataclasses import dataclass, field
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
from urllib.parse import parse_qsl, unquote, urlsplit
from zipfile import ZipFile

from prepare_link_evaluation import UCI, UCI_SEED, digest_group, fields, make_grouping, phishvn_fields, read_csv

UCI_SHA = "0a639fd03aea6308c5b1c10c92aa23c2ce1505447a9137271865cd0badc9a59a"
PHISHVN_SHA = "4c610431fd275d8348695653eeacdece861dc7dc65ab09a2068d519247988968"
TRANSFER_SEED = "la-tankhade-uci-967-reserved-transfer-v1"
MAX_ROWS = 30_000
REPO = Path(__file__).resolve().parents[1]
LABELS = {True: "phishing", False: "legitimate"}
VARIABLE_PATH = re.compile(r"[0-9a-f]{12,}|\d{3,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){2,}-[0-9a-f]{4,12}", re.I)
TOKEN_PATH = re.compile(r"[\w]{3,}")


def file_sha(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def suffix_list_sha1():
    library = ctypes.CDLL(ctypes.util.find_library("psl"))
    library.psl_builtin_sha1sum.restype = ctypes.c_char_p
    return library.psl_builtin_sha1sum().decode("ascii")


def path_template(raw):
    """Match the earlier study's distinctive template definition, without ML dependencies."""
    url = urlsplit(raw)
    template = VARIABLE_PATH.sub("#", unquote(url.path).casefold().strip("/"))
    if len(template) < 24 or len(set(TOKEN_PATH.findall(template))) < 3:
        return None
    keys = sorted({name.casefold() for name, _ in parse_qsl(url.query, keep_blank_values=True)})
    value = "?" + "&".join(keys)
    return hashlib.sha256(b"la-tankhade-path-template-v1\0" + (template + value).encode()).digest()


@dataclass
class Exclusions:
    addresses: set = field(default_factory=set)
    groups: set = field(default_factory=set)
    templates: set = field(default_factory=set)

    def add(self, parsed, grouping):
        url, key, host = parsed
        self.addresses.add(key)
        self.groups.add(digest_group(TRANSFER_SEED, grouping(host)))
        template = path_template(url)
        if template is not None:
            self.templates.add(template)


def load_exclusions(phishvn, phresh_sources, grouping):
    keep_out = Exclusions()
    sources = []
    with ZipFile(phishvn) as archive:
        count = 0
        for row in read_csv(archive, "data/dataset_url.csv"):
            parsed = phishvn_fields(row.get("url") or "")
            if parsed is not None:
                keep_out.add(parsed, grouping)
                count += 1
        sources.append({"kind": "PhishVN all parseable URL rows", "sha256": PHISHVN_SHA, "indexedRows": count})

    for path in sorted(set(phresh_sources)):
        count = 0
        with path.open(encoding="ascii") as stream:
            for line in stream:
                url, label, _date = json.loads(line)
                if not isinstance(url, str) or label not in {"phish", "benign"}:
                    raise ValueError("Invalid exclusion row")
                parsed = fields(url)
                if parsed is not None:
                    keep_out.add(parsed, grouping)
                    count += 1
        sources.append({"kind": "Previously selected PhreshPhish", "sha256": file_sha(path), "indexedRows": count})
    return keep_out, sorted(sources, key=lambda source: (source["kind"], source["sha256"]))


def lock_cohort(archive, grouping, exclusions, limit):
    """Freeze group selection before any model scores are available."""
    stats = Counter()
    unique = {}
    for record in read_csv(archive, UCI):
        stats["sourceRows"] += 1
        raw, label = record.get("URL"), record.get("label")
        if not isinstance(raw, str) or label not in {"0", "1"}:
            stats["excludedUnlabeled"] += 1
            continue
        parsed = fields(raw)
        if parsed is None:
            stats["excludedUnassessable"] += 1
            continue
        url, key, host = parsed
        phishing = label == "0"
        duplicate = unique.get(key)
        if key in unique:
            stats["canonicalRepeatRows"] += 1
            if duplicate is None:
                continue
            if duplicate[1] != phishing:
                unique[key] = None
                stats["conflictingCanonicalAddresses"] += 1
                continue
            if duplicate[0] <= url:
                continue
        unique[key] = (url, phishing, host)

    rows_by_group = defaultdict(list)
    published_groups = set()
    published_templates = set()
    reserved = []
    for key, candidate in unique.items():
        if candidate is None:
            continue
        url, phishing, host = candidate
        domain = grouping(host)
        old_group = digest_group(UCI_SEED, domain)
        if int.from_bytes(old_group[:8], "big") % 5 == 0:
            stats["excludedPreviousUciHoldoutRows"] += 1
            published_groups.add(old_group)
            template = path_template(url)
            if template is not None:
                published_templates.add(template)
            continue
        group = digest_group(TRANSFER_SEED, domain)
        reserved.append((key, url, phishing, group))
    stats["reservedRows"] = len(reserved)

    for key, url, phishing, group in reserved:
        reused_address = key in exclusions.addresses
        reused_domain = group in exclusions.groups
        template = path_template(url)
        reused_template = template in exclusions.templates
        reused_published_template = template in published_templates
        if reused_address or reused_domain or reused_template or reused_published_template:
            stats["excludedKnownRows"] += 1
            stats["knownAddressOverlap"] += reused_address
            stats["knownDomainOverlap"] += reused_domain
            stats["knownTemplateOverlap"] += reused_template
            stats["previousUciHoldoutTemplateOverlap"] += reused_published_template
            continue
        rows_by_group[group].append((key, url, phishing))

    quota = limit // 2
    chosen = []
    counts = Counter({True: 0, False: 0})
    available = Counter({True: 0, False: 0})
    selected_groups = 0
    for group, rows in sorted(rows_by_group.items()):
        group_counts = Counter(phishing for _, _, phishing in rows)
        available.update(group_counts)
        if any(counts[label] + quantity > quota for label, quantity in group_counts.items()):
            continue
        counts.update(group_counts)
        selected_groups += 1
        chosen.extend([url, phishing, group.hex(), "uci-reserved-transfer"] for _, url, phishing in sorted(rows))
    if not all(counts.values()):
        raise ValueError("Cannot form a transfer cohort with both labels")
    return chosen, {
        "preparation": dict(stats),
        "excludedPreviousUciHoldoutGroups": len(published_groups),
        "availableGroups": len(rows_by_group),
        "availableByLabel": {LABELS[label]: quantity for label, quantity in available.items()},
        "selectedGroups": selected_groups,
        "selectedRows": len(chosen),
        "selectedByLabel": {LABELS[label]: quantity for label, quantity in counts.items()},
    }


def write_private(path, rows):
    with NamedTemporaryFile(mode="w", encoding="ascii", dir=path.parent, delete=False) as stream:
        pending = Path(stream.name)
        try:
            for row in rows:
                stream.write(json.dumps(row, ensure_ascii=True, sort_keys=isinstance(row, dict), separators=(",", ":")) + "\n")
            stream.close()
            os.link(pending, path)
        finally:
            pending.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True, help="Pinned official PhiUSIIL ZIP")
    parser.add_argument("--exclude-phishvn", type=Path, required=True, help="Pinned official PhishVN ZIP")
    parser.add_argument("--exclude-phresh", type=Path, action="append", required=True, help="Prior local PhreshPhish JSONL (repeatable)")
    parser.add_argument("--output", type=Path, required=True, help="A new private JSONL file outside the repository")
    parser.add_argument("--manifest", type=Path, required=True, help="A new aggregate-only JSON file outside the repository")
    parser.add_argument("--limit", type=int, default=MAX_ROWS, help="Maximum cohort size, including both labels")
    args = parser.parse_args()
    if not 2 <= args.limit <= MAX_ROWS:
        raise ValueError("Use a limit from 2 to 30,000")
    output, manifest_file = args.output.resolve(), args.manifest.resolve()
    if output == manifest_file or any(path.is_relative_to(REPO) or path.exists() for path in (output, manifest_file)):
        raise ValueError("Use distinct new scratch files outside the checkout")
    if file_sha(args.archive) != UCI_SHA or file_sha(args.exclude_phishvn) != PHISHVN_SHA:
        raise ValueError("Unexpected archive fingerprint")

    grouping = make_grouping()
    known, excluded_sources = load_exclusions(args.exclude_phishvn, args.exclude_phresh, grouping)
    with ZipFile(args.archive) as archive:
        rows, summary = lock_cohort(archive, grouping, known, args.limit)
    written = []
    try:
        write_private(output, rows)
        written.append(output)
        manifest = {
            "schemaVersion": 1,
            "dataset": "PhiUSIIL Phishing URL Dataset",
            "publisher": "UCI Machine Learning Repository",
            "doi": "10.24432/C5VQ6X",
            "license": "CC-BY-4.0",
            "archiveSha256": UCI_SHA,
            "preparationScriptSha256": file_sha(Path(__file__)),
            "publicSuffixListSha1": suffix_list_sha1(),
            "previousHoldoutFold": 0,
            "previousHoldoutFoldCount": 5,
            "selectionSeed": TRANSFER_SEED,
            "maximumRows": args.limit,
            "knownAddressKeys": len(known.addresses),
            "knownDomainGroups": len(known.groups),
            "knownPathTemplates": len(known.templates),
            "exclusionSources": excluded_sources,
            "cohortSha256": file_sha(output),
            **summary,
        }
        write_private(manifest_file, [manifest])
        written.append(manifest_file)
    except Exception:
        for path in written:
            path.unlink()
        raise
    print(json.dumps(manifest, sort_keys=True, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.exit(f"Could not prepare the offline UCI transfer cohort ({type(error).__name__}).")
