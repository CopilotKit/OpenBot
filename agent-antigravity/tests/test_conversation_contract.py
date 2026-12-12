"""A fresh Antigravity process answers from the whole thread the server sent, in the Bot's role.

See `shared/harness_contract.py` for what the contract is and why it is checked at the model.

The model is not called from Python here. `ag_ui_antigravity` drives the Go `localharness` the SDK
wheel bundles, and it is that binary which builds the request and sends it to the Gemini API. So
the check runs the real binary, pointed by `GOOGLE_GENERATIVE_AI_BASE_URL` at aimock
(`shared/aimock.py`), strict, which answers `:streamGenerateContent` in Gemini's own wire format,
and reads what the harness sent from aimock's journal. Nothing this Bot or the integration does in
Python can make the check pass unless the harness really sent the text on.

The checks read each request's `requestBody`, the body exactly as the harness sent it, kept whole
(`whole_bodies`: the long-thread tests send far more than the journal's 64 KB default). aimock's own
reading of a Gemini request (`body`) is not enough here: it leaves out inline images and the
`functionResponse` the harness sends in a `model` turn.

A later turn carries the ids the harness streamed on the turn before, because that is what the
browser files the Bot's messages under and what the server sends back.
"""

import importlib
import json
import sys
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from aimock import aimock  # noqa: E402
from harness_contract import (  # noqa: E402
    EARLIER_QUESTION,
    LATEST_QUESTION,
    RUN_KEY,
    STANDING_ROLE,
    conversation,
    missing_from,
    run_events,
    with_run_key,
)

TOKEN = "contract-token"
NEXT_QUESTION = "CONTRACT_NEXT_QUESTION_7f3a"
CHANGED_ROLE = "CONTRACT_CHANGED_ROLE_7f3a"


#: Any turn no other fixture answers is answered "ok". aimock is strict, so without it a request
#: nothing names would be refused, and a test would read the refusal instead of the run.
ANSWER_OK = {"match": {}, "response": {"content": "ok"}}


class _Received(list):
    """Every generate request Gemini (aimock) received, oldest first, as the harness sent it, read
    from aimock's journal when looked at. `requests` holds each one's journal entry: its headers
    and the status aimock answered with."""

    def __init__(self, mock):
        super().__init__()
        self._mock = mock
        self.requests: list[dict] = []

    def close(self) -> None:
        """Keep what was received for reading after aimock stops."""
        self._read()
        self._mock = None

    def _read(self) -> None:
        if self._mock is None:
            return
        requests = [
            entry
            for entry in self._mock.journal()
            if str(entry.get("path") or "")
            .split("?")[0]
            .endswith((":generateContent", ":streamGenerateContent"))
        ]
        for entry in requests:
            assert isinstance(entry.get("requestBody"), dict), (
                "aimock's journal holds no Gemini request as it was sent (`requestBody`)",
                entry.get("path"),
            )
        self.requests = requests
        super().clear()
        super().extend(entry["requestBody"] for entry in requests)

    def __iter__(self):
        self._read()
        return super().__iter__()

    def __len__(self) -> int:
        self._read()
        return super().__len__()

    def __getitem__(self, index):
        self._read()
        return super().__getitem__(index)


