"""Claude's thinking goes back to it on every later step and turn, the AG-UI way.

Each step of a turn is a run of its own: the run ends at the step's calls, the server runs them and
sends the whole thread back. This harness carries a step on in the Claude Code query that made it,
and Claude Code keeps the step's thinking there itself. The person's next message was always a new
query, sent the whole thread as one labelled message (`replay`): none of the thinking before it, and
nothing of the conversation as Claude Code had sent it, so nothing of it read from the cache either.

Now each step's content goes out with its message as a REASONING_ENCRYPTED_VALUE in OpenBot's one
format (`shared/reasoning_carry.py`), and a new turn goes on in the Claude Code session the last one
ended in, where that session still holds the thread (`session.py`).

Run on the real Claude Code this harness ships, through the harness's own routes, against a stand-in
for the Messages API that refuses a thinking block it never signed (`shared/reasoning_contract.py`).
Each run's events are applied to the thread as AG-UI's client applies them, and the next run is sent
that thread, as the server sends it.
"""

import importlib
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from harness_contract import run_events  # noqa: E402
from reasoning_carry import artefact, read_artefact  # noqa: E402
from reasoning_contract import (  # noqa: E402
    WEATHER,
    fake_reasoning_provider,
    label,
    pending_calls,
    reasoning_environment,
    run_two_turns,
    sent_back,
    thread_after,
)

TOKEN = "contract-token"
HEADERS = {"x-openbot-agent-token": TOKEN}
ASKED = {"id": "u1", "role": "user", "content": "What is the weather in Lima?"}
FOLLOW_UP = {"id": "u2", "role": "user", "content": "And tomorrow?"}
RESULT = '{"temp_c": 11, "conditions": "light rain"}'


@pytest.fixture
def app_for(monkeypatch, tmp_path):
    """The harness's app, started as its container starts it, with `environment`'s provider.

    `server` names the machine it runs on: another name is another replica, with a disk of its own
    and nothing in memory from the first."""

    def build(environment, server="one"):
        for name, value in environment.items():
            if name.startswith("ANTHROPIC_"):
                monkeypatch.setenv(name, value)
        monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
        monkeypatch.delenv("ENABLE_TOOL_SEARCH", raising=False)
        monkeypatch.setenv("CLAUDE_CODE_MAX_RETRIES", "0")
        home = tmp_path if server == "one" else tmp_path / server
        home.mkdir(parents=True, exist_ok=True)
        monkeypatch.setenv("HOME", str(home))
        monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(home / ".claude"))
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        from src import main

        return importlib.reload(main).app

    return build


def turn(client, thread_id, messages, model="claude-opus-5-5", path="/model", seen=None, tools=None):
    """One turn, carried as the server carries it: run, apply the events, answer the calls left,
    run again. The thread after it. On the model endpoint unless `path` says the full Bot's. Every
    event the runs sent is added to `seen`, where given."""
    thread = messages
    for step in range(6):
        response = client.post(
            path,
            headers=HEADERS,
            json={
                "threadId": thread_id,
                "runId": f"{thread_id}-{len(messages)}-{step}",
                "state": {},
                "messages": thread,
                "tools": tools or [WEATHER],
                "context": [],
                "forwardedProps": {"openbotModel": {"model": model}},
            },
        )
        assert response.status_code == 200, response.text
        events = run_events(response.text)
        if seen is not None:
            seen.extend(events)
        assert [e for e in events if e.get("type") == "RUN_ERROR"] == []
        thread = thread_after(thread, events)
        pending = pending_calls(thread)
        if not pending:
            return thread
        thread = [*thread, *({"id": f"result-{c}", "role": "tool", "toolCallId": c, "content": RESULT} for c in pending)]
    raise AssertionError("the turn never ended")


def plain(messages):
    """Messages without the cache marks Claude Code moves along the conversation each request:
    they say where to cache and are not content the prefix check compares."""
    return json.loads(
        json.dumps(messages), object_hook=lambda o: {k: v for k, v in o.items() if k != "cache_control"}
    )


def assistant_steps(body):
    return [m for m in body["messages"] if m.get("role") == "assistant" and isinstance(m.get("content"), list)]


