"""A long job driven through a Bot's real AG-UI endpoint, for the progress reminder's tests.

`shared/progress_reminder.py` is the rule: after five silent tool steps in a row, the next model
call is sent a reminder to say a line, right after the fifth step's results, once per silent
stretch, and never where the person can see it. A harness test checks it where it matters: the
request bodies a scripted model provider receives, and the AG-UI events the person's screen is
drawn from.

`scripted_provider(steps, lines)` is the model, on aimock (`shared/aimock.py`), answering each
request with the next step of a job: an optional line for the person, then one call to
`read_record`, and after the last step a plain answer. aimock serves Messages, Chat Completions and
Responses, streamed and not, since which one a framework uses is its own choice.

`run_job(post)` drives the job as OpenBot's server does: each step is a run of its own, its call is
handed back, answered, and the whole thread sent back on the next run.
"""

import json
import re
from contextlib import contextmanager
from typing import Any, Callable, Iterable, Iterator

from harness_contract import received, run_events

QUESTION = "Go through the ledger from R1 to the end, one record at a time. JOB_QUESTION_7f3a"
LINE = "Ten records read so far, all paid. Moving on. JOB_LINE_7f3a"
ANSWER = "Every record is paid. JOB_ANSWER_7f3a"
TOOL = {
    "name": "read_record",
    "description": "Read one record of the ledger by its id.",
    "parameters": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
}
# The words of the reminder, whichever form it is sent in. Never shown to the person.
HEARD = "hasn't heard from you in a while"


def call_id(step: int) -> str:
    return f"call_{step}"


def result_of(step: int) -> str:
    """What the tool answers for a step: marked, so a request shows where each result sits."""
    return f"R{step}: paid. JOB_RESULT_{step}_7f3a"


def job_fixtures(
    steps: int, lines: Iterable[int] = (), *, line: str = LINE, answer: str = ANSWER
) -> list[dict[str, Any]]:
    """The job in aimock's fixture format: the Nth request that offers `read_record` (0-based) is
    answered with step N + 1, its `line` first on the steps in `lines` (1-based), then one call to
    `read_record` for record R(N + 1), as `call_id(N + 1)`; the request after the last step, with
    `answer`. aimock refuses any other request (strict), so a job that asks the model once more
    than it should is refused rather than answered."""
    said = set(lines)
    fixtures: list[dict[str, Any]] = []
    for index in range(steps):
        step = index + 1
        response: dict[str, Any] = {
            "toolCalls": [
                {"id": call_id(step), "name": TOOL["name"], "arguments": json.dumps({"id": f"R{step}"})}
            ]
        }
        if step in said:
            response["content"] = line
        fixtures.append({"match": {"toolName": TOOL["name"], "sequenceIndex": index}, "response": response})
    fixtures.append(
        {"match": {"toolName": TOOL["name"], "sequenceIndex": steps}, "response": {"content": answer}}
    )
    return fixtures


@contextmanager
def scripted_provider(
    steps: int, lines: Iterable[int] | None = None, *, line: str = LINE, answer: str = ANSWER
) -> Iterator[tuple[str, list[dict]]]:
    """A model that runs a `steps`-step job, saying `line` on the steps in `lines` (1-based), on
    aimock (`job_fixtures`), on any wire: Messages, Chat Completions and Responses, streamed and
    not, since which one a framework uses is its own choice.

    Yields `(base_url, bodies)`: every model request's body as the client sent it, in arrival order
    (`harness_contract.Received`). Request `i` is answered with step `i + 1`, and once every step is
    made, with `answer`.
    """
    with received(job_fixtures(steps, lines or (), line=line, answer=answer)) as (mock, bodies):
        yield mock.url, bodies


def _thread_after(events: list[dict], before: list[dict]) -> list[dict]:
    """The thread after a run: what was sent, then the assistant messages its events streamed."""
    added: dict[str, dict] = {}

    def assistant(message_id: str) -> dict:
        if message_id not in added:
            added[message_id] = {"id": message_id, "role": "assistant", "content": ""}
        return added[message_id]

    calls: dict[str, dict] = {}
    for event in events:
        kind = event.get("type")
        if kind == "TEXT_MESSAGE_START":
            assistant(str(event["messageId"]))
        elif kind == "TEXT_MESSAGE_CONTENT":
            message = assistant(str(event["messageId"]))
            message["content"] += event.get("delta") or ""
        elif kind == "TOOL_CALL_START":
            message = assistant(str(event.get("parentMessageId") or event["toolCallId"]))
            call = {"id": event["toolCallId"], "type": "function", "function": {"name": event["toolCallName"], "arguments": ""}}
            message.setdefault("toolCalls", []).append(call)
            calls[event["toolCallId"]] = call
        elif kind == "TOOL_CALL_ARGS":
            call = calls.get(event["toolCallId"])
            if call is not None:
                call["function"]["arguments"] += event.get("delta") or ""
    return [*before, *added.values()]