@contextmanager
def fresh_bot(monkeypatch, tmp_path, fixtures=()):
    """A newly imported app, as a restarted container has, on its own harness and home.

    Its model is aimock answering `fixtures` first, then "ok". Yields `run(body)`, which posts one
    run and returns the last request the model received; `run.events` holds each run's AG-UI
    events and `run.bodies` every request in order.
    """
    with aimock([*fixtures, ANSWER_OK], whole_bodies=True) as mock:
        bodies = _Received(mock)
        # The harness keeps its app data under $HOME; a test must not read or leave any there.
        monkeypatch.setenv("HOME", str(tmp_path))
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        monkeypatch.setenv("GOOGLE_API_KEY", "contract-key")
        monkeypatch.setenv("GOOGLE_GENERATIVE_AI_BASE_URL", mock.url)
        monkeypatch.delenv("BOT_PROVIDER", raising=False)
        monkeypatch.delenv("BOT_MODEL", raising=False)
        from src import main

        main = importlib.reload(main)
        with TestClient(main.app) as client:

            def post(body):
                response = client.post("/", json=body, headers={"x-openbot-agent-token": TOKEN})
                assert response.status_code == 200
                return run_events(response.text)

            def run(body):
                before = len(bodies)
                events = post(body)
                run.events.append(events)
                assert [e["type"] for e in events if e["type"].startswith("RUN_")] == [
                    "RUN_STARTED",
                    "RUN_FINISHED",
                ], events
                assert len(bodies) > before, "the model was never called"
                statuses = [entry["response"]["status"] for entry in bodies.requests]
                assert statuses == [200] * len(statuses), statuses
                return bodies[-1]

            run.events = []
            run.bodies = bodies
            run.post = post
            try:
                yield run
            finally:
                bodies.close()


def _system_instruction(body: dict) -> str:
    return json.dumps(body.get("systemInstruction", {}))


def _user_turn(body: dict) -> str:
    """The text of the newest user turn the model was sent."""
    turn = [content for content in body["contents"] if content.get("role") == "user"][-1]
    return "".join(part.get("text", "") for part in turn["parts"])


def _roles(body: dict) -> list[str]:
    """The turns the model was sent, by Gemini role: `user` and `model`."""
    return [content.get("role") for content in body.get("contents", [])]


def _answers_the_lookup(body: dict) -> bool:
    """The newest turn the model was sent is the tool's result, as a `functionResponse` to the
    `lookup` call the model made in the turn before it."""
    *_, called, answered = body["contents"]
    calls = [part["functionCall"] for part in called["parts"] if "functionCall" in part]
    results = [part["functionResponse"] for part in answered["parts"] if "functionResponse" in part]
    return (
        [call["name"] for call in calls] == ["lookup"]
        and [result["name"] for result in results] == ["lookup"]
        and results[0].get("id") == calls[0].get("id")
        and TOOL_RESULT in json.dumps(results[0]["response"])
    )


def _said(events: list[dict]) -> str:
    """The id of the text message a run streamed: the id the browser keeps the reply under."""
    return next(e["messageId"] for e in events if e["type"] == "TEXT_MESSAGE_START")


def _next_turn(run: dict, reply: str, *, role: str | None = None) -> dict:
    """The same thread one turn later, the way the server sends it: everything again, plus more."""
    following = json.loads(json.dumps(run))
    following["runId"] = "contract-run-2"
    if role is not None:
        following["messages"][0]["content"] = f"You are Contract Bot. {role}"
    following["messages"] += [
        {"id": reply, "role": "assistant", "content": "ok"},
        {"id": "u3", "role": "user", "content": f"And after that? {NEXT_QUESTION}"},
    ]
    return following


def test_a_fresh_process_answers_from_the_whole_thread_in_its_role(monkeypatch, tmp_path):
    with fresh_bot(monkeypatch, tmp_path) as run:
        body = run(conversation())
    assert missing_from(body) == []
    assert STANDING_ROLE in _system_instruction(body), "the standing role is a system instruction"


def test_a_runs_gateway_token_never_reaches_gemini(monkeypatch, tmp_path):
    """Gemini is reached with Google's own key: the run's token for OpenBot's gateway goes nowhere.

    See `shared/run_model_key.py`.
    """
    with fresh_bot(monkeypatch, tmp_path) as run:
        body = run(with_run_key(conversation(), "openai"))
        sent = json.dumps(list(run.bodies))
        headers = [entry["headers"] for entry in run.bodies.requests]
    assert missing_from(body) == []
    # Each request carries a Google key (aimock's journal hides its value), and no header or body
    # carries the run's token.
    assert all("x-goog-api-key" in sent_headers for sent_headers in headers), headers
    sent += json.dumps(headers)
    assert RUN_KEY not in sent
    assert "contract-organization" not in sent