def test_every_step_and_the_next_turn_send_claudes_thinking_back(app_for):
    result = run_two_turns(app_for, "anthropic", token=TOKEN, warm=True)
    requests = result["requests"]
    assert [r.get("refused") for r in requests if r.get("refused")] == []
    assert len(requests) == 4, [r["path"] for r in requests]
    # Within the turn Claude Code's own query carries each step's thinking; the next turn goes on
    # in the session the first one ended in, with every step's thinking where Claude wrote it.
    assert [sent_back(r) for r in requests] == [
        [],
        ["sig-1"],
        ["sig-1", "sig-2"],
        ["sig-1", "sig-2", "sig-3"],
    ]
    shapes = [[b["type"] for b in m["content"]] for m in assistant_steps(requests[3]["body"])]
    assert shapes == [["thinking", "tool_use"], ["thinking", "tool_use"], ["thinking", "text"]]
    # The second turn starts with the first turn's messages exactly as they were sent: the prefix
    # the thinking is bound to, and the one the prompt cache keys on.
    first_turn = plain(requests[2]["body"]["messages"])
    second_turn = plain(requests[3]["body"]["messages"])
    assert second_turn[: len(first_turn)] == first_turn
    assert "And tomorrow?" in json.dumps(second_turn[len(first_turn) :])
    # The thread holds every step's value on the step's own message, in OpenBot's one format.
    steps = [m for m in result["first"] if m.get("role") == "assistant"]
    assert len(steps) == 3
    for message in steps:
        value = read_artefact(message.get("encryptedValue"))
        assert value is not None and value["family"] == "anthropic", message
        assert [label(p.get("signature")) for p in value["parts"] if p["type"] == "thinking"]
    # And no value is ever quoted back to the model as text.
    assert all("openbot.reasoning" not in json.dumps(r["body"]) for r in requests)


@pytest.mark.parametrize("path", ["/model", "/"])
def test_the_next_turn_on_another_server_sends_claudes_thinking_back(app_for, path):
    """The person's next message reaches another replica (or the same one, restarted), which has
    neither the first's disk nor its memory: only the thread, as the server sends it back. The turn
    still goes on in Claude Code's own session, every step's thinking with it, signed as Claude
    wrote it, after the first turn's messages exactly as they were sent."""
    with fake_reasoning_provider() as (base, requests):
        environment = reasoning_environment("anthropic", base)
        with TestClient(app_for(environment, server="one")) as client:
            first = turn(client, "moved", [ASKED], path=path)
        with TestClient(app_for(environment, server="two")) as client:
            turn(client, "moved", [*first, FOLLOW_UP], path=path)
    assert [r.get("refused") for r in requests if r.get("refused")] == []
    assert [sent_back(r) for r in requests] == [
        [],
        ["sig-1"],
        ["sig-1", "sig-2"],
        ["sig-1", "sig-2", "sig-3"],
    ]
    first_turn = plain(requests[2]["body"]["messages"])
    second_turn = plain(requests[3]["body"]["messages"])
    assert second_turn[: len(first_turn)] == first_turn
    assert "And tomorrow?" in json.dumps(second_turn[len(first_turn) :])
    # The thread holds it the AG-UI way: on the turn's last message, in the step's own value, which
    # still reads as that step's reasoning to any engine.
    last = [m for m in first if m.get("role") == "assistant"][-1]
    value = read_artefact(last.get("encryptedValue"))
    assert value["family"] == "anthropic" and [label(p.get("signature")) for p in value["parts"] if p["type"] == "thinking"] == ["sig-3"]
    assert value["session"]["turn"] == 0


def test_a_route_off_the_messages_api_still_goes_on_in_its_session(app_for, monkeypatch):
    """Claude Code on Amazon Bedrock, Google Cloud or Microsoft Foundry: no step value in the
    Messages API's format for other engines, but the next turn on another server still goes on in
    Claude Code's own session, which sends every step's thinking back itself (thinking is a model
    capability on every provider, code.claude.com/docs/en/feature-availability). Stood in for by the
    route check saying "not the Messages API"; the provider stand-in is the same."""
    from src import adapter, session

    monkeypatch.setattr(session, "thinking_family", lambda model: None)
    monkeypatch.setattr(adapter, "thinking_family", lambda model: None)
    with fake_reasoning_provider() as (base, requests):
        environment = reasoning_environment("anthropic", base)
        with TestClient(app_for(environment, server="one")) as client:
            first = turn(client, "other-cloud", [ASKED])
        with TestClient(app_for(environment, server="two")) as client:
            turn(client, "other-cloud", [*first, FOLLOW_UP])
    assert sent_back(requests[-1]) == ["sig-1", "sig-2", "sig-3"]
    last = read_artefact([m for m in first if m.get("role") == "assistant"][-1].get("encryptedValue"))
    assert last["parts"] == [] and last["session"]["turn"] == 0


