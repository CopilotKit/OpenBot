"""App notes: the user-role messages OpenBot adds that the person never wrote, and how to tell them.

The twin of `shared/app-note.ts`, with the same names in snake case and the same behaviour, held to
the same cases (`shared/app-note-cases.json`).

OpenBot, its server and its engines add user-role messages of their own: a reminder to say a line,
a nudge to carry on, a note that the answer hit its output limit or that earlier steps were left
out, a helper's notice, a wrap-up or steer note, a check for a silent ending, a CONTINUE after a
dropped stream. Code that finds "the person's latest message" or the start of the person's turn by
role alone reads such a note as the person speaking again: it starts a new turn at the note, makes
the note the turn's task, or treats it as the person interrupting.

Claude Code marks every user-role entry its harness adds two ways: a flag on the entry its own code
reads, and `<system-reminder>` tags around the text, which the model reads. OpenBot does the same,
three ways, so a note is still known after a framework drops a field:
1. AG-UI `metadata["openbot.appNote"] = {"version": 1, "kind": "<kind>"}`;
2. the text wrapped in `<system-reminder>` tags (the whole content, or its one text part);
3. an OpenBot app-note id (`openbot-send-back:`, `openbot-silent-ending:`, `openbot:`).
Any one of the three is enough to read a user message as an app note.

Not app notes, on purpose: instruction turns (`openbot-instruction:` ids), handoff and group asks, a
helper's task, the answer to a question, and the person's own words mid-turn (`mid-turn-` ids).
They are the turn's ask.

Standard library only: every Python engine's image copies this file.
"""

from __future__ import annotations

from typing import Any

APP_NOTE_KEY = "openbot.appNote"
APP_NOTE_VERSION = 1
SYSTEM_REMINDER_OPEN = "<system-reminder>"
SYSTEM_REMINDER_CLOSE = "</system-reminder>"
APP_NOTE_ID_PREFIXES: tuple[str, ...] = (
    "openbot-send-back:",
    "openbot-silent-ending:",
    "openbot:",
)
# Ids that are never an app note, whatever the text: an instruction turn, the person mid-turn.
PERSON_ID_PREFIXES: tuple[str, ...] = (
    "openbot-instruction:",
    "mid-turn-",
)

# What JavaScript's `String.prototype.trim` strips, which Python's `str.strip` is not: so a text
# reads the same here and in the TypeScript.
_JS_TRIM = (
    "\t\n\v\f\r              "
    "    　﻿"
)


def app_note_text(text: str) -> str:
    """`text` wrapped Claude Code's way, once: already-wrapped text comes back as it is."""
    if is_app_note_text(text):
        return text
    return f"{SYSTEM_REMINDER_OPEN}\n{text}\n{SYSTEM_REMINDER_CLOSE}"


def is_app_note_text(text: Any) -> bool:
    """Whether a text is wrapped as an app note: trimmed, it opens and closes with the tags."""
    if not isinstance(text, str):
        return False
    trimmed = text.strip(_JS_TRIM)
    return trimmed.startswith(SYSTEM_REMINDER_OPEN) and trimmed.endswith(
        SYSTEM_REMINDER_CLOSE
    )


def app_note_metadata(kind: str) -> dict[str, Any]:
    """The AG-UI metadata that marks a message as an app note of `kind`."""
    return {APP_NOTE_KEY: {"version": APP_NOTE_VERSION, "kind": kind}}


def _field(message: Any, *names: str) -> Any:
    """The first of `names` a message has, read from a dict or an object."""
    for name in names:
        if isinstance(message, dict):
            if name in message:
                return message[name]
        elif hasattr(message, name):
            return getattr(message, name)
    return None


def _is_user(message: Any) -> bool:
    """A user-role message: AG-UI's and a dict's role "user", LangChain's type "human"."""
    role = _field(message, "role")
    if role is not None:
        return getattr(role, "value", role) == "user"
    return _field(message, "type") == "human"


def _marked(metadata: Any) -> bool:
    return isinstance(metadata, dict) and isinstance(metadata.get(APP_NOTE_KEY), dict)


