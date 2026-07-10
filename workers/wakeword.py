#!/usr/bin/env python3
import argparse
import json
import os
import sys
import time
import traceback
from typing import Any

import numpy as np
import sounddevice as sd
import openwakeword
from openwakeword.model import Model


def emit(event: dict[str, Any]) -> None:
    print(json.dumps(event), flush=True)


def eprint(*args: Any) -> None:
    print(*args, file=sys.stderr, flush=True)


def list_devices() -> None:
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


def ensure_input_available(device: int | str | None) -> None:
    """Fail fast with a helpful message when no microphone is available."""
    inputs = [
        (i, dev)
        for i, dev in enumerate(sd.query_devices())
        if dev["max_input_channels"] > 0
    ]

    if not inputs:
        emit(
            {
                "type": "error",
                "message": (
                    "No microphone input devices found. Connect a mic and run "
                    "with --list-devices to pick one."
                ),
                "hint": "bun run devices",
            }
        )
        sys.exit(1)

    if device is None:
        default_input, _ = sd.default.device
        if default_input is None or int(default_input) < 0:
            first_id, first_dev = inputs[0]
            emit(
                {
                    "type": "warning",
                    "message": (
                        "No default input device configured; using the first "
                        "available microphone."
                    ),
                    "device_id": first_id,
                    "device_name": first_dev["name"],
                }
            )
        return

    try:
        info = sd.query_devices(device, "input")
    except Exception as exc:
        emit(
            {
                "type": "error",
                "message": f"Invalid input device: {device}",
                "details": str(exc),
                "hint": "Run with --list-devices to see valid ids.",
            }
        )
        sys.exit(1)

    if info["max_input_channels"] < 1:
        emit(
            {
                "type": "error",
                "message": f"Device {device!r} is not an input device.",
                "hint": "Run with --list-devices to see valid ids.",
            }
        )
        sys.exit(1)


def resolve_device(device: str | None) -> int | str | None:
    if not device:
        return None

    if device.isdigit():
        return int(device)

    # Allow substring match, e.g. WAKE_DEVICE=blue
    matches: list[tuple[int, str]] = []
    for i, dev in enumerate(sd.query_devices()):
        name = str(dev["name"])
        if dev["max_input_channels"] > 0 and device.lower() in name.lower():
            matches.append((i, name))

    if len(matches) == 1:
        return matches[0][0]

    if len(matches) > 1:
        emit(
            {
                "type": "error",
                "message": "Multiple input devices matched. Use the numeric id instead.",
                "matches": [{"id": i, "name": name} for i, name in matches],
            }
        )
        sys.exit(1)

    # sounddevice may still accept exact host/device name strings, so return it
    return device