def test_the_turn_after_an_error_goes_on_in_the_session_on_another_server(app_for):
    """A turn that ends on the provider's error (over capacity, after two steps) still hands the
    session on with the steps the caller holds; the person's next message, on another server, goes
    on in it with both steps' thinking, as Claude Code goes on after an API error and the Agent SDK
    resumes after an error result."""
    steps = [{"call": True}, {"call": True}, {"overloaded": True}, {"text": "Dry tomorrow."}]
    with fake_reasoning_provider(steps) as (base, requests):
        environment = reasoning_environment("anthropic", base)
        thread = [ASKED]
        with TestClient(app_for(environment, server="one")) as client:
            for step in range(4):
                response = client.post(
                    "/model",
                    headers=HEADERS,
                    json={
                        "threadId": "failed",
                        "runId": f"failed-{step}",
                        "state": {},
                        "messages": thread,
                        "tools": [WEATHER],
                        "context": [],
                        "forwardedProps": {"openbotModel": {"model": "claude-opus-5-5"}},
                    },
                )
                events = run_events(response.text)
                thread = thread_after(thread, events)
                if any(e.get("type") == "RUN_ERROR" for e in events):
                    break
                pending = pending_calls(thread)
                thread = [*thread, *({"id": f"result-{c}", "role": "tool", "toolCallId": c, "content": RESULT} for c in pending)]
            assert any(e.get("type") == "RUN_ERROR" for e in events)
        with TestClient(app_for(environment, server="two")) as client:
            turn(client, "failed", [*thread, FOLLOW_UP])
    assert sent_back(requests[-1]) == ["sig-1", "sig-2"]
    assert "And tomorrow?" in json.dumps(requests[-1]["body"]["messages"][-1])


def sessionless(thread):
    """The thread as a caller that keeps no values sends it back."""
    return [{k: v for k, v in m.items() if k != "encryptedValue"} for m in thread]


def test_the_same_server_goes_on_when_the_caller_sends_no_values(app_for):
    """A caller that drops the values still gets the next turn in the session where the process
    that ran the first one takes it: it keeps what it sent."""
    with fake_reasoning_provider() as (base, requests):
        with TestClient(app_for(reasoning_environment("anthropic", base))) as client:
            first = turn(client, "dropped", [ASKED])
            turn(client, "dropped", [*sessionless(first), FOLLOW_UP])
    assert sent_back(requests[-1]) == ["sig-1", "sig-2", "sig-3"]


def tampered(thread):
    """The thread with its last message's session part changed after it was signed."""
    changed = json.loads(json.dumps(thread))
    last = [m for m in changed if m.get("role") == "assistant"][-1]
    value = json.loads(last["encryptedValue"])
    value["session"]["data"] = value["session"]["data"][:-8] + "AAAAAAA="
    last["encryptedValue"] = json.dumps(value)
    return changed


@pytest.mark.parametrize("how", ["changed", "another thread's"])
def test_a_session_this_harness_did_not_write_for_the_thread_is_replayed(app_for, how):
    """Claude Code is only ever handed a transcript this harness wrote, for this thread: a changed
    part, or one signed for another thread, is replayed from the thread as before."""
    with fake_reasoning_provider() as (base, requests):
        environment = reasoning_environment("anthropic", base)
        with TestClient(app_for(environment, server="one")) as client:
            first = turn(client, "written", [ASKED])
        thread_id = "written" if how == "changed" else "another"
        sent = tampered(first) if how == "changed" else first
        with TestClient(app_for(environment, server="two")) as client:
            turn(client, thread_id, [*sent, FOLLOW_UP])
    last = requests[-1]["body"]["messages"]
    assert assistant_steps(requests[-1]["body"]) == []
    assert "Continue this conversation" in json.dumps(last)


