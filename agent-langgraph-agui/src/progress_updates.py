"""A Claude model's progress updates, asked for; shown as progress lines in the turn's fold.

SOME CLAUDE MODELS WRITE THEIR LINES AS THINKING. Claude Opus 5.5, Sonnet 5.5, Fable 5, 5.1 and 5.2
and Mythos 5.1 and 5.2 write a short progress update before a tool call, and it "comes back as its
own `thinking` block with its own `signature` ... immediately before the `tool_use` ... block it
introduces" (platform.claude.com/docs/en/build-with-claude/thinking#progress-updates). Under the
default `display`, "omitted", its text is empty, so a Bot on one of them said nothing however long
the job, where every other model says the lines OpenBot's instructions ask for in plain text.

So a run on one of those models asks for them: `thinking: {"type": "adaptive", "display":
"updates"}`, with the beta header `thinking-display-updates-2026-08-18` that value needs. Under it
reasoning blocks stay empty and "any `thinking` block with non-empty text is a progress update, so
render those and nothing else". Every other model is sent what it was before.

An update is never the Bot's answer: it goes on AG-UI's reasoning channel, as a status line before
the call it introduces, with GPT's commentary by the same rule (working_lines.py). The graph's state
keeps the model's message as Claude gave it, thinking blocks and signatures intact, so the next step
sends them back unchanged as the docs require.
"""

import re

# The beta header `display: "updates"` needs; without it the value is a 400.
UPDATES_BETA = "thinking-display-updates-2026-08-18"
UPDATES_THINKING = {"type": "adaptive", "display": "updates"}

# The models that write progress updates, by id: `claude-opus-5-5`, `-5-6`, `claude-sonnet-5-5`,
# `-5-6`, `claude-fable-5`, `-5-1`, `-5-2`, `claude-mythos-5`, `-5-1`, `-5-2`. A gateway's spellings
# too: `anthropic/` ahead, a dot for the version's dash (`claude-opus-5.5`), a date after. Not Opus 5,
# Sonnet 5, Haiku, any 4.x, or a version not named here (`claude-fable-5-3`).
_WRITES_UPDATES = re.compile(
    r"^claude-(?:(?:fable|mythos)-5(?:[-.][12])?|(?:opus|sonnet)-5[-.][56])(?:-\d{8})?$",
    re.IGNORECASE,
)


def writes_progress_updates(model: str) -> bool:
    """Whether this Claude model writes progress updates as thinking blocks."""
    return bool(_WRITES_UPDATES.match(re.split(r"[/:]", model.strip())[-1]))


def anthropic_kwargs(model: str) -> dict:
    """What langchain-anthropic's `ChatAnthropic` is given to ask this model for its updates."""
    if not writes_progress_updates(model):
        return {}
    return {"thinking": dict(UPDATES_THINKING), "betas": [UPDATES_BETA]}


def asks_for_updates(model) -> bool:
    """Whether this chat model, as built for the run, asks for progress updates."""
    thinking = getattr(model, "thinking", None)
    return isinstance(thinking, dict) and thinking.get("display") == "updates"