def test_mic(
    device: int | str | None,
    sample_rate: int,
    seconds: float,
) -> None:
    emit(
        {
            "type": "mic_test_start",
            "device": device if device is not None else "default",
            "sample_rate": sample_rate,
            "seconds": seconds,
        }
    )

    audio = sd.rec(
        int(sample_rate * seconds),
        samplerate=sample_rate,
        channels=1,
        dtype="int16",
        device=device,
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


def setup_models() -> None:
    emit({"type": "setup_start"})
    download_models_if_possible()
    emit({"type": "setup_done"})


def download_models_if_possible() -> None:
    # openwakeword 0.6.x has this. Older versions may not.
    utils = getattr(openwakeword, "utils", None)
    download_models = getattr(utils, "download_models", None)

    if callable(download_models):
        emit({"type": "model_download_check", "status": "available"})
        download_models()
        emit({"type": "model_download_check", "status": "done"})
        return

    emit(
        {
            "type": "model_download_check",
            "status": "missing_api",
            "message": "openwakeword.utils.download_models() not found. You may be using an older openwakeword version.",
        }
    )


def create_model(
    wake_model: str,
    inference_framework: str,
    vad_threshold: float | None,
) -> Model:
    kwargs: dict[str, Any] = {
        "wakeword_models": [wake_model],
        "inference_framework": inference_framework,
    }

    if vad_threshold is not None:
        kwargs["vad_threshold"] = vad_threshold

    try:
        return Model(**kwargs)
    except Exception as first_error:
        # Common ambiguity: hey_jarvis vs hey jarvis
        fallback = None

        if wake_model == "hey_jarvis":
            fallback = "hey jarvis"
        elif wake_model == "hey jarvis":
            fallback = "hey_jarvis"

        if fallback:
            emit(
                {
                    "type": "model_load_retry",
                    "failed_model": wake_model,
                    "fallback_model": fallback,
                    "first_error": str(first_error),
                }
            )
            kwargs["wakeword_models"] = [fallback]
            return Model(**kwargs)

        raise


def display_keyword(model: str) -> str:
    if model.endswith(".onnx") or model.endswith(".tflite"):
        return os.path.splitext(os.path.basename(model))[0]
    return model


def pick_input_device(device: int | str | None) -> int | str | None:
    if device is not None:
        return device

    default_input, _ = sd.default.device
    if default_input is not None and int(default_input) >= 0:
        return int(default_input)

    for i, dev in enumerate(sd.query_devices()):
        if dev["max_input_channels"] > 0:
            return i

    return None


def load_wav_mono_int16(path: str, sample_rate: int) -> np.ndarray:
    import wave

    with wave.open(path, "rb") as wav:
        channels = wav.getnchannels()
        width = wav.getsampwidth()
        rate = wav.getframerate()
        frames = wav.readframes(wav.getnframes())

    if width != 2:
        raise ValueError(f"Expected 16-bit PCM WAV, got sample width {width}")

    audio = np.frombuffer(frames, dtype=np.int16)
    if channels > 1:
        audio = audio.reshape(-1, channels)[:, 0]

    if rate != sample_rate:
        # Lightweight linear resample so offline scoring works without sox/ffmpeg.
        duration = audio.shape[0] / float(rate)
        target_len = max(1, int(round(duration * sample_rate)))
        x_old = np.linspace(0.0, 1.0, num=audio.shape[0], endpoint=False)
        x_new = np.linspace(0.0, 1.0, num=target_len, endpoint=False)
        audio = np.interp(x_new, x_old, audio.astype(np.float32)).astype(np.int16)

    return audio


def score_audio_file(args: argparse.Namespace) -> None:
    """Score a WAV file offline (no microphone required)."""
    if not args.audio_file:
        raise ValueError("--audio-file is required for file scoring")

    emit(
        {
            "type": "boot",
            "mode": "audio_file",
            "audio_file": args.audio_file,
            "sample_rate": args.sample_rate,
            "chunk": args.chunk,
            "threshold": args.threshold,
            "model": args.model,
            "vad_threshold": args.vad_threshold,
        }
    )

    if not args.no_download:
        download_models_if_possible()

    model = create_model(
        wake_model=args.model,
        inference_framework=args.framework,
        vad_threshold=args.vad_threshold,
    )
    model.reset()

    audio = load_wav_mono_int16(args.audio_file, args.sample_rate)
    keyword = display_keyword(args.model)
    emit({"type": "ready", "keyword": keyword, "mode": "audio_file"})

    max_scores: dict[str, float] = {}
    wake_events = 0
    last_trigger = -1e9
    chunk = args.chunk
    # Simulate wall-clock progression for cooldown using chunk duration.
    chunk_sec = chunk / float(args.sample_rate)

    if len(audio) < chunk:
        raise ValueError(
            f"Audio file too short ({len(audio)} samples); need at least {chunk}."
        )

    for index, start in enumerate(range(0, len(audio) - chunk + 1, chunk)):
        scores = model.predict(audio[start : start + chunk])
        now = index * chunk_sec

        if index == 0:
            emit({"type": "score_keys", "keys": list(scores.keys())})

        for name, raw_score in scores.items():
            score = float(raw_score)
            prev = max_scores.get(name, 0.0)
            if score > prev:
                max_scores[name] = score

            if args.debug_scores and score >= args.debug_min_score:
                emit({"type": "score", "keyword": name, "score": score})

            if score >= args.threshold and now - last_trigger >= args.cooldown:
                last_trigger = now
                wake_events += 1
                emit(
                    {
                        "type": "wake",
                        "keyword": name,
                        "score": score,
                        "timestamp": now,
                        "offset_sec": now,
                    }
                )

    top_keyword, top_score = max(max_scores.items(), key=lambda item: item[1])
    emit(
        {
            "type": "file_score_result",
            "audio_file": args.audio_file,
            "keyword": top_keyword,
            "max_score": top_score,
            "max_scores": max_scores,
            "wake_events": wake_events,
            "threshold": args.threshold,
            "detected": top_score >= args.threshold,
            "duration_sec": len(audio) / float(args.sample_rate),
        }
    )


def run_wakeword(args: argparse.Namespace) -> None:
    device = resolve_device(args.device)
    ensure_input_available(device)
    device = pick_input_device(device)

    emit(
        {
            "type": "boot",
            "sample_rate": args.sample_rate,
            "chunk": args.chunk,
            "threshold": args.threshold,
            "cooldown_sec": args.cooldown,
            "device": device if device is not None else "default",
            "model": args.model,
            "vad_threshold": args.vad_threshold,
            "debug_scores": args.debug_scores,
        }
    )

    if not args.no_download:
        download_models_if_possible()

    model = create_model(
        wake_model=args.model,
        inference_framework=args.framework,
        vad_threshold=args.vad_threshold,
    )

    last_trigger = 0.0
    printed_score_keys = False

    emit({"type": "ready", "keyword": display_keyword(args.model)})

    def callback(indata, frames, time_info, status):
        nonlocal last_trigger, printed_score_keys

        if status:
            emit({"type": "audio_status", "message": str(status)})

        audio = indata[:, 0].astype(np.int16)
        scores = model.predict(audio)
        now = time.time()

        if not printed_score_keys:
            printed_score_keys = True
            emit({"type": "score_keys", "keys": list(scores.keys())})

        for name, raw_score in scores.items():
            score = float(raw_score)

            if args.debug_scores and score >= args.debug_min_score:
                emit(
                    {
                        "type": "score",
                        "keyword": name,
                        "score": score,
                    }
                )

            if score >= args.threshold and now - last_trigger >= args.cooldown:
                last_trigger = now
                emit(
                    {
                        "type": "wake",
                        "keyword": name,
                        "score": score,
                        "timestamp": now,
                    }
                )

    stream_kwargs: dict[str, Any] = {
        "samplerate": args.sample_rate,
        "channels": 1,
        "dtype": "int16",
        "blocksize": args.chunk,
        "callback": callback,
    }

    if device is not None:
        stream_kwargs["device"] = device

    with sd.InputStream(**stream_kwargs):
        while True:
            time.sleep(0.1)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="openWakeWord worker with device listing, mic test, and wake detection."
    )

    parser.add_argument(
        "--list-devices",
        action="store_true",
        help="List available input devices and exit.",
    )

    parser.add_argument(
        "--test-mic",
        action="store_true",
        help="Record a short sample and print RMS/peak levels.",
    )

    parser.add_argument(
        "--test-seconds",
        type=float,
        default=3.0,
        help="Seconds to record for --test-mic.",
    )

    parser.add_argument(
        "--device",
        default=os.getenv("WAKE_DEVICE"),
        help="Input device id or name substring. Env: WAKE_DEVICE",
    )

    parser.add_argument(
        "--sample-rate",
        type=int,
        default=int(os.getenv("WAKE_SAMPLE_RATE", "16000")),
        help="Sample rate. Default: 16000",
    )

    parser.add_argument(
        "--chunk",
        type=int,
        default=int(os.getenv("WAKE_CHUNK", "1280")),
        help="Audio chunk size. 1280 = 80ms at 16kHz.",
    )

    parser.add_argument(
        "--threshold",
        type=float,
        default=float(os.getenv("WAKE_THRESHOLD", "0.55")),
        help="Wake threshold. Lower is more sensitive.",
    )

    parser.add_argument(
        "--cooldown",
        type=float,
        default=float(os.getenv("WAKE_COOLDOWN", "1.5")),
        help="Seconds to ignore repeated triggers after wake.",
    )

    parser.add_argument(
        "--model",
        default=os.getenv("WAKE_MODEL", "models/livekit/hey_livekit.onnx"),
        help='Wake model name or path. Default: bundled "hey_livekit" model.',
    )

    parser.add_argument(
        "--setup",
        action="store_true",
        help="Download openWakeWord support models and exit.",
    )

    parser.add_argument(
        "--framework",
        default=os.getenv("WAKE_FRAMEWORK", "onnx"),
        choices=["onnx", "tflite"],
        help="Inference backend.",
    )

    parser.add_argument(
        "--vad-threshold",
        type=float,
        default=(
            None
            if os.getenv("WAKE_VAD_THRESHOLD", "0.5").lower()
            in {"none", "off", "false", "0"}
            else float(os.getenv("WAKE_VAD_THRESHOLD", "0.5"))
        ),
        help="VAD threshold. Use env WAKE_VAD_THRESHOLD=off to disable.",
    )

    parser.add_argument(
        "--debug-scores",
        action="store_true",
        help="Print score events while listening.",
    )

    parser.add_argument(
        "--debug-min-score",
        type=float,
        default=float(os.getenv("WAKE_DEBUG_MIN_SCORE", "0.01")),
        help="Minimum score to print with --debug-scores.",
    )

    parser.add_argument(
        "--no-download",
        action="store_true",
        help="Do not call openwakeword model downloader.",
    )

    parser.add_argument(
        "--audio-file",
        default=None,
        help="Score a 16-bit PCM WAV offline instead of listening on a microphone.",
    )

    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()

    try:
        if args.setup:
            setup_models()
            return

        if args.list_devices:
            list_devices()
            return

        device = resolve_device(args.device)

        if args.test_mic:
            test_mic(
                device=device,
                sample_rate=args.sample_rate,
                seconds=args.test_seconds,
            )
            return

        if args.audio_file:
            score_audio_file(args)
            return

        run_wakeword(args)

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
