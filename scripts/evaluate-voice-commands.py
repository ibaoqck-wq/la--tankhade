"""Score consented, pre-labelled WAV clips locally. Emit counters only."""

import argparse
import collections
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from voice_transcription import MAX_AUDIO_BYTES, VoiceUnavailable, prepare_voice_command, transcribe_voice, valid_voice_wav


def load_study(manifest):
    with manifest.open("rb") as stream:
        rows = json.loads(stream.read(24_001))
    if not isinstance(rows, list) or not 1 <= len(rows) <= 128:
        raise ValueError("Expected one to 128 consented samples")
    seen = set()
    samples = []
    for row in rows:
        if (not isinstance(row, dict) or row.get("consent") is not True or
                row.get("expected") not in ("scan", "read", "stop", "help", "block") or
                not isinstance(row.get("file"), str)):
            raise ValueError("A sample lacks consent or a supported label")
        path = (manifest.parent / row["file"]).resolve()
        if (not path.is_relative_to(manifest.parent) or path.suffix != ".wav" or path in seen or
                not path.is_file() or not path.stat().st_size <= MAX_AUDIO_BYTES):
            raise ValueError("Expected unique, bounded WAV files in the study directory")
        with path.open("rb") as stream:
            if not valid_voice_wav(stream.read(MAX_AUDIO_BYTES + 1)):
                raise ValueError("Expected mono 16 kHz PCM16 WAV between 250 ms and 8 seconds")
        seen.add(path)
        samples.append((path, row["expected"]))
    return samples


def score(samples, command):
    results = collections.Counter()
    latency = []
    for path, expected in samples:
        with path.open("rb") as stream:
            audio = stream.read(MAX_AUDIO_BYTES + 1)
        if not valid_voice_wav(audio):
            raise ValueError("An audio file changed during the study")
        start = time.monotonic()
        try:
            text = transcribe_voice(command, audio)
        except VoiceUnavailable:
            results["engine_error"] += 1
            continue
        latency.append(time.monotonic() - start)
        result = subprocess.run(
            ["node", "-e", "const {choose}=require('./voice-commands.js');"
                "process.stdout.write(choose([require('node:fs').readFileSync(0,'utf8')]).intent)"],
            cwd=ROOT, input=text, text=True, capture_output=True, timeout=3, check=True,
        ).stdout
        if not text:
            results["no_transcript"] += 1
        elif expected == "block":
            results["blocked" if not result else "unsafe_activation"] += 1
        elif result == expected:
            results["correct_action"] += 1
        else:
            results["wrong_action" if result else "unrecognized_command"] += 1
    return {"samples": len(samples), "outcomes": dict(results),
            "mean_engine_seconds": round(sum(latency) / len(latency), 3) if latency else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--binary", required=True)
    parser.add_argument("--model", required=True)
    args = parser.parse_args()
    try:
        manifest = args.manifest.resolve()
        if manifest.is_relative_to(ROOT):
            raise ValueError("Keep the consented study outside the repository")
        samples = load_study(manifest)
        command = prepare_voice_command(args.binary, args.model, shutil.which("prlimit", path="/usr/bin:/bin"))
        if command is None:
            raise ValueError("Provide local Whisper and model files with absolute paths on Linux")
        print(json.dumps(score(samples, command), sort_keys=True))
    except (OSError, ValueError, subprocess.SubprocessError):
        parser.exit(2, "Study could not be processed. Check the private manifest, consent, WAV format and local engine.\n")


if __name__ == "__main__":
    main()