def _has_metadata(message: Any) -> bool:
    """The marker in the message's metadata: AG-UI's `metadata`, or where LangChain keeps it
    (`additional_kwargs` or `response_metadata`, as the key itself or under `metadata`)."""
    if _marked(_field(message, "metadata")):
        return True
    for name in ("additional_kwargs", "response_metadata"):
        kept = _field(message, name)
        if isinstance(kept, dict) and (_marked(kept) or _marked(kept.get("metadata"))):
            return True
    return False


def _part_text(part: Any) -> str | None:
    """A content part's text, or None when the part is not text."""
    if isinstance(part, str):
        return part
    if _field(part, "type") != "text":
        return None
    text = _field(part, "text")
    return text if isinstance(text, str) else None


def _content_text(content: Any) -> str | None:
    """A message's text: the content itself, or its parts' joined when every part is text."""
    if isinstance(content, str):
        return content
    if isinstance(content, (list, tuple)) and content:
        texts = [_part_text(part) for part in content]
        if all(text is not None for text in texts):
            return "".join(texts)  # type: ignore[arg-type]
    return None


def is_app_note(message: Any) -> bool:
    """Whether a message is a note OpenBot added in the person's role, not the person's own words.

    Takes an AG-UI pydantic message, a plain dict, or a LangChain message. A user message is an app
    note when any one of the three marks is on it: the metadata key, an app-note id, or wrapped text.
    """
    if message is None or not _is_user(message):
        return False
    if _has_metadata(message):
        return True
    message_id = _field(message, "id")
    if isinstance(message_id, str) and message_id.startswith(APP_NOTE_ID_PREFIXES):
        return True
    # The turn's ask and the person's own words mid-turn are never notes, whatever their text: the
    # person may paste the tags, and an instruction may quote them.
    if isinstance(message_id, str) and message_id.startswith(PERSON_ID_PREFIXES):
        return False
    return is_app_note_text(_content_text(_field(message, "content")))


def is_person_message(message: Any) -> bool:
    """Whether a message is the person speaking: a user message that is not an app note."""
    return message is not None and _is_user(message) and not is_app_note(message)


def _call_ids(message: Any) -> list[str]:
    """The ids of the tool calls an assistant message makes (AG-UI, a dict, or LangChain)."""
    role = _field(message, "role")
    role = getattr(role, "value", role)
    if role is None:
        role = {"ai": "assistant"}.get(_field(message, "type"))
    if role != "assistant":
        return []
    calls = _field(message, "tool_calls", "toolCalls") or []
    ids = [_field(call, "id") for call in calls]
    return [call_id for call_id in ids if isinstance(call_id, str)]


def _result_id(message: Any) -> str | None:
    """The call a tool result answers, or None when the message is no tool result."""
    role = _field(message, "role")
    role = getattr(role, "value", role)
    if role is None:
        role = _field(message, "type")
    if role != "tool":
        return None
    call_id = _field(message, "tool_call_id", "toolCallId")
    return call_id if isinstance(call_id, str) else None


def notes_after_results(messages: list[Any]) -> list[Any]:
    """The thread with every app note that sits between a tool call and its results moved to just
    after those results. Nothing is dropped and nothing else moves.

    A provider wants a step's results straight after the step that called for them: a user message
    between the two is refused (OpenAI) or splits the results from their calls (Anthropic). Claude
    Code puts a reminder that comes up mid-step beside the step's results, never between a call and
    its result; this does the same for the notes OpenBot adds.
    """
    out: list[Any] = []
    index = 0
    while index < len(messages):
        message = messages[index]
        out.append(message)
        index += 1
        waiting = set(_call_ids(message))
        held: list[Any] = []
        while waiting and index < len(messages):
            following = messages[index]
            answered = _result_id(following)
            if answered is not None:
                waiting.discard(answered)
                out.append(following)
            elif is_app_note(following):
                held.append(following)
            else:
                break
            index += 1
        out.extend(held)
    return out