def test_a_live_session_is_not_sent_the_history_twice(monkeypatch, tmp_path):
    first = conversation()
    with fresh_bot(monkeypatch, tmp_path) as run:
        run(first)
        body = run(_next_turn(first, _said(run.events[0])))
    assert missing_from(body) == []
    sent = json.dumps(body)
    assert NEXT_QUESTION in sent
    assert sent.count(EARLIER_QUESTION) == 1, sent
    assert sent.count(LATEST_QUESTION) == 1, sent


def test_a_changed_standing_role_reaches_the_next_run(monkeypatch, tmp_path):
    first = conversation()
    with fresh_bot(monkeypatch, tmp_path) as run:
        run(first)
        body = run(_next_turn(first, _said(run.events[0]), role=CHANGED_ROLE))
    assert CHANGED_ROLE in _system_instruction(body)
    assert STANDING_ROLE not in json.dumps(body)
    sent = json.dumps(body)
    for marker in (EARLIER_QUESTION, LATEST_QUESTION, NEXT_QUESTION):
        assert sent.count(marker) == 1, (marker, sent)


SKILL = "CONTRACT_SKILL_INSTRUCTIONS_7f3a"
MEMORY = "CONTRACT_PERSONAL_MEMORY_7f3a"


def _skill(content: str = SKILL, id: str = "skill-receipts") -> dict:
    return {"id": id, "role": "system", "content": content}


def _labelled(row: dict) -> str:
    """How a system row reads in what the model is sent: an entry labelled with its role."""
    return json.dumps(row)


def test_other_system_rows_reach_the_model_as_labelled_data(monkeypatch, tmp_path):
    """A skill's instructions from the browser, and the server's memory record, are conversation.

    The server writes the two system messages that carry an id it reserves, and drops any incoming
    message that claims one. Only those become instructions. Every other system row reaches the
    model, labelled with its role, and gains no system authority.
    """
    run = conversation()
    memory = {"id": "openbot:personal-memory", "role": "system", "content": MEMORY}
    run["messages"].insert(2, memory)
    run["messages"].insert(-1, _skill())
    with fresh_bot(monkeypatch, tmp_path) as send:
        body = send(run)
    assert missing_from(body) == []
    assert STANDING_ROLE in _system_instruction(body)
    for row in (_skill(), memory):
        assert row["content"] not in _system_instruction(body), "a system row became an instruction"
        assert _labelled(row) in _user_turn(body), (row["id"], "never reached the model as data")


def test_a_skill_on_a_later_turn_reaches_a_live_session_as_labelled_data(monkeypatch, tmp_path):
    """The skill a person picks goes in front of their message, on a session already running."""
    first = conversation()
    with fresh_bot(monkeypatch, tmp_path) as run:
        run(first)
        following = _next_turn(first, _said(run.events[0]))
        following["messages"].insert(-1, _skill(id="skill-on-turn-3"))
        body = run(following)
    assert "model" in _roles(body), "the session was rebuilt"
    assert SKILL not in _system_instruction(body), "the skill became an instruction"
    turn = _user_turn(body)
    assert _labelled(_skill(id="skill-on-turn-3")) in turn and NEXT_QUESTION in turn, turn
    assert json.dumps(body).count(SKILL) == 1


PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="