def test_a_turn_too_large_to_carry_says_so(app_for, monkeypatch):
    """A turn whose session doesn't fit its messages is not carried, and the caller is told so in
    the AG-UI way, a CUSTOM event OpenBot counts for the agents' alert: never only a log line. Its
    next turn is replayed, as before."""
    from src import session

    monkeypatch.setattr(session, "PART_CHARS", 16)
    seen = []
    with fake_reasoning_provider() as (base, requests):
        environment = reasoning_environment("anthropic", base)
        with TestClient(app_for(environment, server="one")) as client:
            first = turn(client, "large", [ASKED], seen=seen)
        with TestClient(app_for(environment, server="two")) as client:
            turn(client, "large", [*first, FOLLOW_UP])
    said = [e for e in seen if e.get("type") == "CUSTOM" and e.get("name") == "openbot.reasoning-not-carried"]
    assert [e.get("value") for e in said] == [{"reason": "too_large"}]
    # Nothing half-carried: no message holds a part, and the next turn was replayed.
    assert all("session" not in (read_artefact(m.get("encryptedValue")) or {}) for m in first)
    assert assistant_steps(requests[-1]["body"]) == []


def test_a_turn_after_an_edit_is_replayed_from_the_thread(app_for):
    """The session goes on only while it holds the thread. A person who edits an earlier message
    gets a turn answered from the thread as it now is, never from a session that holds the old
    words."""
    with fake_reasoning_provider() as (base, requests):
        with TestClient(app_for(reasoning_environment("anthropic", base))) as client:
            first = turn(client, "edited", [ASKED])
            edited = [{**ASKED, "content": "What is the weather in Cusco?"}, *first[1:], FOLLOW_UP]
            turn(client, "edited", edited)
    last = requests[-1]["body"]["messages"]
    assert assistant_steps(requests[-1]["body"]) == []
    assert "Cusco" in json.dumps(last) and "Continue this conversation" in json.dumps(last)


def gpt_step(message_id, words):
    """A step another engine answered on GPT, as the thread holds it: its words, and its reasoning
    item as OpenBot's format carries it (family `responses`), which only OpenAI may be sent."""
    value = artefact(
        "responses",
        "gpt-6.1-sol",
        [{"type": "reasoning", "id": "rs_gpt", "summary": [], "encrypted_content": GPT_REASONING}],
    )
    return {"id": message_id, "role": "assistant", "content": words, "encryptedValue": value}


GPT_REASONING = "Z3B0LXJlYXNvbmluZy1vbmx5LW9wZW5haS1yZWFkcy10aGlz"


