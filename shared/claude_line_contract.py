"""A new Claude model is never left out of a rule its line keeps: the check every engine's tests run.

Engines name Claude models by id in a few rules (which write progress updates between tool calls,
which bind each thinking block to the history before it). When Anthropic released Opus 5.6 and
Sonnet 5.6 (21 Dec 2026), both kept what 5.5 did, but each rule named 5.5 alone. So the check reads
the real list of models, every Claude model the shipped lock offers on an engine
(shared/model-lock.json): within a line (Opus, Sonnet, Haiku, Fable, Mythos), a newer version keeps
what the version before it has, unless Anthropic says it dropped it. The TypeScript engines run the
same check (agent-langgraph-ts/test/claude-model-rules.test.ts).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Callable, Iterable

LOCK = Path(__file__).resolve().parent / "model-lock.json"

_LINE = re.compile(r"^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$")


def claude_verified(engine: str) -> list[str]:
    """The Claude models the shipped lock offers on `engine`."""
    lock = json.loads(LOCK.read_text())
    entry = lock["engines"].get(engine) or {}
    return list(((entry.get("providers") or {}).get("anthropic") or {}).get("verified") or [])


def newer_models_missed(
    verified: Iterable[str],
    rules: dict[str, Callable[[str], bool]],
    dropped: dict[str, str] | None = None,
) -> list[str]:
    """Each newer model a rule leaves out though the version before it in its line has it.

    `dropped` names a model and rule (`"claude-x-6 writes progress updates"`) Anthropic says no
    longer holds, with Anthropic's words.
    """
    lines: dict[str, list[tuple[tuple[int, int], str]]] = {}
    for model in verified:
        found = _LINE.match(model)
        if not found:
            continue
        version = (int(found.group(2)), int(found.group(3) or 0))
        lines.setdefault(found.group(1), []).append((version, model))
    missed = []
    for models in lines.values():
        models.sort()
        for (_, before), (_, after) in zip(models, models[1:]):
            for name, holds in rules.items():
                if holds(before) and not holds(after) and f"{after} {name}" not in (dropped or {}):
                    missed.append(f"{after} ({before} {name})")
    return missed
