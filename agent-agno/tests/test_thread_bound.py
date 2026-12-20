"""A long thread replays its newest messages, and the process does not keep what it replayed.

Before the harness read the whole thread, a run carried one message: it could not outgrow the
model's context window, and the run Agno stored was that one message. Sent whole on every turn, a
long thread would fail every turn once it outgrew the window, and a store that kept every run would
hold the thread once per turn, for as long as the process lives.
"""

import importlib
import json
import sys
from pathlib import Path

from agno.db.base import SessionType
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from harness_contract import conversation, fake_provider, openai_environment, run_events

TOKEN = "contract-token"
# The most the contract model replays, in characters: litellm does not know `contract-model`, so it
# gets `REPLAY_BUDGET_TOKENS` (100K) at `CHARS_PER_TOKEN` (the table's worst rate, 1.5). Written
# out so a change to either is a change to this test too.
BUDGET_CHARS = 150_000


def _runs(monkeypatch, *bodies):
    with fake_provider() as (base, seen):
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        for key, value in openai_environment(base).items():
            monkeypatch.setenv(key, value)

        from src import main

        main = importlib.reload(main)
        client = TestClient(main.app)
        for body in bodies:
            response = client.post("/agui", json=body, headers={"x-openbot-agent-token": TOKEN})
            assert response.status_code == 200
            types = [e["type"] for e in run_events(response.text) if e["type"].startswith("RUN_")]
            assert types == ["RUN_STARTED", "RUN_FINISHED"], response.text
    return main, seen


def _thread(*turns):
    run = conversation()
    run["messages"] = run["messages"][:2] + [
        {"id": f"m{index}", "role": role, "content": content, **extra}
        for index, (role, content, extra) in enumerate(
            turn if len(turn) == 3 else (*turn, {}) for turn in turns
        )
    ]
    return run


def _sent(seen):
    return json.dumps(seen[-1])


def _shown(sent: str, *markers: str) -> dict[str, bool]:
    """Which markers the request carries. Compared as a dict, so a failure names the marker and
    pytest does not diff a request of a million characters."""
    return {marker: marker in sent for marker in markers}


def test_a_thread_over_the_budget_replays_its_newest_messages(monkeypatch):
    turns = []
    for index in range(400):
        turns.append(("user", f"QUESTION_{index:03d} " + "q" * 2000))
        turns.append(("assistant", f"ANSWER_{index:03d} " + "a" * 2000))
    turns.append(("user", "LATEST_QUESTION"))
    _, seen = _runs(monkeypatch, _thread(*turns))
    sent = _sent(seen)
    # The role and the tools are never what gives way, and the Bot is told it is not the whole
    # thread.
    assert _shown(
        sent,
        "LATEST_QUESTION",
        "ANSWER_399",
        "QUESTION_000",
        "CONTRACT_STANDING_ROLE_7f3a",
        "CONTRACT_GRANTED_TOOLS_7f3a",
        "not shown",
    ) == {
        "LATEST_QUESTION": True,
        "ANSWER_399": True,
        "QUESTION_000": False,
        "CONTRACT_STANDING_ROLE_7f3a": True,
        "CONTRACT_GRANTED_TOOLS_7f3a": True,
        "not shown": True,
    }
    assert len(sent) < 2 * BUDGET_CHARS, len(sent)
    # Before the history starts.
    assert sent.index("not shown") < sent.index("QUESTION_")


def test_the_bound_never_separates_a_tool_call_from_its_result(monkeypatch):
    budget = BUDGET_CHARS
    call = {
        "id": "call-big",
        "type": "function",
        "function": {"name": "lookup", "arguments": json.dumps({"q": "x" * int(budget * 0.3)})},
    }
    _, seen = _runs(
        monkeypatch,
        _thread(
            ("user", "OLD_QUESTION"),
            ("user", "TOOL_QUESTION"),
            # Newest first, the result fits the budget and its call does not: keeping the newest
            # messages that fit would keep a result whose call is gone.
            ("assistant", "", {"toolCalls": [call]}),
            ("tool", "RESULT_BIG " + "r" * int(budget * 0.8), {"toolCallId": "call-big"}),
            ("assistant", "AFTER_TOOL"),
            ("user", "LATEST_QUESTION"),
        ),
    )
    # The answer after the tool goes too, because a replay opens with a question.
    assert _shown(
        _sent(seen),
        "LATEST_QUESTION",
        "AFTER_TOOL",
        "RESULT_BIG",
        "call-big",
        "OLD_QUESTION",
        "not shown",
    ) == {
        "LATEST_QUESTION": True,
        "AFTER_TOOL": False,
        "RESULT_BIG": False,
        "call-big": False,
        "OLD_QUESTION": False,
        "not shown": True,
    }


