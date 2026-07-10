#!/usr/bin/env python3
import argparse
import asyncio
import json
import os
import sys
import traceback

import pyaudio
from livekit.wakeword import WakeWordModel, WakeWordListener


DEFAULT_MODEL = os.getenv("WAKE_MODEL", "models/livekit/hey_livekit.onnx")
THRESHOLD = float(os.getenv("WAKE_THRESHOLD", "0.5"))
DEBOUNCE = float(os.getenv("WAKE_DEBOUNCE", "2.0"))


def emit(event: dict) -> None:
    print(json.dumps(event), flush=True)


def list_devices() -> None:
    pa = pyaudio.PyAudio()
    try:
        default_index = None
        try:
            default = pa.get_default_input_device_info()
            if default:
                default_index = default["index"]
        except Exception:
            # No default input (common in headless / mic-less environments).
            default_index = None

        inputs = []
        for i in range(pa.get_device_count()):
            info = pa.get_device_info_by_index(i)
            if info["maxInputChannels"] > 0:
                inputs.append(
                    {
                        "id": i,
                        "name": info["name"],
                        "max_input_channels": info["maxInputChannels"],
                        "default_samplerate": info["defaultSampleRate"],
                        "is_default": i == default_index,
                    }
                )

        emit(
            {
                "type": "devices",
                "default_input": default_index,
                "inputs": inputs,
            }
        )
    finally:
        pa.terminate()


def ensure_input_available(device_index: int | None) -> None:
    pa = pyaudio.PyAudio()
    try:
        if pa.get_device_count() == 0:
            raise OSError("No audio devices")

        inputs = [
            i
            for i in range(pa.get_device_count())
            if pa.get_device_info_by_index(i)["maxInputChannels"] > 0
        ]

        if not inputs:
            emit(
                {
                    "type": "error",
                    "message": (
                        "No microphone input devices found. Connect a mic and run "
                        "with --list-devices."
                    ),
                    "hint": "bun run devices --backend livekit",
                }
            )
            sys.exit(1)

        if device_index is None:
            return

        info = pa.get_device_info_by_index(device_index)
        if info["maxInputChannels"] < 1:
            emit(
                {
                    "type": "error",
                    "message": f"Device {device_index} is not an input device.",
                    "hint": "Run with --list-devices to see valid ids.",
                }
            )
            sys.exit(1)
    finally:
        pa.terminate()


def resolve_device(device: str | None) -> int | None:
    if not device:
        return None
    if device.isdigit():
        return int(device)
    return None


async def main(args: argparse.Namespace) -> None:
    device_index = resolve_device(args.device)

    emit(
        {
            "type": "boot",
            "model": args.model,
            "threshold": args.threshold,
            "debounce": args.debounce,
            "device": device_index if device_index is not None else "default",
        }
    )

    ensure_input_available(device_index)

    model = WakeWordModel(models=[args.model])
    emit({"type": "ready", "model": args.model})

    # WakeWordListener currently opens the default input device only.
    if device_index is not None:
        emit(
            {
                "type": "warning",
                "message": (
                    "LiveKit listener uses the system default input device. "
                    "Use the openwakeword backend to select a specific device."
                ),
            }
        )

    async with WakeWordListener(
        model,
        threshold=args.threshold,
        debounce=args.debounce,
    ) as listener:
        while True:
            detection = await listener.wait_for_detection()
            emit(
                {
                    "type": "wake",
                    "keyword": detection.name,
                    "score": detection.confidence,
                }
            )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="LiveKit wake word worker.")
    parser.add_argument(
        "--list-devices",
        action="store_true",
        help="List available input devices and exit.",
    )
    parser.add_argument(
        "--device",
        default=os.getenv("WAKE_DEVICE"),
        help="Input device id (informational for this backend). Env: WAKE_DEVICE",
    )
    parser.add_argument(
        "--model",
        default=DEFAULT_MODEL,
        help="ONNX model path.",
    )
    parser.add_argument(
        "--threshold",
        type=float,
        default=THRESHOLD,
        help="Detection threshold.",
    )
    parser.add_argument(
        "--debounce",
        type=float,
        default=DEBOUNCE,
        help="Seconds between detections.",
    )
    return parser


if __name__ == "__main__":
    parser = build_parser()
    args = parser.parse_args()

    try:
        if args.list_devices:
            list_devices()
            sys.exit(0)

        asyncio.run(main(args))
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