def test_switching_claude_models_keeps_sending_the_thinking(app_for):
    """Anthropic: on a switch between Claude models, keep sending the whole conversation, thinking
    included; the API drops what the new model can't read, with no error and no bill, and reads it
    again on the switch back (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking,
    "Switch models and back"). Opus 5.5, then Sonnet 5.5, then Opus 5.5 again."""
    steps = [{"call": True}, {"text": "Rain in Lima."}, {"text": "Dry tomorrow."}, {"text": "Warm on Sunday."}]
    with fake_reasoning_provider(steps) as (base, requests):
        with TestClient(app_for(reasoning_environment("anthropic", base))) as client:
            first = turn(client, "switch", [ASKED], model="claude-opus-5-5")
            second = turn(client, "switch", [*first, FOLLOW_UP], model="claude-sonnet-5-5")
            third = turn(
                client,
                "switch",
                [*second, {"id": "u3", "role": "user", "content": "And on Sunday?"}],
                model="claude-opus-5-5",
            )
    assert [r.get("refused") for r in requests if r.get("refused")] == []
    assert third[-1]["role"] == "assistant" and third[-1]["content"] == "Warm on Sunday."
    assert [r["body"]["model"] for r in requests] == ["claude-opus-5-5", "claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]
    # The session keeps every block, so none is lost for good: back on Opus, Opus's own blocks go
    # back again. Claude Code itself leaves another Claude model's blocks out of each request (here
    # Opus's on Sonnet's request, which Sonnet 5.5 can't read anyway, and Sonnet's on Opus's).
    assert [sent_back(r) for r in requests] == [[], ["sig-1"], [], ["sig-1", "sig-2"]]


def test_another_providers_reasoning_never_reaches_claude(app_for):
    """A thread holding a GPT step's reasoning, from another engine, reaches this Bot: nothing of it
    is sent to Claude (AG-UI: an encrypted value goes to the producer that issued it and no other),
    and Claude answers."""
    thread = [ASKED, gpt_step("gpt-1", "Light rain in Lima today."), FOLLOW_UP]
    with fake_reasoning_provider([{"text": "Dry tomorrow."}]) as (base, requests):
        with TestClient(app_for(reasoning_environment("anthropic", base))) as client:
            after = turn(client, "foreign", thread)
    assert after[-1]["content"] == "Dry tomorrow."
    sent = json.dumps([r["body"] for r in requests])
    assert GPT_REASONING not in sent and "openbot.reasoning" not in sent and "rs_gpt" not in sent
    # Its words are the conversation's, and reach Claude as such.
    assert "Light rain in Lima today." in sent


def test_claude_after_another_providers_turn_keeps_its_own_thinking(app_for):
    """Claude, then GPT on another engine, then Claude: Anthropic says another provider's turn goes
    at the end and leaves Claude's earlier thinking valid ("A turn from another provider's model").
    The next Claude turn goes on in Claude's own session, its blocks sent back, the GPT turn after
    them as conversation, and nothing of GPT's reasoning sent."""
    steps = [{"call": True}, {"text": "Rain in Lima."}, {"text": "Warm on Sunday."}]
    with fake_reasoning_provider(steps) as (base, requests):
        with TestClient(app_for(reasoning_environment("anthropic", base))) as client:
            first = turn(client, "between", [ASKED])
            elsewhere = [*first, FOLLOW_UP, gpt_step("gpt-2", "Dry tomorrow, says GPT.")]
            after = turn(client, "between", [*elsewhere, {"id": "u3", "role": "user", "content": "And on Sunday?"}])
    assert [r.get("refused") for r in requests if r.get("refused")] == []
    assert after[-1]["content"] == "Warm on Sunday."
    last = requests[-1]
    assert sent_back(last) == ["sig-1", "sig-2"]
    # The first turn's messages go first, exactly as Claude Code sent them: the blocks stay valid.
    assert plain(last["body"]["messages"])[: len(requests[1]["body"]["messages"])] == plain(requests[1]["body"]["messages"])
    sent = json.dumps(last["body"])
    assert "Dry tomorrow, says GPT." in sent
    assert GPT_REASONING not in sent and "openbot.reasoning" not in sent


FORECAST = {
    "name": "get_forecast",
    "description": "Get tomorrow's forecast for a city.",
    "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]},
}


@pytest.fixture
def refusing_model():
    """A Messages API on a model that refuses a thinking block whose prefix changed, as Claude Fable
    5.2 and Mythos 5.1 and 5.2 do (400, "bound to a different conversation";
    https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks), served
    by aimock, which runs that check: the second turn offers one more tool, so the first turn's
    thinking is bound to a different conversation, and every request that sends it back is refused.
    Its first answer calls the weather tool with a signed thinking block, its second answers in
    words, and the second turn's answer comes once a request leaves the thinking out. Yields
    aimock's address and each request's body as sent."""
    steps = [{"call": True}, {"text": "Rain in Lima."}, {"text": "Dry tomorrow."}]
    with fake_reasoning_provider(steps) as (base, requests):
        yield base, requests


def thinking_blocks(body):
    return [b for m in assistant_steps(body) for b in m["content"] if b.get("type") == "thinking"]


def test_a_model_that_refuses_the_carried_thinking_still_answers(app_for, refusing_model):
    """Where the model refuses a thinking block sent back, the turn still ends in an answer: Claude
    Code sends the request again without it, and the person never sees the refusal."""
    base, asked = refusing_model
    with TestClient(app_for({"ANTHROPIC_API_KEY": "contract-key", "ANTHROPIC_BASE_URL": base})) as client:
        first = turn(client, "refused", [ASKED], model="claude-fable-5-2")
        second = turn(client, "refused", [*first, FOLLOW_UP], model="claude-fable-5-2", tools=[WEATHER, FORECAST])
    assert second[-1]["role"] == "assistant" and "Dry tomorrow." in second[-1]["content"]
    turn_two = [r for r in asked if "And tomorrow?" in json.dumps(r["body"]["messages"])]
    # The thinking went back first and was refused; the request that answered was sent without it.
    assert thinking_blocks(turn_two[0]["body"]) and turn_two[0].get("refused") == {"status": 400}
    assert thinking_blocks(turn_two[-1]["body"]) == [] and not turn_two[-1].get("refused")
