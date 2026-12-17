"""Optional same-origin Arabic transcription using an installed local Whisper CLI."""

import os
from pathlib import Path
import shutil
import struct
import subprocess
import threading
import unicodedata
from urllib.parse import urlsplit

from flask import Blueprint, current_app, jsonify, request
from werkzeug.exceptions import BadRequest, RequestEntityTooLarge


WAV_HEADER = struct.Struct("<4sI4s4sIHHIIHH4sI")
SAMPLE_RATE = 16_000
BYTES_PER_SECOND = SAMPLE_RATE * 2
MAX_AUDIO_BYTES = WAV_HEADER.size + BYTES_PER_SECOND * 8
MIN_AUDIO_BYTES = WAV_HEADER.size + BYTES_PER_SECOND // 4
WALL_SECONDS = 15
MAX_OUTPUT_BYTES = 4096
MAX_TRANSCRIPT_LENGTH = 240


class VoiceUnavailable(Exception):
    """The installed local recognition engine could not produce a response."""


def valid_voice_wav(audio):
    """Accept only the small PCM envelope constructed by the voice recorder."""
    if not MIN_AUDIO_BYTES <= len(audio) <= MAX_AUDIO_BYTES:
        return False
    payload_bytes = len(audio) - WAV_HEADER.size
    if payload_bytes % 2:
        return False
    expected = (
        b"RIFF", len(audio) - 8, b"WAVE", b"fmt ", 16, 1, 1,
        SAMPLE_RATE, BYTES_PER_SECOND, 2, 16, b"data", payload_bytes,
    )
    return WAV_HEADER.unpack_from(audio) == expected and any(memoryview(audio)[WAV_HEADER.size:])


def prepare_voice_command(binary, model, limiter):
    if not binary or not model or not limiter or not hasattr(os, "memfd_create"):
        return None
    executable = Path(binary)
    model_path = Path(model)
    if not executable.is_absolute() or not model_path.is_absolute():
        return None
    if not executable.is_file() or not os.access(executable, os.X_OK) or not model_path.is_file():
        return None
    return (
        limiter, "--as=1610612736", "--cpu=14", "--core=0", f"--fsize={MAX_OUTPUT_BYTES}", "--nofile=64", "--",
        str(executable), "--model", str(model_path), "--file", "-", "--language", "ar",
        "--threads", "2", "--no-gpu", "--no-timestamps", "--no-prints", "--no-fallback",
        "--beam-size", "1", "--best-of", "1", "--output-txt", "--output-file", "-",
    )


def transcribe_voice(command, audio):
    try:
        # The anonymous output descriptor enforces the file-size limit without using disk.
        with os.fdopen(os.memfd_create("voice-transcript", os.MFD_CLOEXEC), "w+b") as output_file:
            subprocess.run(
                command,
                input=audio,
                stdout=output_file,
                stderr=subprocess.DEVNULL,
                check=True,
                timeout=WALL_SECONDS,
                cwd="/",
                env={"LANG": "C.UTF-8", "PATH": "/usr/bin:/bin"},
            )
            output_file.seek(0)
            raw_output = output_file.read(MAX_OUTPUT_BYTES + 1)
        if len(raw_output) > MAX_OUTPUT_BYTES:
            raise VoiceUnavailable
        output = raw_output.decode("utf-8")
    except (OSError, subprocess.SubprocessError, UnicodeError) as error:
        raise VoiceUnavailable from error
    text = " ".join("".join(
        " " if unicodedata.category(char) in {"Cc", "Cf"} else char
        for char in unicodedata.normalize("NFC", output)
    ).split())
    if len(text) > MAX_TRANSCRIPT_LENGTH:
        raise VoiceUnavailable
    return text


def secure_origin(value):
    if not isinstance(value, str):
        return False
    try:
        parsed = urlsplit(value)
        canonical = f"https://{parsed.netloc}"
        return (value == canonical and parsed.scheme == "https" and bool(parsed.hostname)
                and parsed.username is None and parsed.password is None
                and (parsed.port is None or parsed.port > 0)
                and not parsed.path and not parsed.query and not parsed.fragment)
    except ValueError:
        return False


def voice_available_for_request():
    origin = current_app.extensions.get("local_voice")
    return bool(origin and request.is_secure and request.host_url.rstrip("/") == origin)


def register_voice(app, rate_limiter_factory):
    if not app.config.get("VOICE_ENABLED", os.environ.get("VOICE_ENABLED") == "1"):
        return
    origin = app.config.get("VOICE_ORIGIN", os.environ.get("VOICE_ORIGIN"))
    command = prepare_voice_command(
        app.config.get("VOICE_WHISPER_BINARY", os.environ.get("VOICE_WHISPER_BINARY")),
        app.config.get("VOICE_WHISPER_MODEL", os.environ.get("VOICE_WHISPER_MODEL")),
        shutil.which("prlimit", path="/usr/bin:/bin"),
    )
    if not secure_origin(origin) or command is None:
        app.logger.warning("Optional local voice transcription configuration unavailable")
        return

    voice = Blueprint("voice", __name__)
    active_request = threading.Lock()
    rate_limiter = rate_limiter_factory(3, 20)

    @voice.get("/api/voice/availability")
    def availability():
        if (not voice_available_for_request() or request.headers.get("Origin") not in (None, origin)
                or request.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
            return "", 404
        return "", 204

    @voice.post("/api/voice/transcribe")
    def transcribe():
        if (not voice_available_for_request() or request.headers.get("Origin") != origin
                or request.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
            return jsonify(error="voice-origin-rejected"), 403
        if request.headers.get("X-Voice-Consent") != "1":
            return jsonify(error="voice-consent-required"), 403
        if request.mimetype != "audio/wav" or request.headers.get("Content-Encoding") not in (None, "identity"):
            return jsonify(error="unsupported-audio"), 415
        size = request.content_length
        if size is None or size < MIN_AUDIO_BYTES:
            return jsonify(error="invalid-audio"), 400
        if size > MAX_AUDIO_BYTES:
            return jsonify(error="audio-too-large"), 413

        retry_after = rate_limiter.retry_after(request.remote_addr or "")
        if retry_after:
            return jsonify(error="voice-rate-limited"), 429, {"Retry-After": str(retry_after)}
        if not active_request.acquire(blocking=False):
            return jsonify(error="voice-busy"), 429, {"Retry-After": "3"}
        try:
            request.max_content_length = MAX_AUDIO_BYTES
            try:
                audio = request.get_data(cache=False)
            except RequestEntityTooLarge:
                return jsonify(error="audio-too-large"), 413
            except BadRequest:
                return jsonify(error="invalid-audio"), 400
            if not valid_voice_wav(audio):
                return jsonify(error="invalid-audio"), 400
            try:
                text = transcribe_voice(command, audio)
            except VoiceUnavailable:
                return jsonify(error="voice-unavailable"), 503
            if not text:
                return jsonify(error="speech-not-recognized"), 422
            return jsonify(text=text)
        finally:
            active_request.release()

    app.register_blueprint(voice)
    app.extensions["local_voice"] = origin
