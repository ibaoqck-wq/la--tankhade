from collections import Counter
import csv
import io
import json
from pathlib import Path
import stat
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

with patch.object(sys, "path", [str(Path(__file__).resolve().parents[1] / "scripts"), *sys.path]):
    from prepare_link_evaluation import UCI, UCI_SEED, digest_group, fields
    from prepare_link_transfer_uci import Exclusions, lock_cohort, path_template, write_private


def example_domain(prefix, *, holdout=False):
    for number in range(100):
        domain = f"{prefix}-{number}.example"
        fold = int.from_bytes(digest_group(UCI_SEED, domain)[:8], "big") % 5
        if (fold == 0) == holdout:
            return domain
    raise AssertionError("No example domain in the requested fold")


def grouping(host):
    return ".".join(host.split(".")[-2:])


def prepare(records, exclusions, limit=30):
    csv_buffer = io.StringIO()
    writer = csv.writer(csv_buffer)
    writer.writerow(["URL", "label"])
    writer.writerows(records)
    archive_buffer = io.BytesIO()
    with ZipFile(archive_buffer, "w") as archive:
        archive.writestr(UCI, csv_buffer.getvalue())
    with ZipFile(archive_buffer) as archive:
        return lock_cohort(archive, grouping, exclusions, limit)


class UciTransferTests(unittest.TestCase):
    def test_excludes_previous_fold_and_known_domain_address_and_templates(self):
        historical = example_domain("previous", holdout=True)
        template = example_domain("same-style")
        source_family = example_domain("prior-source")
        other = example_domain("template-other")
        positive = example_domain("positive")
        legitimate = example_domain("legitimate")
        exclusions = Exclusions()
        exclusions.add(fields(f"https://login.{source_family}/start"), grouping)
        exclusions.add(fields("https://prior-source.example/review/classroom/calendar/semester/436"), grouping)
        records = [
            (f"https://{historical}/lesson/order/check/material/123", "0"),
            (f"https://sub.{historical}/help", "1"),
            (f"https://{template}/lesson/order/check/material/987", "0"),
            (f"https://login.{source_family}/start", "0"),
            (f"https://other.{source_family}/details", "1"),
            (f"https://{other}/review/classroom/calendar/semester/877", "0"),
            (f"https://{positive}/warning", "0"),
            (f"https://{legitimate}/public", "1"),
        ]
        locked, manifest = prepare(records, exclusions)
        self.assertEqual({fields(row[0])[2] for row in locked}, {legitimate, positive})
        self.assertEqual(manifest["excludedPreviousUciHoldoutGroups"], 1)
        self.assertEqual(manifest["preparation"]["excludedPreviousUciHoldoutRows"], 2)
        self.assertEqual(manifest["preparation"]["previousUciHoldoutTemplateOverlap"], 1)
        self.assertEqual(manifest["preparation"]["knownTemplateOverlap"], 1)
        self.assertEqual(manifest["preparation"]["knownDomainOverlap"], 2)
        self.assertEqual(manifest["preparation"]["knownAddressOverlap"], 1)

    def test_quota_deterministic_by_group_and_conflicts_are_removed(self):
        positive, negative, conflicting = map(example_domain, ("positive", "legitimate", "conflicting"))
        records = [
            (f"https://{positive}/one", "0"),
            (f"https://{positive}/two", "0"),
            (f"https://{positive}:443/one", "0"),
            (f"https://{negative}/one", "1"),
            (f"https://{negative}/two", "1"),
            (f"https://{conflicting}/undetermined", "0"),
            (f"https://{conflicting}:443/undetermined", "1"),
        ]
        first, manifest = prepare(records, Exclusions(), 4)
        self.assertEqual(prepare(list(reversed(records)), Exclusions(), 4)[0], first)
        self.assertEqual(Counter(row[1] for row in first), {True: 2, False: 2})
        self.assertEqual(manifest["selectedGroups"], 2)
        self.assertEqual(manifest["preparation"]["conflictingCanonicalAddresses"], 1)
        self.assertEqual(manifest["preparation"]["canonicalRepeatRows"], 2)
        for label in [True, False]:
            self.assertEqual(len({row[2] for row in first if row[1] == label}), 1)
        self.assertTrue(all(row[3] == "uci-reserved-transfer" for row in first))

    def test_distinctive_template_varies_with_path_but_ignores_generic_paths(self):
        first = path_template("https://one.example/training/resources/reference/108?mode=desk&sort=desc")
        self.assertEqual(first, path_template("https://two.example/training/resources/reference/607?sort=asc&mode="))
        self.assertNotEqual(first, path_template("https://two.example/training/documentation/reference/607?sort=asc&mode="))
        self.assertIsNone(path_template("https://three.example/login"))

    def test_private_rows_are_atomic_exclusive_and_not_world_readable(self):
        with TemporaryDirectory() as directory:
            destination = Path(directory) / "cohort.jsonl"
            records = [["https://private.example/training", False, "fixture-group", "fixture"]]
            write_private(destination, records)
            self.assertEqual(stat.S_IMODE(destination.stat().st_mode), 0o600)
            self.assertEqual(json.loads(destination.read_text()), records[0])
            with self.assertRaises(FileExistsError):
                write_private(destination, [["https://different.example/training", True, "other", "fixture"]])
            self.assertEqual(list(Path(directory).iterdir()), [destination])
            self.assertEqual(json.loads(destination.read_text()), records[0])


if __name__ == "__main__":
    unittest.main()
