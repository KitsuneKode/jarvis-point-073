#!/usr/bin/env python3
"""STT worker: capture utterance with simple energy VAD, transcribe with faster-whisper."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import traceback
import wave
from pathlib import Path
from typing import Any


def emit(event: dict[str, Any]) -> None:
    print(json.dumps(event), flush=True)


def eprint(*args: Any) -> None:
    print(*args, file=sys.stderr, flush=True)


def capture_utterance(
    out_path: str,
    max_sec: float,
    silence_ms: int,
    sample_rate: int,
    device: str | None,
) -> None:
    import numpy as np
    import sounddevice as sd

    emit(
        {
            "type": "boot",
            "mode": "capture",
            "out": out_path,
            "max_sec": max_sec,
            "silence_ms": silence_ms,
            "sample_rate": sample_rate,
        }
    )

    block_ms = 30
    blocksize = int(sample_rate * block_ms / 1000)
    silence_blocks_needed = max(1, int(silence_ms / block_ms))
    max_blocks = int(max_sec * 1000 / block_ms)

    # Energy threshold relative to ambient
    ambient_blocks = []
    frames: list[np.ndarray] = []
    speech_started = False
    silence_run = 0
    started = time.time()

    device_id: int | str | None = None
    if device:
        device_id = int(device) if device.isdigit() else device

    stream_kwargs: dict[str, Any] = {
        "samplerate": sample_rate,
        "channels": 1,
        "dtype": "int16",
        "blocksize": blocksize,
    }
    if device_id is not None:
        stream_kwargs["device"] = device_id

    with sd.InputStream(**stream_kwargs) as stream:
        emit({"type": "ready", "mode": "capture"})
        for i in range(max_blocks):
            block, _overflowed = stream.read(blocksize)
            mono = block[:, 0].copy()
            rms = float(np.sqrt(np.mean(mono.astype(np.float32) ** 2)))

            if len(ambient_blocks) < 8 and not speech_started:
                ambient_blocks.append(rms)
                frames.append(mono)
                continue

            ambient = float(np.median(ambient_blocks)) if ambient_blocks else 200.0
            threshold = max(ambient * 2.5, 350.0)

            if rms >= threshold:
                speech_started = True
                silence_run = 0
                frames.append(mono)
            elif speech_started:
                frames.append(mono)
                silence_run += 1
                if silence_run >= silence_blocks_needed:
                    break
            else:
                # Still waiting for speech; keep a short pre-roll
                frames.append(mono)
                if len(frames) > 20:
                    frames = frames[-20:]

            # Early exit if nothing after a while
            if not speech_started and (time.time() - started) > min(4.0, max_sec):
                break

    if not frames:
        frames = [np.zeros(blocksize, dtype=np.int16)]

    audio = np.concatenate(frames)
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    with wave.open(out_path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(audio.tobytes())

    duration_ms = int(len(audio) / sample_rate * 1000)
    emit(
        {
            "type": "capture_result",
            "path": out_path,
            "duration_ms": duration_ms,
            "speech_started": speech_started,
        }
    )


def transcribe(audio_path: str, model_size: str) -> None:
    emit({"type": "boot", "mode": "transcribe", "model": model_size, "audio": audio_path})

    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        emit(
            {
                "type": "error",
                "message": f"faster-whisper not installed: {exc}",
            }
        )
        sys.exit(1)

    model = WhisperModel(
        model_size,
        device=os.getenv("WHISPER_DEVICE", "cpu"),
        compute_type=os.getenv("WHISPER_COMPUTE_TYPE", "int8"),
    )
    emit({"type": "ready", "mode": "transcribe"})

    segments, info = model.transcribe(audio_path, beam_size=1, vad_filter=True)
    parts: list[str] = []
    confidences: list[float] = []
    for seg in segments:
        parts.append(seg.text.strip())
        if seg.avg_logprob is not None:
            # map logprob roughly into 0..1
            confidences.append(max(0.0, min(1.0, 1.0 + float(seg.avg_logprob) / 5.0)))

    raw = " ".join(p for p in parts if p).strip()
    confidence = float(sum(confidences) / len(confidences)) if confidences else 0.5
    emit(
        {
            "type": "transcript",
            "raw": raw,
            "cleaned": raw,
            "confidence": confidence,
            "language": getattr(info, "language", "en") or "en",
        }
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Normie STT worker")
    sub = parser.add_subparsers(dest="command", required=True)

    cap = sub.add_parser("capture", help="Capture utterance to wav")
    cap.add_argument("--out", required=True)
    cap.add_argument("--max-sec", type=float, default=12.0)
    cap.add_argument("--silence-ms", type=int, default=900)
    cap.add_argument("--sample-rate", type=int, default=16000)
    cap.add_argument("--device", default=os.getenv("WAKE_DEVICE"))

    tr = sub.add_parser("transcribe", help="Transcribe wav with faster-whisper")
    tr.add_argument("--audio", required=True)
    tr.add_argument("--model", default=os.getenv("WHISPER_MODEL", "base"))

    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    try:
        if args.command == "capture":
            capture_utterance(
                out_path=args.out,
                max_sec=args.max_sec,
                silence_ms=args.silence_ms,
                sample_rate=args.sample_rate,
                device=args.device,
            )
        elif args.command == "transcribe":
            transcribe(args.audio, args.model)
    except KeyboardInterrupt:
        emit({"type": "stopped"})
        sys.exit(0)
    except Exception as e:
        emit({"type": "error", "message": str(e), "traceback": traceback.format_exc()})
        sys.exit(1)


if __name__ == "__main__":
    main()