def run_job(
    post: Callable[[dict], str], *, model: str, runs: int = 64, earlier: list[dict] | None = None
) -> list[str]:
    """Drives the job to its answer through `post` (one AG-UI run, its SSE body back).

    The thread starts with the `earlier` messages, if any, before the job's question. Every run's
    handed-back call is answered with `result_of` its step and the whole thread sent back. Returns
    each run's SSE body, for what the person would see.
    """
    messages: list[dict] = [
        {"id": "standing-role:job-bot", "role": "system", "content": "You are Ledger Bot."},
        *(earlier or []),
        {"id": "u1", "role": "user", "content": QUESTION},
    ]
    streamed: list[str] = []
    for run in range(runs):
        text = post(
            {
                "threadId": "job-thread",
                "runId": f"job-run-{run}",
                "state": {},
                "messages": messages,
                "tools": [TOOL],
                "context": [],
                "forwardedProps": {"openbotModel": {"model": model}},
            }
        )
        streamed.append(text)
        events = run_events(text)
        types = [event["type"] for event in events]
        assert "RUN_FINISHED" in types and "RUN_ERROR" not in types, text
        thread = _thread_after(events, messages)
        answered = {message.get("toolCallId") for message in thread if message["role"] == "tool"}
        pending = [
            call
            for message in thread[len(messages) :]
            for call in message.get("toolCalls", [])
            if call["id"] not in answered
        ]
        if not pending:
            return streamed
        messages = [
            *thread,
            *(
                {
                    "id": f"result-{call['id']}",
                    "role": "tool",
                    "toolCallId": call["id"],
                    "content": result_of(int(call["id"].split("_")[-1])),
                }
                for call in pending
            ),
        ]
    raise AssertionError(f"the job did not end in {runs} runs")


def _sent(body: dict) -> str:
    """The conversation a request carried, as text, without cache markers (which move by design)."""

    def clean(value: Any) -> Any:
        if isinstance(value, dict):
            return {key: clean(item) for key, item in value.items() if key != "cache_control"}
        if isinstance(value, list):
            return [clean(item) for item in value]
        return value

    conversation = body.get("messages") if "messages" in body else body.get("input")
    return json.dumps(clean(conversation), sort_keys=True)


def reminders_in(body: dict) -> list[int]:
    """Where a request carried the reminder: the step whose result each one follows."""
    sent = _sent(body)
    found = []
    for match in re.finditer(re.escape(HEARD), sent):
        before = sent[: match.start()]
        steps = [int(step) for step in re.findall(r"JOB_RESULT_(\d+)_7f3a", before)]
        found.append(steps[-1] if steps else 0)
    return found


def prefix_through_reminders(body: dict) -> str:
    """The request's conversation up to the end of its last reminder: what must not change."""
    sent = _sent(body)
    end = sent.rfind(HEARD)
    return sent[: end + len(HEARD)] if end >= 0 else ""


def check_reminder_follows(body: dict, step: int) -> None:
    """The reminder sits right after `step`'s result: nothing of the next step comes between."""
    sent = _sent(body)
    result = sent.index(f"JOB_RESULT_{step}_7f3a")
    reminder = sent.index(HEARD, result)
    between = sent[result:reminder]
    assert call_id(step + 1) not in between and "JOB_RESULT_" not in between[1:] and LINE not in between, between


def check_each_request_extends_the_one_before(bodies: list[dict]) -> None:
    """Each request begins with the one before it: its `system`, `tools` and every message it sent.

    Claude Haiku, Sonnet and Opus 5.5 bind each thinking block to everything before it, and a request
    whose `system`, `tools` or earlier messages changed after a block was made is refused, "The block
    is bound to a different conversation" (platform.claude.com/docs/en/build-with-claude/
    preserved-thinking, read 2026-12-12); on every model it also starts the prompt cache over. So a
    Bot only adds to what it sends: the reminder, and anything that comes with it, goes at the end.
    FOUND LIVE, 12 Dec 2026: the Pydantic AI Bot on Claude Haiku 5.5 added a paragraph to its system
    prompt at the first reminder, and Claude refused that request and every one after it.
    """

    def clean(value: Any) -> Any:
        if isinstance(value, dict):
            return {key: clean(item) for key, item in value.items() if key != "cache_control"}
        if isinstance(value, list):
            return [clean(item) for item in value]
        return value

    def part(body: dict, key: str) -> str:
        return json.dumps(clean(body.get(key)), sort_keys=True)

    for at in range(1, len(bodies)):
        before, now = bodies[at - 1], bodies[at]
        for key in ("system", "instructions", "tools"):
            assert part(now, key) == part(before, key), f"request {at} changed `{key}`"
        conversation = "messages" if "messages" in before else "input"
        sent = clean(before.get(conversation) or [])
        assert clean((now.get(conversation) or [])[: len(sent)]) == sent, (
            f"request {at} changed what request {at - 1} sent"
        )


def check_never_shown(streamed: list[str]) -> None:
    """No run's events carry the reminder: not streamed text, not a snapshot."""
    for text in streamed:
        assert HEARD not in text, text
