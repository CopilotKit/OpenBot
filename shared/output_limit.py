"""OpenBot's one rule for an answer that reaches its output limit, for the Python Bots.

The twin of `output-limit.ts`, reading the same numbers and words from `output-limit.json`, so the
LangGraph Python engine recovers a capped answer exactly as the TypeScript engine and the built-in
Bot do. Why each rule is what it is, with Claude Code's published and measured behaviour, is written
in output-limit.ts and the table's `sources`.

In short: Claude is asked for the model's own largest answer; a capped step is sent once more with
the model's largest where its request named less (never when an operator set the cap); then carried
on up to three times with a hidden note (`CARRY_ON`), its words joined in the one message the person
reads; a tool call the cap cut off part way is never carried out; the person is told only once all of that
is used up (`OutputLimitError`).
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

_POLICY = json.loads(
    Path(__file__).resolve().with_name("output-limit.json").read_text(encoding="utf-8")
)

CARRY_ON_NUDGES: int = _POLICY["carry_on_nudges"]
DEFAULT_MAX_OUTPUT_TOKENS: int = _POLICY["default_max_output_tokens"]
ESCALATED_MAX_OUTPUT_TOKENS: int = _POLICY["escalated_max_output_tokens"]
# The hidden note a step capped mid-answer is sent, after its words so far. Written for the model.
CARRY_ON: str = _POLICY["carry_on"]
# The hidden note a step capped before any of its answer was written is sent (output-limit.ts).
CARRY_ON_UNSAID: str = _POLICY["carry_on_unsaid"]
# What the person reads once every recovery is used up.
OUTPUT_LIMIT_MESSAGE: str = _POLICY["message"]

_MODELS = [
    (re.compile(row["model"], re.IGNORECASE), int(row["tokens"]))
    for row in _POLICY["max_output_tokens"]
]
_STOPS = frozenset(stop for stops in _POLICY["stops"].values() for stop in stops)


def carry_on_for(said_words: bool) -> str:
    """The note for a capped step, by whether any of its answer's words reached the person."""
    return CARRY_ON if said_words else CARRY_ON_UNSAID


def max_output_for(model: str | None) -> int | None:
    """The model's own largest answer, where the table lists it."""
    if not model:
        return None
    return next((tokens for pattern, tokens in _MODELS if pattern.search(model)), None)


def starting_output_cap(model: str | None) -> int:
    """The cap a request starts with on a wire that must name one (Anthropic's Messages API)."""
    listed = max_output_for(model)
    return listed if listed is not None else DEFAULT_MAX_OUTPUT_TOKENS


def is_cap_stop(reason: Any) -> bool:
    """Whether a provider's stop reason, in any provider's spelling, says the answer hit its cap."""
    return isinstance(reason, str) and reason in _STOPS


def capped_answer(message: Any) -> bool:
    """Whether a LangChain answer stopped at its output cap, on any provider's integration.

    Anthropic: `response_metadata.stop_reason`. OpenAI Chat Completions and Gemini:
    `response_metadata.finish_reason`. OpenAI Responses: `incomplete_details.reason`.
    """
    metadata = getattr(message, "response_metadata", None) or {}
    incomplete = metadata.get("incomplete_details") or {}
    return any(
        is_cap_stop(reason)
        for reason in (
            metadata.get("stop_reason"),
            metadata.get("finish_reason"),
            incomplete.get("reason") if isinstance(incomplete, dict) else None,
        )
    )


def operator_output_cap(env: Mapping[str, str | None]) -> int | None:
    """The cap an operator set for every answer (`BOT_MAX_OUTPUT_TOKENS`), as Claude Code's
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: never sent again larger."""
    raw = (env.get("BOT_MAX_OUTPUT_TOKENS") or "").strip()
    return int(raw) if raw.isdigit() and int(raw) > 0 else None


def whole_arguments(args: Any) -> bool:
    """Whether a call's streamed arguments are a whole JSON object."""
    if not isinstance(args, str) or not args.strip():
        return False
    try:
        return isinstance(json.loads(args), dict)
    except ValueError:
        return False


@dataclass(frozen=True)
class Escalate:
    """The same request once more, with this larger cap."""

    cap: int


@dataclass(frozen=True)
class CarryOn:
    """Carried on with the hidden note: this is the `attempt`th of `attempts`."""

    attempt: int
    attempts: int


class OutputRecovery:
    """One step's recovery: one larger resend where it helps, then up to three carry-on notes."""

    def __init__(self) -> None:
        self._escalated = False
        self._nudged = 0

    @property
    def count(self) -> int:
        return (1 if self._escalated else 0) + self._nudged

    def next(
        self, *, model: str | None, sent: int | None, fixed: bool = False
    ) -> Escalate | CarryOn | None:
        """After a capped answer: the next thing to try, or None when it is all used up.
        `sent` is the cap the capped request named, if it named one; `fixed` says an operator set it.
        """
        if not self._escalated:
            self._escalated = True
            listed = max_output_for(model)
            largest = listed if listed is not None else ESCALATED_MAX_OUTPUT_TOKENS
            if not fixed and sent is not None and sent < largest:
                return Escalate(cap=largest)
        if self._nudged >= CARRY_ON_NUDGES:
            return None
        self._nudged += 1
        return CarryOn(attempt=self._nudged, attempts=CARRY_ON_NUDGES)


class OutputLimitError(Exception):
    """A step still capped after its larger resend and every carry-on note."""

    def __init__(self, cap: int | None = None) -> None:
        super().__init__(OUTPUT_LIMIT_MESSAGE)
        self.cap = cap