def test_the_bound_keeps_everything_from_the_latest_user_message_on(monkeypatch):
    """The person's newest message, and the tool calls and results a turn has made since, are what
    the Bot is answering. They are replayed whole even when they alone are over the budget."""
    budget = BUDGET_CHARS
    call = {
        "id": "call-tail",
        "type": "function",
        "function": {"name": "lookup", "arguments": "{}"},
    }
    _, seen = _runs(
        monkeypatch,
        _thread(
            ("user", "OLD_QUESTION"),
            ("assistant", "OLD_ANSWER"),
            ("user", "LATEST_QUESTION " + "l" * int(budget * 0.6)),
            ("assistant", "", {"toolCalls": [call]}),
            ("tool", "TAIL_RESULT " + "t" * int(budget * 0.6), {"toolCallId": "call-tail"}),
            ("assistant", "TAIL_ANSWER"),
        ),
    )
    kept = ("LATEST_QUESTION", "call-tail", "TAIL_RESULT", "TAIL_ANSWER", "not shown")
    gone = ("OLD_QUESTION", "OLD_ANSWER")
    assert _shown(_sent(seen), *kept, *gone) == {
        **{marker: True for marker in kept},
        **{marker: False for marker in gone},
    }


def test_the_replay_starts_on_a_question(monkeypatch):
    """Anthropic and Gemini refuse a conversation that opens with the assistant."""
    question = "q" * int(BUDGET_CHARS * 0.4)
    _, seen = _runs(
        monkeypatch,
        _thread(
            ("user", "Q1 " + question),
            ("assistant", "A1"),
            ("user", "Q2 " + question),
            ("assistant", "A2"),
            ("user", "Q3 " + question),
            ("assistant", "A3"),
            ("user", "LATEST_QUESTION"),
        ),
    )
    conversation = [m for m in seen[-1]["messages"] if m["role"] != "system"]
    assert conversation[0]["role"] == "user"
    assert conversation[0]["content"].startswith("Q2 ")


def test_the_budget_is_half_the_models_window_and_never_more_than_the_cap():
    from src.conversation import CHARS_PER_TOKEN, REPLAY_BUDGET_TOKENS, replay_budget

    assert REPLAY_BUDGET_TOKENS * CHARS_PER_TOKEN == BUDGET_CHARS
    # litellm's own registry: gpt-4o-mini takes 128K, so a 100K replay would leave it no room.
    assert replay_budget("openai/gpt-4o-mini") == 64_000
    assert replay_budget("openai/gpt-5.5") == REPLAY_BUDGET_TOKENS
    # An endpoint's own model, which litellm has never heard of.
    assert replay_budget("openai/qwen/qwen3-8b") == REPLAY_BUDGET_TOKENS


def test_a_model_litellm_has_no_window_for_replays_half_its_real_window(monkeypatch):
    """gpt-oss on Bedrock's OpenAI-compatible address ('openai/openai.gpt-oss-120b-1:0') is a model
    litellm has no entry for, so a run replayed 100,000 tokens into a 128,000 window. The shared
    table (`windows` in shared/model-call-policy.json) knows it, so half of it is replayed."""
    from src.conversation import replay_budget

    monkeypatch.setenv("OPENAI_BASE_URL", "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1")
    assert replay_budget("openai/openai.gpt-oss-120b-1:0") == 64_000


GATEWAY = "http://openbot.internal:3000/api/model-provider"


def test_a_grok_or_haiku_5_5_run_replays_half_claude_codes_point(monkeypatch):
    """Past a prompt size xAI bills every token of a Grok 4 request higher (200,000), and Anthropic
    every token of a Claude Haiku 5.5 one (100,000). Both keep Claude Code's rule, on a key at the
    provider's own address and through OpenBot's gateway, whose address names no provider: the
    replay is half the compaction point (367,000 on the 400,000 auto window), as Claude Code compacts
    near 400K (code.claude.com/docs/en/model-config, read 12 Dec 2026)."""
    from src.conversation import replay_budget

    runs = [
        ("xai/grok-4.3", {}),
        ("openai/grok-4.3", {"OPENAI_BASE_URL": "https://api.x.ai/v1"}),
        ("openai/grok-4.3", {"OPENAI_BASE_URL": f"{GATEWAY}/v1"}),
    ]
    for model_id, env in runs:
        for name in ("OPENAI_BASE_URL", "OPENAI_API_BASE", "ANTHROPIC_BASE_URL"):
            monkeypatch.delenv(name, raising=False)
        for name, value in env.items():
            monkeypatch.setenv(name, value)
        assert replay_budget(model_id) == 183_500, (model_id, env)
    for env in ({}, {"ANTHROPIC_BASE_URL": f"{GATEWAY}/anthropic"}):
        for name in ("OPENAI_BASE_URL", "OPENAI_API_BASE", "ANTHROPIC_BASE_URL"):
            monkeypatch.delenv(name, raising=False)
        for name, value in env.items():
            monkeypatch.setenv(name, value)
        assert replay_budget("anthropic/claude-haiku-5-5") == 183_500


