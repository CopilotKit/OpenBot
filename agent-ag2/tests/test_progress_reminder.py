"""A word now and then on a long job.

Live, Claude Sonnet 5.5 on this Bot wrote one or two lines on a 30-step job. After five silent tool
steps in a row, the next model call is sent a short reminder to say a line, right after the latest
results (Anthropic's harness reminder, shared/silent_steps.py). One per silent stretch, none on a
short job, a line from the model starts the count again, and the person never sees it.

Driven as OpenBot's server drives a long job: each step is a run of its own, whose call is handed
back, answered, and sent back with the whole thread. The real AG2 stack, with the model on aimock
(shared/aimock.py); read where it matters: what the provider receives, and the events the person's
screen is drawn from.
"""

import importlib
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))

from aimock import aimock  # noqa: E402
from silent_steps import REMINDER, REMINDER_IN_TURN  # noqa: E402

TOKEN = "test-token"
LINE = "Ten records read so far; all paid. Carrying on."
TOOL = {
    "name": "read_record",
    "description": "Read one record of the ledger by its id.",
    "parameters": {
        "type": "object",
        "properties": {"id": {"type": "string"}},
        "required": ["id"],
    },
}


FINAL = "All records read."


def _fixtures(steps, lines):
    """The model, on aimock: the Nth request that offers the tool makes step N+1, a call (with a line
    before it on a step in `lines`), and the request after the last step is given the answer."""
    fixtures = []
    for index in range(steps):
        step = index + 1
        response = {
            "toolCalls": [{"id": f"call_{step}", "name": TOOL["name"], "arguments": json.dumps({"id": f"R{step}"})}]
        }
        if step in lines:
            response["content"] = LINE
        fixtures.append({"match": {"toolName": TOOL["name"], "sequenceIndex": index}, "response": response})
    fixtures.append({"match": {"toolName": TOOL["name"], "sequenceIndex": steps}, "response": {"content": FINAL}})
    return fixtures


def _received(mock):
    """Each request the model provider received, in order: its body as the client sent it."""
    requests = []
    for entry in mock.journal():
        path = str(entry.get("path") or "").split("?")[0]
        if not path.endswith(("/messages", "/chat/completions")):
            continue
        assert (entry.get("response") or {}).get("status") == 200, entry
        requests.append(entry.get("requestBody") or entry.get("body") or {})
    return requests


def _results(request):
    """The ids of the calls a request hands back results for, in order, on either wire."""
    ids = []
    for message in request["messages"]:
        if message.get("role") == "tool":
            ids.append(message.get("tool_call_id"))
        elif isinstance(message.get("content"), list):
            ids += [
                part.get("tool_use_id")
                for part in message["content"]
                if isinstance(part, dict) and part.get("type") == "tool_result"
            ]
    return ids


def _environment(provider, model, base):
    if provider == "anthropic":
        return {"BOT_PROVIDER": "anthropic", "BOT_MODEL": model, "ANTHROPIC_API_KEY": "test-key",
                "ANTHROPIC_BASE_URL": base, "OPENAI_API_KEY": "", "OPENAI_BASE_URL": ""}
    return {"BOT_PROVIDER": "openai", "BOT_MODEL": model, "OPENAI_API_KEY": "test-key",
            "OPENAI_BASE_URL": f"{base}/v1", "ANTHROPIC_API_KEY": "", "ANTHROPIC_BASE_URL": ""}


