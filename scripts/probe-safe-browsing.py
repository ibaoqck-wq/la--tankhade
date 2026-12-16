"""Optional authenticated probe for official Google test expressions. It never visits test pages."""

import argparse
import hashlib
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from google_safe_browsing import KEY_FORMAT, lookup_google, parse_response

OFFICIAL_TEST_EXPRESSIONS = ("testsafebrowsing.appspot.com/s/phishing.html",
                             "testsafebrowsing.appspot.com/s/malware.html")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--approved-noncommercial", action="store_true")
    args = parser.parse_args()
    key = os.environ.get("GOOGLE_SAFE_BROWSING_API_KEY", "")
    if not args.approved_noncommercial or not KEY_FORMAT.fullmatch(key):
        print("Probe requires explicit non-commercial approval and a configured API key.")
        return 2
    hashes = [hashlib.sha256(text.encode("utf-8")).hexdigest() for text in OFFICIAL_TEST_EXPRESSIONS]
    prefixes = sorted({item[:8] for item in hashes})
    try:
        _, hits = parse_response(lookup_google(prefixes, key), set(prefixes))
    except Exception:
        print("Authenticated provider probe did not succeed.")
        return 1
    matches = sum(item["hash"] in hashes for item in hits)
    print(f"Authenticated v5 response validated. Exact official test matches: {matches}/{len(hashes)}.")
    return 0 if matches else 3


if __name__ == "__main__":
    raise SystemExit(main())
