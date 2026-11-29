"""A word now and then on a long job: where a Python Bot reminds its model to say a line.

The Bot's instructions already ask for a line every so often on a long job. Measured live on the
AG2 and Langroid Bots, that was not enough: Claude Sonnet 5.5 wrote one line or none on a 30-step
job. Anthropic's answer for a harness whose long tool-calling turns still go quiet (Prompting
Claude Sonnet 5.5, "User-facing progress updates",
https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#user-facing-progress-updates):
count consecutive tool-calling steps that send the person no text or progress update, and after
several in a row, for example five, append a one-turn reminder after the latest tool results. Leave
each reminder in place on later requests, so the prompt cache and the model's preserved thinking
stay intact, and do not keep sending them to a turn that stays quiet, since frequent harness text
after tool results reads as a possible prompt injection.

THE RULE, the same as every other engine's (agent-langgraph-ts/src/progress-reminder.ts was the
first). A step that calls tools and says nothing is a silent step. After five in a row, the next
model call is sent the reminder right after the fifth step's results. One per silent stretch: the
count starts again only when the model says a line or the person speaks, so a job that stays quiet
hears it once, and a short job never. A run carries the whole thread, so each Bot works the places
out from the thread on every model call: they land in the same places every time, nothing is kept
between runs, and a reminder never moves once sent.

Each Bot reads its framework's messages as the kinds below, asks `reminder_places` where the
reminders go, and puts them only into what its model is sent, in the form that model takes. The
person never sees one: not in the run's events, its snapshot, or the thread.
"""

from __future__ import annotations

import re
from typing import Sequence

#: Silent tool steps in a row before the reminder, as Anthropic's example gives it.
SILENT_STEPS = 5

#: Anthropic's wording, for the person rather than "the user", with the one case where no line is
#: wanted: a run nobody is watching is told to write none while it works.
REMINDER = (
    "The person hasn't heard from you in a while: say in a few words what you're doing, then "
    "continue. If your instructions say nobody is watching this run, just continue."
)

#: The same words in the person's turn, said to be the app's and not theirs.
REMINDER_IN_TURN = (
    "(A note from the app running this conversation, not a message from the person.) " + REMINDER
)

# What each message of a thread is, for the rule.
PERSON = "person"  #: the person's own words
RESULT = "result"  #: tool results
SAID = "said"  #: the model, with words for the person, calls or not
SILENT = "silent"  #: the model calling tools and saying nothing
QUIET = "quiet"  #: the model with neither words nor calls
OTHER = "other"  #: anything else: system rows, reasoning, an empty request

_MODEL = (SAID, SILENT, QUIET)

#: OpenAI's own models, which take a system or developer message anywhere in the thread.
_OPENAI_MODEL = re.compile(r"^(?:gpt-|chatgpt-|codex-|o\d)")


def is_openai_model(model: str) -> bool:
    """Whether `model` (a bare id, without a provider prefix) is one of OpenAI's own."""
    return bool(_OPENAI_MODEL.match((model or "").strip().lower()))


def _step(first: str, second: str) -> str:
    """Two messages of the model's in a row, as one step: it said a line if either did."""
    if SAID in (first, second):
        return SAID
    if SILENT in (first, second):
        return SILENT
    return QUIET


def reminder_places(kinds: Sequence[str]) -> list[int]:
    """Where the reminders go: the index of each message a reminder follows.

    `kinds` is the thread, one kind per message. Messages of the model's that come one after
    another are one step, since some integrations stream a step's words and its calls as two
    messages. A reminder follows the last result of the step that ended a silent stretch, and is
    never put between those results and the person's own next words.
    """
    # Each step, or other message, with the index of its last message.
    units: list[tuple[str, int]] = []
    for index, kind in enumerate(kinds):
        if kind in _MODEL and units and units[-1][0] in _MODEL:
            units[-1] = (_step(units[-1][0], kind), index)
        else:
            units.append((kind, index))

    places: list[int] = []
    silent = 0
    reminded = False
    # The step whose results end with a reminder, once they are all in.
    due = False
    for position, (kind, index) in enumerate(units):
        if due and kind != RESULT:
            # Never between the results and the person's own next words: their turn starts again.
            # And only after results: a step whose calls were never answered gets none.
            if kind != PERSON and units[position - 1][0] == RESULT:
                places.append(units[position - 1][1])
            due = False
        if kind in (PERSON, SAID):
            silent = 0
            reminded = False
            continue
        if kind != SILENT:
            continue
        silent += 1
        if silent >= SILENT_STEPS and not reminded:
            due = True
            reminded = True
    # The latest results: the call about to be made is the first one sent the reminder.
    if due and units and units[-1][0] == RESULT:
        places.append(units[-1][1])
    return places
