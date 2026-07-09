#!/usr/bin/env python3
"""Shared NDJSON emit helper for workers (optional import)."""

from __future__ import annotations

import json
from typing import Any


def emit(event: dict[str, Any]) -> None:
    print(json.dumps(event), flush=True)