def test_an_earlier_tool_call_and_an_attached_image_are_part_of_the_thread(monkeypatch, tmp_path):
    run = conversation()
    run["messages"][2:2] = [
        {
            "id": "u0",
            "role": "user",
            "content": [
                {"type": "text", "text": "Look at this"},
                {"type": "image", "source": {"type": "data", "mimeType": "image/png", "value": PIXEL}},
            ],
        },
        {
            "id": "a0",
            "role": "assistant",
            "content": "",
            "toolCalls": [
                {"id": "call-0", "type": "function", "function": {"name": "lookup", "arguments": "{}"}}
            ],
        },
        {"id": "t0", "role": "tool", "toolCallId": "call-0", "content": "TOOL_RESULT_MARKER"},
    ]
    with fresh_bot(monkeypatch, tmp_path) as send:
        body = send(run)
    assert missing_from(body) == []
    sent = json.dumps(body)
    assert "TOOL_RESULT_MARKER" in sent
    assert "call-0" in sent
    assert PIXEL in sent, "the image attached earlier in the thread reached the model"


FIRST_WORDS = "CONTRACT_FIRST_WORDS_7f3a"


def test_a_long_thread_is_seeded_with_its_newest_messages_and_the_question(monkeypatch, tmp_path):
    """About 2.4M characters, far over what the harness takes in one user turn.

    `localharness` keeps the first 192,000 bytes of a user turn and cuts the rest. Seeded whole, a
    thread longer than that reached the model without its newest messages and without the question
    the run was asked, after every restart, on every other replica, and after every change of role
    or tools.
    """
    run = conversation()
    filler = "x" * 2_000
    history = [{"id": "u-first", "role": "user", "content": f"{FIRST_WORDS} {filler}"}]
    for index in range(600):
        history += [
            {"id": f"u-{index}", "role": "user", "content": f"{index} {filler}"},
            {"id": f"a-{index}", "role": "assistant", "content": f"{index} {filler}"},
        ]
    memory = {"id": "openbot:personal-memory", "role": "system", "content": MEMORY}
    run["messages"][2:2] = [memory, *history]
    with fresh_bot(monkeypatch, tmp_path) as send:
        body = send(run)
    turn = _user_turn(body)
    assert LATEST_QUESTION in turn, "the question this run was asked never reached the model"
    assert _labelled(memory) in turn, "the memory record ahead of the thread was left out"
    assert EARLIER_QUESTION in turn
    assert "<truncated" not in turn, turn[-300:]
    assert FIRST_WORDS not in turn, "the oldest message was replayed past the budget"
    assert "Earlier messages in this conversation are not shown" in turn
    assert STANDING_ROLE in _system_instruction(body)


def test_a_thread_with_more_images_than_the_model_takes_is_seeded_with_the_newest(
    monkeypatch, tmp_path
):
    """Three hundred images, say a computer Bot's screenshots, at about 1,122 tokens each.

    Seeded whole, that is one step of about 340,000 tokens, which the harness refuses outright
    (its own limit is 256,000), so every run that built a session failed. The oldest images are
    left out, as text is.
    """
    run = conversation()
    run["messages"][2:2] = [
        {
            "id": f"u-image-{index}",
            "role": "user",
            "content": [
                {"type": "text", "text": f"IMAGE_{index:04d}"},
                {"type": "image", "source": {"type": "data", "mimeType": "image/png", "value": PIXEL}},
            ],
        }
        for index in range(300)
    ]
    with fresh_bot(monkeypatch, tmp_path) as send:
        body = send(run)
    sent = json.dumps(body)
    assert "IMAGE_0299" in sent and LATEST_QUESTION in sent
    assert "IMAGE_0000" not in sent
    assert sent.count(PIXEL) <= 128_000 // 1_122, sent.count(PIXEL)
    assert "Earlier messages in this conversation are not shown" in sent


