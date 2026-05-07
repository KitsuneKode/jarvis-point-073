#!/usr/bin/env python3
import asyncio
import json
import os
import sys
import traceback

from livekit.wakeword import WakeWordModel, WakeWordListener


MODEL_PATH = os.getenv(
    "WAKE_MODEL",
    "models/livekit/hey_livekit.onnx",
)

THRESHOLD = float(os.getenv("WAKE_THRESHOLD", "0.5"))
DEBOUNCE = float(os.getenv("WAKE_DEBOUNCE", "2.0"))


def emit(event):
    print(json.dumps(event), flush=True)


async def main():
    emit(
        {
            "type": "boot",
            "model": MODEL_PATH,
            "threshold": THRESHOLD,
            "debounce": DEBOUNCE,
        }
    )

    model = WakeWordModel(models=[MODEL_PATH])

    emit({"type": "ready", "model": MODEL_PATH})

    async with WakeWordListener(
        model,
        threshold=THRESHOLD,
        debounce=DEBOUNCE,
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


try:
    asyncio.run(main())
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
