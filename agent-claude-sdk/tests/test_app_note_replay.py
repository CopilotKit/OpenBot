"""A note OpenBot adds in the person's role never starts a new turn of the replay.

OpenBot adds user-role messages the person never wrote: a reminder to say a line mid-turn, a nudge
to carry on, the room's note on steps left out (`shared/app_note.py`). The replay read every user
message as the person's request, so a reminder in the middle of a long turn became "the person's
latest message": the room anchored at it, and the person's real latest request was left out of a
replay past its budget.

Real replay functions on real AG-UI messages.
"""

import sys
from pathlib import Path

import pytest
from ag_ui.core import RunAgentInput

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.replay import REPLAY_BUDGET_TOKENS, conversation_content  # noqa: E402
from test_long_turn_replay import LATEST_REQUEST, long_turn, replayed  # noqa: E402

from context_room import LEFT_OUT_ID, read_forwarded_room  # noqa: E402

# A progress reminder, each way a note can be marked: by id, by metadata, by its words in the tags.
NOTES = {
    "id": {"id": "openbot-send-back:progress:t5", "role": "user", "content": "Say a line."},
    "metadata": {
        "id": "note-m",
        "role": "user",
        "content": "Say a line.",
        "metadata": {"openbot.appNote": {"version": 1, "kind": "progress-reminder"}},
    },
    "text": {
        "id": "note-t",
        "role": "user",
        "content": "<system-reminder>\nSay a line.\n</system-reminder>",
    },
}


def with_note(result_size, note, after):
    """The long turn of `test_long_turn_replay`, with `note` right after the message `after`."""
    messages = [
        message.model_dump(by_alias=True, exclude_none=True)
        for message in long_turn(result_size)
    ]
    at = next(index for index, message in enumerate(messages) if message["id"] == after)
    # After the step's results, where the server adds a reminder.
    while at + 1 < len(messages) and messages[at + 1]["role"] == "tool":
        at += 1
    messages.insert(at + 1, note)
    return RunAgentInput.model_validate(
        {
            "threadId": "t",
            "runId": "r",
            "state": {},
            "messages": messages,
            "tools": [],
            "context": [],
            "forwardedProps": {},
        }
    ).messages


@pytest.mark.parametrize("marked", sorted(NOTES))
def test_a_reminder_mid_turn_never_takes_the_persons_latest_request_out_of_the_replay(marked):
    thread = with_note(6_000, NOTES[marked], "step-60")
    # A budget the turn's results still overflow once cleared, so its oldest steps are left out.
    budget = REPLAY_BUDGET_TOKENS // 10
    content = conversation_content(thread, budget=budget)
    text = "\n".join(block["text"] for block in content if block["type"] == "text")
    assert "earlier steps of this task" in text or "condensed below" in text, (
        "the turn's oldest steps were left out, or the test proves nothing"
    )
    kept = {entry.get("id"): entry for entry in replayed(content)}
    assert kept.get("latest", {}).get("content") == LATEST_REQUEST, (
        "the person's latest request is replayed whole, as the message this turn answers"
    )


@pytest.mark.parametrize("marked", sorted(NOTES))
def test_the_rooms_note_follows_the_persons_request_not_a_reminder(marked):
    """The room's note on steps left out stands right after the person's request the steps came
    under, as the server puts it, never after a reminder that came between."""
    thread = with_note(300, NOTES[marked], "latest")
    room = read_forwarded_room(
        {
            "openbotContextRoom": {
                "held": {"v": 1, "cleared": [], "leftOut": ["call-000", "call-003"]}
            }
        }
    )
    entries = replayed(conversation_content(thread, recall=True, room=room))
    ids = [entry.get("id") for entry in entries]
    assert ids.index("latest") + 1 == ids.index(LEFT_OUT_ID), "the note follows the latest ask"
    # The room's own note is marked as the app's, so no reader takes it for the person.
    assert entries[ids.index(LEFT_OUT_ID)]["content"].startswith("<system-reminder>")