def test_the_seed_never_separates_a_tool_call_from_its_result():
    """The pure rule, on the shapes a real thread has: a call, its result, the newest question."""
    from ag_ui.core import AssistantMessage, FunctionCall, ToolCall, ToolMessage, UserMessage

    from src.whole_thread import replay_start

    call = ToolCall(id="call-1", type="function", function=FunctionCall(name="lookup", arguments="{}"))
    messages = [
        UserMessage(id="u1", role="user", content="old"),
        AssistantMessage(id="a1", role="assistant", tool_calls=[call]),
        ToolMessage(id="t1", role="tool", tool_call_id="call-1", content="result"),
        AssistantMessage(id="a2", role="assistant", content="answer"),
        UserMessage(id="u2", role="user", content="newest"),
    ]
    one = (1, 0, 1)
    # The budget reaches the result but not its call: the start moves past both.
    assert replay_start(messages, [one] * 5, budget=(3, 0, 3)) == 3
    # The newest question is kept whatever it costs.
    assert replay_start(messages, [one] * 4 + [(50, 0, 50)], budget=(3, 0, 3)) == 4
    # Any one limit is enough to leave a message out: here, the media.
    assert replay_start(messages, [(1, 9, 1)] + [one] * 4, budget=(9, 5, 9)) == 1
    # Everything fits: nothing is left out.
    assert replay_start(messages, [one] * 5, budget=(5, 0, 5)) == 0


MISSED_QUESTION = "CONTRACT_MISSED_QUESTION_7f3a"


def test_a_live_session_is_reused_rather_than_rebuilt(monkeypatch, tmp_path):
    """Two runs on one healthy session: the second is a turn of the same harness conversation."""
    first = conversation()
    with fresh_bot(monkeypatch, tmp_path) as run:
        run(first)
        body = run(_next_turn(first, _said(run.events[0])))
    turns = _roles(body)
    assert turns[-1] == "user" and "model" in turns, (
        "the newest question is its own turn after the model's earlier reply, not a rebuilt history",
        turns,
    )


def test_a_turn_answered_elsewhere_reaches_a_live_session(monkeypatch, tmp_path):
    """Another replica, or this one before a crash it survived, answered a turn this session missed."""
    first = conversation()
    with fresh_bot(monkeypatch, tmp_path) as run:
        run(first)
        following = _next_turn(first, _said(run.events[0]))
        following["messages"][-2:-2] = [
            {"id": "u2b", "role": "user", "content": f"Something else. {MISSED_QUESTION}"},
            {"id": "a2b", "role": "assistant", "content": "Answered by another replica."},
        ]
        body = run(following)
    sent = json.dumps(body)
    assert MISSED_QUESTION in sent, "the turn this session never saw reached the model"
    assert missing_from(body) == []
    for marker in (EARLIER_QUESTION, LATEST_QUESTION, NEXT_QUESTION, MISSED_QUESTION):
        assert sent.count(marker) == 1, (marker, sent)


LOOKUP = {
    "name": "lookup",
    "description": "Look something up.",
    "parameters": {"type": "object", "properties": {"q": {"type": "string"}}},
}
TOOL_RESULT = "CONTRACT_TOOL_RESULT_7f3a"
OTHER_REPLICA = "CONTRACT_OTHER_REPLICA_ANSWER_7f3a"


def _calls_lookup(**said) -> dict:
    """Gemini answering the contract question by calling `lookup`, once.

    It answers only the first request that offers `lookup` and carries the newest question, so a
    Bot that never offered the tool, or lost the question, is never handed the call.
    """
    return {
        "match": {"toolName": "lookup", "userMessage": LATEST_QUESTION, "sequenceIndex": 0},
        "response": {**said, "toolCalls": [{"name": "lookup", "arguments": json.dumps({"q": "x"})}]},
    }


def _with_result(run: dict, call_id: str) -> dict:
    """The run the server sends next: the call the Bot made, and the tool's result for it.

    A call made with no text before it is filed under a message named after the call.
    """
    following = json.loads(json.dumps(run))
    following["runId"] = "contract-run-2"
    following["messages"] += [
        {
            "id": call_id,
            "role": "assistant",
            "content": "",
            "toolCalls": [
                {"id": call_id, "type": "function", "function": {"name": "lookup", "arguments": '{"q":"x"}'}}
            ],
        },
        {"id": "t1", "role": "tool", "toolCallId": call_id, "content": TOOL_RESULT},
    ]
    return following


