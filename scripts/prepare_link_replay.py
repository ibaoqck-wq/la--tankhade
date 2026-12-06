"""Pipe time-stamped, offline URL observations to the aggregate layer replay."""

from collections import Counter
import json
import sys
from zipfile import ZipFile

from prepare_link_evaluation import digest_group, event_date, fields, make_grouping, phishvn_fields, read_csv

PHISHVN_CUTOFF = "2024-01-01"
PHRESHPHISH_CUTOFF = "2025-10-15"


def phishvn_rows(filename, record, stats):
    with ZipFile(filename) as archive:
        repeats = {row["drop_id"] for row in read_csv(archive, "data/url_duplicates.csv")}
        for split in ("train", "val", "test"):
            for row in read_csv(archive, f"data/splits/url_{split}.csv"):
                stats[f"{split}SourceRows"] += 1
                if row["tier"] not in {"gold", "silver"} or row["label"] not in {"benign", "phishing"}:
                    stats["excludedTierOrLabel"] += 1
                    continue
                if row["id"] in repeats:
                    stats["excludedPublishedRepeat"] += 1
                    continue
                date = event_date(row["collected_at"])
                if not date:
                    stats["excludedUndated"] += 1
                    continue
                historical = split != "test"
                if historical != (date < PHISHVN_CUTOFF):
                    stats["excludedOutsidePeriod"] += 1
                    continue
                record(phishvn_fields(row["url"] or ""), row["label"] == "phishing", date,
                       "history" if historical else "evaluation")


def phreshphish_rows(history, holdout, record, stats):
    for partition, filename in (("history", history), ("evaluation", holdout)):
        with open(filename, encoding="ascii") as rows:
            for line in rows:
                raw, label, date = json.loads(line)
                stats[f"{partition}SourceRows"] += 1
                if label not in {"phish", "benign"} or event_date(date) != date:
                    stats["excludedUndatedOrUnlabeled"] += 1
                    continue
                if partition == "history" and date >= PHRESHPHISH_CUTOFF:
                    # Prior publicly evaluated cases never get a second claim of independence.
                    record(fields(raw), label == "phish", date, "excludeAlreadyEvaluated")
                elif partition == "evaluation" and date < PHRESHPHISH_CUTOFF:
                    stats["excludedOutsidePeriod"] += 1
                else:
                    record(fields(raw), label == "phish", date, partition)


def main():
    if sys.stdout.isatty():
        sys.exit("Run the aggregate replay instead of printing observations")
    source, history, *holdout_args = sys.argv[1:]
    stats = Counter()
    group_domain = make_grouping()

    def record(parsed, phishing, date, section):
        if not parsed:
            stats["excludedUnparseable"] += 1
            return
        url, _, host = parsed
        group = digest_group(f"{source}-layer-replay-v1", group_domain(host)).hex()
        print(json.dumps([section, url, phishing, date, group], ensure_ascii=True, separators=(",", ":")))
        stats[f"emitted_{section}"] += 1

    if source == "phishvn" and not holdout_args:
        phishvn_rows(history, record, stats)
    elif source == "phreshphish" and len(holdout_args) == 1:
        phreshphish_rows(history, holdout_args[0], record, stats)
    else:
        raise ValueError("Unsupported replay source")
    print(json.dumps({"preparation": stats}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Invalid archives or missing libpsl")
