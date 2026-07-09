#!/usr/bin/env python3
"""Playback helper for TTS wav files."""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import traceback
from typing import Any


def emit(event: dict[str, Any]) -> None:
    print(json.dumps(event), flush=True)


def play_file(path: str) -> None:
    emit({"type": "boot", "mode": "play", "file": path})

    players = [
        ["ffplay", "-nodisp", "-autoexit", "-loglevel", "quiet", path],
        ["afplay", path],
        ["aplay", path],
        ["paplay", path],
    ]

    for cmd in players:
        binary = cmd[0]
        if shutil.which(binary) is None:
            continue
        emit({"type": "ready", "player": binary})
        proc = subprocess.run(cmd, check=False)
        if proc.returncode == 0:
            emit({"type": "voice_end", "player": binary})
            return
        emit({"type": "error", "message": f"{binary} exited {proc.returncode}"})

    # Last resort: sounddevice
    try:
        import sounddevice as sd
        import soundfile as sf

        data, sr = sf.read(path, dtype="float32")
        emit({"type": "ready", "player": "sounddevice"})
        sd.play(data, sr)
        sd.wait()
        emit({"type": "voice_end", "player": "sounddevice"})
        return
    except Exception as exc:
        emit({"type": "error", "message": f"sounddevice fallback failed: {exc}"})

    emit({"type": "error", "message": "no audio player available"})
    sys.exit(1)


def main() -> None:
    parser = argparse.ArgumentParser(description="TTS playback worker")
    parser.add_argument("command", choices=["play"])
    parser.add_argument("--file", required=True)
    args = parser.parse_args()
    try:
        if args.command == "play":
            play_file(args.file)
    except KeyboardInterrupt:
        emit({"type": "stopped"})
        sys.exit(0)
    except Exception as e:
        emit({"type": "error", "message": str(e), "traceback": traceback.format_exc()})
        sys.exit(1)


if __name__ == "__main__":
    main()