@contextmanager
def _after_a_tool_call(monkeypatch, tmp_path):
    """A Bot that was asked the contract question and answered by calling `lookup`, parked on it."""
    first = conversation()
    first["tools"] = [LOOKUP]
    with fresh_bot(monkeypatch, tmp_path, fixtures=[_calls_lookup()]) as run:
        run(first)
        call_id = next(e["toolCallId"] for e in run.events[0] if e["type"] == "TOOL_CALL_START")
        yield run, first, call_id


def test_a_tool_result_resumes_the_turn_that_called_for_it(monkeypatch, tmp_path):
    """The client-tool continuation on the replica that made the call: the same harness turn."""
    with _after_a_tool_call(monkeypatch, tmp_path) as (run, first, call_id):
        body = run(_with_result(first, call_id))
    sent = json.dumps(body)
    assert _answers_the_lookup(body), body["contents"][-2:]
    assert sent.count(EARLIER_QUESTION) == 1 and sent.count(LATEST_QUESTION) == 1, sent
    assert len(run.bodies) == 2, "the turn was resumed, not started again"


def test_a_tool_result_another_replica_answered_is_not_answered_again(monkeypatch, tmp_path):
    """This replica called a tool; another one took the result and answered; the next turn is here.

    The parked session must not take the result out of the thread and answer the old turn a second
    time. It starts again from the thread, which holds the other replica's answer.
    """
    with _after_a_tool_call(monkeypatch, tmp_path) as (run, first, call_id):
        following = _with_result(first, call_id)
        following["messages"] += [
            {"id": "elsewhere", "role": "assistant", "content": f"The answer. {OTHER_REPLICA}"},
            {"id": "u3", "role": "user", "content": f"And after that? {NEXT_QUESTION}"},
        ]
        before = len(run.bodies)
        body = run(following)
        this_turn = run.bodies[before:]
    assert all(OTHER_REPLICA in json.dumps(sent) for sent in this_turn), (
        "the old turn was answered again without the other replica's answer",
        [json.dumps(sent)[-600:] for sent in this_turn],
    )
    sent = json.dumps(body)
    for marker in (EARLIER_QUESTION, LATEST_QUESTION, TOOL_RESULT, OTHER_REPLICA, NEXT_QUESTION):
        assert sent.count(marker) == 1, (marker, sent)


def test_a_thread_without_a_turn_the_session_holds_starts_again(monkeypatch, tmp_path):
    """The session holds an answer the thread does not: it must not carry it into the next turn."""
    first = conversation()
    with fresh_bot(monkeypatch, tmp_path) as run:
        run(first)
        following = json.loads(json.dumps(first))
        following["runId"] = "contract-run-2"
        following["messages"][-1] = {"id": "u2-instead", "role": "user", "content": NEXT_QUESTION}
        body = run(following)
    sent = json.dumps(body)
    assert LATEST_QUESTION not in sent, "the turn the thread no longer has reached the model"
    assert NEXT_QUESTION in sent and EARLIER_QUESTION in sent


def test_a_run_that_arrives_while_another_streams_does_not_end_it(monkeypatch, tmp_path):
    """Two runs on one thread at once, the second needing a rebuild: the first still finishes.

    Closing the session underneath a run that is streaming cancels what that run is waiting on, and
    it ends without its RUN_FINISHED.
    """
    first = conversation()
    # Gemini streams the answer to the later question slowly, so the second run arrives mid-stream.
    slow = {"match": {"userMessage": NEXT_QUESTION}, "response": {"content": "ok"}, "latency": 2000}
    with fresh_bot(monkeypatch, tmp_path, fixtures=[slow]) as run:
        run(first)
        slow_turn = _next_turn(first, _said(run.events[0]))
        diverged = json.loads(json.dumps(slow_turn))
        diverged["runId"] = "contract-run-3"
        diverged["messages"][-2:-2] = [
            {"id": "u2b", "role": "user", "content": f"Something else. {MISSED_QUESTION}"},
            {"id": "a2b", "role": "assistant", "content": "Answered by another replica."},
        ]
        results = {}

        def post(name, body):
            results[name] = run.post(body)

        streaming = threading.Thread(target=post, args=("slow", slow_turn))
        streaming.start()
        time.sleep(0.8)
        post("diverged", diverged)
        streaming.join(timeout=30)
    for name in ("slow", "diverged"):
        assert [e["type"] for e in results[name] if e["type"].startswith("RUN_")] == [
            "RUN_STARTED",
            "RUN_FINISHED",
        ], (name, results[name])