def _events(response):
    assert response.status_code == 200, response.text
    return [json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")]


def run_job(monkeypatch, *, steps, lines=(), provider="anthropic", model="claude-sonnet-5-5"):
    """One job, run to its answer the way the server runs it. Every provider request, every event."""
    with aimock(_fixtures(steps, set(lines))) as mock:
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
        for key, value in _environment(provider, model, mock.url).items():
            monkeypatch.setenv(key, value)
        from src import main

        main = importlib.reload(main)
        client = TestClient(main.app)
        messages = [
            {"id": "standing-role:bot", "role": "system", "content": "You are Ledger Bot."},
            {"id": "u1", "role": "user", "content": "Read the ledger from R1 to the end."},
        ]
        events = []
        for runs in range(steps + 1):
            streamed = _events(
                client.post(
                    "/",
                    json={"threadId": "job", "runId": f"run-{runs}", "state": {}, "messages": messages,
                          "tools": [TOOL], "context": [], "forwardedProps": {}},
                    headers={"x-openbot-agent-token": TOKEN},
                )
            )
            events += streamed
            assert streamed[-1]["type"] == "RUN_FINISHED", streamed
            words = "".join(
                e["delta"] for e in streamed if e["type"] in ("TEXT_MESSAGE_CHUNK", "TEXT_MESSAGE_CONTENT")
            )
            calls = [e for e in streamed if e["type"] in ("TOOL_CALL_CHUNK", "TOOL_CALL_START")]
            if not calls:
                break
            # The thread as the server keeps it: the step's words and its call, then the result.
            messages = [
                *messages,
                {"id": f"a{runs}", "role": "assistant", "content": words,
                 "toolCalls": [{"id": c["toolCallId"], "type": "function",
                                "function": {"name": c["toolCallName"], "arguments": json.dumps({"id": f"R{runs + 1}"})}}
                               for c in calls]},
                *[{"id": f"result-{c['toolCallId']}", "role": "tool", "toolCallId": c["toolCallId"],
                   "content": json.dumps({"id": f"R{runs + 1}", "status": "paid"})} for c in calls],
            ]
        requests = _received(mock)
    # aimock answers by count; each request after the first hands back the step before it, so the
    # Nth request is the one that made step N+1.
    for number, request in enumerate(requests[1:], start=1):
        assert _results(request)[-1:] == [f"call_{number}"], (number, _results(request))
    return requests, events


def _text(content):
    if isinstance(content, str):
        return content
    return "".join(part.get("text", "") for part in content or [] if isinstance(part, dict))


def _plain(messages):
    """Messages without the cache breakpoint AG2 moves to the latest person's turn on each call."""
    plain = []
    for message in messages:
        content = message.get("content")
        if isinstance(content, list):
            content = [{k: v for k, v in part.items() if k != "cache_control"} for part in content]
            if len(content) == 1 and content[0].get("type") == "text":
                content = content[0]["text"]
        plain.append({**message, "content": content})
    return plain


def reminders_in(request):
    """The index of each message of a request that carries the reminder."""
    return [i for i, m in enumerate(request["messages"]) if REMINDER in _text(m.get("content"))]


def assert_never_shown(events):
    streamed = json.dumps(events)
    assert "hasn't heard" not in streamed, "no reminder in what the person is sent"


def test_a_30_step_job_that_stays_silent_is_reminded_once_after_the_fifth_silent_step_and_it_stays_where_it_was_sent(monkeypatch):
    requests, events = run_job(monkeypatch, steps=30)
    assert len(requests) == 31, "30 steps and the answer"
    # Requests 0 to 4 make steps 1 to 5: nothing yet.
    for request in requests[:5]:
        assert reminders_in(request) == []
    # Request 5 makes step 6, the first after five silent steps: the reminder ends what it is sent,
    # in the person's turn and said to be the app's, right after step 5's result.
    first = requests[5]["messages"]
    [at] = reminders_in(requests[5])
    assert at == len(first) - 1, "after the latest results"
    assert first[at]["role"] == "user"
    assert REMINDER_IN_TURN in _text(first[at]["content"])
    assert '"tool_use_id": "call_5"' in json.dumps(first[at - 1]), "it follows step 5's result"
    # Every later request keeps it in the same place, everything before it unchanged, and gets no
    # second one: one per silent stretch.
    for request in requests[6:]:
        assert reminders_in(request) == [at]
        assert _plain(request["messages"][: at + 1]) == _plain(first), "an unchanged prefix, so the cache holds"
    assert_never_shown(events)


def test_a_short_job_is_never_reminded(monkeypatch):
    requests, events = run_job(monkeypatch, steps=4)
    assert len(requests) == 5
    for request in requests:
        assert reminders_in(request) == []
    assert_never_shown(events)


def test_a_line_from_the_model_starts_the_count_again(monkeypatch):
    # Steps 1-4 silent, 5 says a line, 6-10 silent, 11 silent, 12 says a line, 13-17 silent.
    requests, events = run_job(monkeypatch, steps=20, lines=(5, 12))
    first_reminded = next(i for i, r in enumerate(requests) if reminders_in(r))
    assert first_reminded == 10, "the call after step 10, not after step 5"
    [first] = reminders_in(requests[10])
    assert "call_10" in json.dumps(requests[10]["messages"][first - 1])
    for request in requests[11:17]:
        assert reminders_in(request) == [first]
    # After step 12's line, five more silent steps (13-17) earn a second one, after step 17.
    second = reminders_in(requests[17])
    assert len(second) == 2
    assert "call_17" in json.dumps(requests[17]["messages"][second[1] - 1])
    # The lines the model wrote are what the person sees, and only those.
    words = "".join(e["delta"] for e in events if e["type"] in ("TEXT_MESSAGE_CHUNK", "TEXT_MESSAGE_CONTENT"))
    assert words.count(LINE) == 2
    assert_never_shown(events)


@pytest.mark.parametrize("model", ["gpt-4.1"])
def test_an_openai_model_is_reminded_too(monkeypatch, model):
    requests, events = run_job(monkeypatch, steps=7, provider="openai", model=model)
    for request in requests[:5]:
        assert reminders_in(request) == []
    for request in requests[5:]:
        assert len(reminders_in(request)) == 1
    sent = requests[5]["messages"]
    [at] = reminders_in(requests[5])
    assert sent[at - 1]["role"] == "tool"
    assert sent[at]["role"] == "user" and REMINDER_IN_TURN in _text(sent[at]["content"])
    assert_never_shown(events)
