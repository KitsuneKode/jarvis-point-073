#!/usr/bin/env python3
"""LiveKit wakeword worker for Normie harness (NDJSON events on stdout)."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
import traceback
from typing import Any


def emit(event: dict[str, Any]) -> None:
    print(json.dumps(event), flush=True)


def list_devices() -> None:
    import sounddevice as sd

    default_input, default_output = sd.default.device
    emit(
        {
            "type": "devices",
            "default_input": default_input,
            "default_output": default_output,
            "inputs": [
                {
                    "id": i,
                    "name": dev["name"],
                    "max_input_channels": dev["max_input_channels"],
                    "default_samplerate": dev["default_samplerate"],
                    "is_default": i == default_input,
                }
                for i, dev in enumerate(sd.query_devices())
                if dev["max_input_channels"] > 0
            ],
        }
    )


def test_mic(device: str | None, sample_rate: int, seconds: float) -> None:
    import numpy as np
    import sounddevice as sd

    device_id: int | str | None = None
    if device:
        device_id = int(device) if device.isdigit() else device

    emit(
        {
            "type": "mic_test_start",
            "device": device_id if device_id is not None else "default",
            "sample_rate": sample_rate,
            "seconds": seconds,
        }
    )

    audio = sd.rec(
        int(sample_rate * seconds),
        samplerate=sample_rate,
        channels=1,
        dtype="int16",
        device=device_id,
    )
    sd.wait()
    mono = audio[:, 0].astype(np.float32)
    rms = float(np.sqrt(np.mean(mono**2)))
    peak = float(np.max(np.abs(mono)))
    emit(
        {
            "type": "mic_test_result",
            "rms": rms,
            "peak": peak,
            "meaning": (
                "good_input"
                if peak > 1000
                else "very_low_or_wrong_mic"
                if peak < 200
                else "weak_input"
            ),
        }
    )


async def run_listener(model_path: str, threshold: float, debounce: float) -> None:
    from livekit.wakeword import WakeWordListener, WakeWordModel

    emit(
        {
            "type": "boot",
            "model": model_path,
            "threshold": threshold,
            "debounce": debounce,
        }
    )

    model = WakeWordModel(models=[model_path])
    emit({"type": "ready", "model": model_path, "keyword": "hey_normie"})

    async with WakeWordListener(
        model,
        threshold=threshold,
        debounce=debounce,
    ) as listener:
        while True:
            detection = await listener.wait_for_detection()
            emit(
                {
                    "type": "wake",
                    "keyword": detection.name,
                    "score": float(detection.confidence),
                    "timestamp": time.time(),
                }
            )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="LiveKit wakeword worker for hey normie / custom ONNX models."
    )
    parser.add_argument("--list-devices", action="store_true")
    parser.add_argument("--test-mic", action="store_true")
    parser.add_argument("--test-seconds", type=float, default=3.0)
    parser.add_argument("--device", default=os.getenv("WAKE_DEVICE"))
    parser.add_argument(
        "--sample-rate",
        type=int,
        default=int(os.getenv("WAKE_SAMPLE_RATE", "16000")),
    )
    parser.add_argument(
        "--model",
        default=os.getenv("WAKE_MODEL", "models/livekit/hey_normie.onnx"),
        help="Path to ONNX wake model",
    )
    parser.add_argument(
        "--threshold",
        type=float,
        default=float(os.getenv("WAKE_THRESHOLD", "0.5")),
    )
    parser.add_argument(
        "--debounce",
        type=float,
        default=float(os.getenv("WAKE_DEBOUNCE", "2.0")),
    )
    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()

    try:
        if args.list_devices:
            list_devices()
            return
        if args.test_mic:
            test_mic(args.device, args.sample_rate, args.test_seconds)
            return

        # Prefer hey_normie; fall back to bundled hey_livekit for smoke if missing
        model_path = args.model
        if not os.path.exists(model_path):
            fallback = "models/livekit/hey_livekit.onnx"
            if os.path.exists(fallback):
                emit(
                    {
                        "type": "model_load_retry",
                        "failed_model": model_path,
                        "fallback_model": fallback,
                        "message": "hey_normie.onnx missing; using hey_livekit.onnx for smoke",
                    }
                )
                model_path = fallback
            else:
                emit(
                    {
                        "type": "error",
                        "message": f"Wake model not found: {model_path}",
                    }
                )
                sys.exit(1)

        asyncio.run(run_listener(model_path, args.threshold, args.debounce))
    except KeyboardInterrupt:
        emit({"type": "stopped"})
        sys.exit(0)
    except Exception as e:
        emit(
            {
                "type": "error",
                "message": str(e),
                "traceback": traceback.format_exc(),
            }
        )
        sys.exit(1)


if __name__ == "__main__":
    main()