def test_the_store_keeps_no_finished_run(monkeypatch):
    """A run that finished is never read back, and each one now carries the whole thread."""
    first = conversation(run_id="run-1")
    second = conversation(run_id="run-2")
    second["messages"] += [
        {"id": "a2", "role": "assistant", "content": "ok"},
        {"id": "u3", "role": "user", "content": "And again?"},
    ]
    main, _ = _runs(monkeypatch, first, second)
    session = main.agent.db.get_session(
        session_id="contract-thread", session_type=SessionType.AGENT
    )
    assert session is not None, "the session itself is kept: it is what a thread's runs belong to"
    assert not session.runs


# A note OpenBot adds in the person's role mid-turn (shared/app_note.py), marked by its id only, as
# the server marks a progress reminder.
REMINDER = ("user", "REMINDER_NOTE", {"id": "openbot-send-back:progress:t1"})


def test_a_reminder_mid_turn_is_not_where_the_persons_turn_starts(monkeypatch):
    """The replay keeps everything from the person's latest message on. A reminder OpenBot added
    mid-turn is no new message of theirs: read as one, the replay started at the reminder, and the
    request the whole turn answers was left out."""
    budget = BUDGET_CHARS
    first = {"id": "call-1", "type": "function", "function": {"name": "lookup", "arguments": "{}"}}
    second = {"id": "call-2", "type": "function", "function": {"name": "lookup", "arguments": "{}"}}
    _, seen = _runs(
        monkeypatch,
        _thread(
            ("user", "OLD_QUESTION"),
            ("assistant", "OLD_ANSWER"),
            ("user", "LATEST_QUESTION " + "l" * int(budget * 0.2)),
            ("assistant", "", {"toolCalls": [first]}),
            ("tool", "FIRST_RESULT " + "f" * int(budget * 0.5), {"toolCallId": "call-1"}),
            REMINDER,
            ("assistant", "", {"toolCalls": [second]}),
            ("tool", "SECOND_RESULT " + "s" * int(budget * 0.6), {"toolCallId": "call-2"}),
            ("assistant", "TAIL_ANSWER"),
        ),
    )
    sent = _sent(seen)
    kept = ("LATEST_QUESTION", "FIRST_RESULT", "REMINDER_NOTE", "SECOND_RESULT", "TAIL_ANSWER")
    assert _shown(sent, *kept, "OLD_QUESTION") == {
        **{marker: True for marker in kept},
        "OLD_QUESTION": False,
    }


def test_the_runs_context_goes_on_the_persons_message_not_a_note_after_it(monkeypatch):
    """The run's context (learned skills, the person's memory) rides on the person's newest
    message. A note OpenBot added after it is not theirs, and keeps its mark as a note."""
    call = {"id": "call-1", "type": "function", "function": {"name": "lookup", "arguments": "{}"}}
    run = _thread(
        ("user", "LATEST_QUESTION"),
        ("assistant", "", {"toolCalls": [call]}),
        ("tool", "THE_RESULT", {"toolCallId": "call-1"}),
        REMINDER,
    )
    run["context"] = [{"description": "Run context", "value": "RUN_CONTEXT_7f3a"}]
    _, seen = _runs(monkeypatch, run)
    users = [m for m in seen[-1]["messages"] if m["role"] == "user"]
    carrying = [json.dumps(m) for m in users if "RUN_CONTEXT_7f3a" in json.dumps(m)]
    assert len(carrying) == 1 and "LATEST_QUESTION" in carrying[0], carrying
    note = next(json.dumps(m) for m in users if "REMINDER_NOTE" in json.dumps(m))
    assert "<system-reminder>" in note, "the note reaches the model marked as OpenBot's"
