"""When a long run clears its old tool results, for the Python Bots.

The twin of `shared/context-window.ts`, which says why: 150,000 input tokens, Anthropic's default
compaction trigger, whatever the window; near the limit of a window too small for that, never past
half of it; and 100,000 where nobody says the window. Both are held to the same cases
(`fixtures/context-room-cases.json`, `triggers`).
"""

from __future__ import annotations

import math
from typing import Any

UNKNOWN_WINDOW_TRIGGER_TOKENS = 100_000
MOST_TRIGGER_TOKENS = 150_000
AUTO_WINDOW_TOKENS = 400_000
WINDOW_RESERVE_TOKENS = 33_000
_LARGEST_WINDOW_TOKENS = 100_000_000

# How the server says the window of the model it chose for the run, beside `openbotModel`.
CONTEXT_WINDOW_PROP = "openbotContextWindow"
CONTEXT_WINDOW_CAPABILITY = "openbot.contextWindow"


def context_window_of(value: Any) -> int | None:
    """A context window in tokens, or None for anything that is not one."""
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        try:
            value = float(value)
        except ValueError:
            return None
    if (
        isinstance(value, (int, float))
        and math.isfinite(value)
        and 1_000 <= value <= _LARGEST_WINDOW_TOKENS
    ):
        return math.floor(value)
    return None


def clear_trigger_for(window: Any) -> int:
    """Past how many input tokens a run on a model with this window clears its old tool results."""
    tokens = context_window_of(window)
    if tokens is None:
        return UNKNOWN_WINDOW_TRIGGER_TOKENS
    return min(MOST_TRIGGER_TOKENS, max(tokens - WINDOW_RESERVE_TOKENS, tokens // 2))
