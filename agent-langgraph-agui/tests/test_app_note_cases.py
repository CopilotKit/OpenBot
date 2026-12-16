"""App notes, read from Python the way the TypeScript reads them (`shared/app_note.py`).

Every Python engine tells the person's own words from the notes OpenBot adds in their role with
`is_person_message`. The cases are the ones `shared/app-note.ts` is held to, so a Python Bot and a
TypeScript one never read the same message differently.
"""

import sys
from pathlib import Path

import pytest

SHARED = Path(__file__).resolve().parents[2] / "shared"

sys.path.insert(0, str(SHARED))
from app_note import (  # noqa: E402
    APP_NOTE_KEY,
    SYSTEM_REMINDER_CLOSE,
    SYSTEM_REMINDER_OPEN,
    app_note_metadata,
    app_note_text,
    is_app_note,
    is_app_note_text,
    is_person_message,
    notes_after_results,
)

# The design's table of cases, each `(message, is an app note)`, as JSON shapes.
CASES = [
    ({"role": "user", "id": "p1", "content": "Book the flight"}, False),
    ({"role": "user", "id": "openbot-send-back:progress:t5", "content": "x"}, True),
    ({"role": "user", "id": "openbot-silent-ending:r1", "content": "x"}, True),
    ({"role": "user", "id": "openbot:context-room:left-out", "content": "x"}, True),
    (
        {
            "role": "user",
            "id": "p2",
            "content": "x",
            "metadata": {"openbot.appNote": {"version": 1, "kind": "carry-on"}},
        },
        True,
    ),
    (
        {
            "role": "user",
            "id": "p3",
            "content": "<system-reminder>\nPlease continue.\n</system-reminder>",
        },
        True,
    ),
    (
        {
            "role": "user",
            "id": "p4",
            "content": [
                {"type": "text", "text": "<system-reminder>\nx\n</system-reminder>"}
            ],
        },
        True,
    ),
    (
        {"role": "user", "id": "p5", "content": "I wrote <system-reminder> in my message"},
        False,
    ),
    (
        {"role": "user", "id": "openbot-instruction:routine-run:1", "content": "Run the brief"},
        False,
    ),
    ({"role": "user", "id": "mid-turn-abc", "content": "also check Tuesday"}, False),
    (
        {
            "role": "user",
            "id": "mid-turn-def",
            "content": "<system-reminder>\nmy own words\n</system-reminder>",
        },
        False,
    ),
    (
        {
            "role": "user",
            "id": "openbot-instruction:routine-run:2",
            "content": "<system-reminder>\nRun the brief\n</system-reminder>",
        },
        False,
    ),
    ({"role": "assistant", "id": "openbot-send-back:x", "content": "x"}, False),
    (
        {
            "role": "tool",
            "id": "t1",
            "toolCallId": "c1",
            "content": "<system-reminder>\nx\n</system-reminder>",
        },
        False,
    ),
]


def _ag_ui(message):
    """The case as the AG-UI pydantic message an engine is handed."""
    from ag_ui.core import AssistantMessage, ToolMessage, UserMessage

    kind = {"user": UserMessage, "assistant": AssistantMessage, "tool": ToolMessage}
    return kind[message["role"]].model_validate(message)


def _langchain(message):
    """The case as the LangChain message a LangGraph engine reads, the metadata where it keeps it."""
    from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

    extra = (
        {"additional_kwargs": {"metadata": message["metadata"]}}
        if "metadata" in message
        else {}
    )
    if message["role"] == "user":
        return HumanMessage(id=message["id"], content=message["content"], **extra)
    if message["role"] == "assistant":
        calls = [
            {"id": call["id"], "name": call["function"]["name"], "args": {}}
            for call in message.get("toolCalls", [])
        ]
        return AIMessage(id=message["id"], content=message["content"], tool_calls=calls, **extra)
    return ToolMessage(
        id=message["id"], content=message["content"], tool_call_id=message["toolCallId"]
    )


@pytest.mark.parametrize("message,expected", CASES)
@pytest.mark.parametrize("shape", ["dict", "ag-ui", "langchain"])
def test_each_case_reads_the_same_in_every_shape(message, expected, shape):
    read = {"dict": dict, "ag-ui": _ag_ui, "langchain": _langchain}[shape](message)
    assert is_app_note(read) is expected
    assert is_person_message(read) is (message["role"] == "user" and not expected)


def _call(call_id):
    return {"id": call_id, "type": "function", "function": {"name": "read", "arguments": "{}"}}


NOTE = {"role": "user", "id": "n1", "content": app_note_text("Say a line.")}
STEP = [
    {"role": "user", "id": "u1", "content": "Read both"},
    {"role": "assistant", "id": "a1", "content": "", "toolCalls": [_call("c1"), _call("c2")]},
    NOTE,
    {"role": "tool", "id": "t1", "toolCallId": "c1", "content": "one"},
    {"role": "user", "id": "n2", "content": "x", "metadata": app_note_metadata("progress")},
    {"role": "tool", "id": "t2", "toolCallId": "c2", "content": "two"},
    {"role": "assistant", "id": "a2", "content": "Done."},
]


@pytest.mark.parametrize("shape", ["dict", "ag-ui", "langchain"])
def test_a_note_between_calls_and_results_moves_to_just_after_the_results(shape):
    """A provider wants a step's results straight after its calls. Nothing is dropped."""
    read = {"dict": dict, "ag-ui": _ag_ui, "langchain": _langchain}[shape]
    moved = notes_after_results([read(message) for message in STEP])
    ids = [message["id"] if isinstance(message, dict) else message.id for message in moved]
    assert ids == ["u1", "a1", "t1", "t2", "n1", "n2", "a2"]


def test_the_persons_words_between_a_call_and_its_result_stay_where_they_are():
    """Only the app's notes move: the person's message is theirs to place, and stops the search."""
    person = {"role": "user", "id": "mid-turn-1", "content": "also check Tuesday"}
    thread = [STEP[0], STEP[1], person, STEP[3], STEP[5]]
    assert notes_after_results(thread) == thread


def test_a_note_built_here_reads_as_one_however_it_travels():
    text = app_note_text("Please continue.")
    assert text == f"{SYSTEM_REMINDER_OPEN}\nPlease continue.\n{SYSTEM_REMINDER_CLOSE}"
    # Wrapped once: a note wrapped again comes back as it is.
    assert app_note_text(text) == text
    assert is_app_note_text(f"  {text}\n")
    assert not is_app_note_text("Please continue.")
    assert app_note_metadata("carry-on") == {
        APP_NOTE_KEY: {"version": 1, "kind": "carry-on"}
    }
    # The text alone is enough once a framework drops the id and the metadata.
    assert is_app_note({"role": "user", "content": text})
    # The metadata alone, when the text was rewritten and the id replaced.
    assert is_app_note(
        {"role": "user", "id": "x", "content": "y", "metadata": app_note_metadata("steer")}
    )
    # A picture beside the text is the person's: only a message all of text can be a note.
    assert not is_app_note(
        {
            "role": "user",
            "content": [
                {"type": "text", "text": text},
                {"type": "image", "source": {"type": "url", "value": "https://x/y.png"}},
            ],
        }
    )