def _says_and_calls_lookup() -> dict:
    """Gemini saying something and calling a tool in one response, as it often does."""
    return _calls_lookup(content="Let me look that up.")


def test_a_thread_with_no_question_ends_the_run_with_an_error_not_in_silence(
    monkeypatch, tmp_path
):
    """Issue 3627: the continuation after a call that started inside the Bot's open text.

    The Bot says something and calls a tool in one response, which the integration can stream as
    the call inside its open text message. The run carried on with the tool's result was sent only the
    system rows, the call and the result: the person's message and the Bot's words were gone. The
    session no longer matched the thread and was rebuilt from it, found nothing to answer, and the
    run ended with nothing in it and no error. It must end with an error the person reads.
    """
    first = conversation()
    first["tools"] = [LOOKUP]
    with fresh_bot(monkeypatch, tmp_path, fixtures=[_says_and_calls_lookup()]) as run:
        run(first)
        events = run.events[0]
        order = [e["type"] for e in events if e["type"].startswith(("TEXT_MESSAGE_", "TOOL_CALL_"))]
        call_id = next(e["toolCallId"] for e in events if e["type"] == "TOOL_CALL_START")
        lost = _with_result(first, call_id)
        lost["messages"] = [
            m for m in lost["messages"] if m["role"] not in ("user", "assistant") or m.get("toolCalls")
        ]
        before = len(run.bodies)
        ended = run.post(lost)
    # Whether the call streams inside the open text depends on when the harness reports its steps
    # (inside it on macOS, after it on Linux CI); the lost thread is the same either way.
    assert set(order) >= {"TEXT_MESSAGE_START", "TOOL_CALL_START"}, order
    assert [m["role"] for m in lost["messages"]] == ["system", "system", "assistant", "tool"]
    assert [e["type"] for e in ended if e["type"].startswith("RUN_")] == [
        "RUN_STARTED",
        "RUN_ERROR",
    ], ended
    error = next(e for e in ended if e["type"] == "RUN_ERROR")
    assert error["code"] == "THREAD_HAS_NO_QUESTION"
    assert "without your message" in error["message"]
    assert error["metadata"] == {"failureReason": "internal_error"}
    assert len(run.bodies) == before, "the model was sent a thread with no question in it"


def test_a_call_inside_the_bots_text_carries_on_from_the_whole_thread(monkeypatch, tmp_path):
    """The same turn, carried on with the whole thread: the result is answered in the same turn."""
    first = conversation()
    first["tools"] = [LOOKUP]
    with fresh_bot(monkeypatch, tmp_path, fixtures=[_says_and_calls_lookup()]) as run:
        run(first)
        events = run.events[0]
        call_id = next(e["toolCallId"] for e in events if e["type"] == "TOOL_CALL_START")
        following = _with_result(first, call_id)
        # The words and the call as one message, filed under the text, as the server now keeps it.
        said = _said(events)
        following["messages"][-2].update(id=said, content="Let me look that up.")
        body = run(following)
    sent = json.dumps(body)
    assert _answers_the_lookup(body), body["contents"][-2:]
    assert sent.count(LATEST_QUESTION) == 1, sent
    assert len(run.bodies) == 2, "the turn was resumed, not started again"
