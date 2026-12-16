"""What every Bot must do with the run the server sends it, checked at the model's door.

The server restores a thread from Intelligence and sends all of it in `messages` on every run,
behind two system messages: the Bot's standing role, then a summary of the tools it holds
(`runWith` in the server). For a remote Bot those system messages are the only way its
role reaches it. Nothing may depend on the harness remembering an earlier run: a container restart,
a second replica or an idle eviction gives it a fresh process, and that process must still answer
from the whole conversation, in its role.

A harness test sends `conversation()` to the harness's real AG-UI endpoint on a freshly imported
app, pointed at `fake_provider()`, and asserts `missing_from(the last request)` is empty. The check
is made on the HTTP body the model provider receives, so it holds whatever the AG-UI integration,
the framework and the provider SDK do in between; that is where every failure it was written for
happened (a library that read only `messages[-1]`, or stripped the first system message, or had no
branch for `role: "system"`).

Python only, because every harness that wraps a third-party integration is Python. The TypeScript
harnesses build provider messages from `input.messages` in their own code and test it there.
"""

import base64
import json
import socket
import threading
import time
from contextlib import contextmanager
from typing import Any, Iterator

# One marker per thing the model must be shown. Distinct and unlikely, so a match is never luck.
STANDING_ROLE = "CONTRACT_STANDING_ROLE_7f3a"
GRANTED_TOOLS = "CONTRACT_GRANTED_TOOLS_7f3a"
EARLIER_QUESTION = "CONTRACT_EARLIER_QUESTION_7f3a"
EARLIER_ANSWER = "CONTRACT_EARLIER_ANSWER_7f3a"
LATEST_QUESTION = "CONTRACT_LATEST_QUESTION_7f3a"

MARKERS = {
    "the standing role": STANDING_ROLE,
    "the granted-tools summary": GRANTED_TOOLS,
    "an earlier question": EARLIER_QUESTION,
    "an earlier answer": EARLIER_ANSWER,
    "the newest question": LATEST_QUESTION,
}

BOT = "contract-bot"


def conversation(thread_id: str = "contract-thread", run_id: str = "contract-run") -> dict:
    """A run in the shape the server sends: role, holdings, then the restored thread.

    Ids follow the server's own (`standing-role:<bot>`, `granted-tools:<bot>`), because some
    integrations treat a message by its id and the check should meet the ids they will meet.
    """
    return {
        "threadId": thread_id,
        "runId": run_id,
        "state": {},
        "messages": [
            {
                "id": f"standing-role:{BOT}",
                "role": "system",
                "content": f"You are Contract Bot. {STANDING_ROLE}",
            },
            {
                "id": f"granted-tools:{BOT}",
                "role": "system",
                "content": f"You hold these tools: {GRANTED_TOOLS}",
            },
            {"id": "u1", "role": "user", "content": f"What is your favorite animal? {EARLIER_QUESTION}"},
            {"id": "a1", "role": "assistant", "content": f"Octopuses, easily. {EARLIER_ANSWER}"},
            {"id": "u2", "role": "user", "content": f"What was it again? {LATEST_QUESTION}"},
        ],
        "tools": [],
        "context": [],
        "forwardedProps": {},
    }


def missing_from(body: dict) -> list[str]:
    """What the model was not shown, by name; empty when the request carries all of it.

    Anywhere in the request counts, system prompt and messages alike: where a framework puts an
    instruction is its business, that it arrives at all is the contract.
    """
    text = json.dumps(body)
    return [name for name, marker in MARKERS.items() if marker not in text]


def openai_environment(base: str, model: str = "contract-model") -> dict[str, str]:
    """An OpenAI-compatible endpoint at `base`, the way the setup screen configures one."""
    return {
        "BOT_PROVIDER": "",
        "BOT_MODEL": model,
        "OPENAI_API_KEY": "contract-key",
        "OPENAI_BASE_URL": f"{base}/v1",
        "ANTHROPIC_API_KEY": "",
    }


def anthropic_environment(base: str, model: str = "claude-sonnet-5-5") -> dict[str, str]:
    return {
        "BOT_PROVIDER": "anthropic",
        "BOT_MODEL": model,
        "ANTHROPIC_API_KEY": "contract-key",
        "ANTHROPIC_BASE_URL": base,
        "OPENAI_API_KEY": "",
        "OPENAI_BASE_URL": "",
    }


# OpenBot's model gateway, as a harness it runs reaches it: the deployment's gateway token in the
# environment, and the token the server minted for one run, in its organization, on the run.
DEPLOYMENT_KEY = "contract-deployment-gateway-token"
RUN_KEY = "obgw_contract-run-token"


def gateway_environment(wire: str):
    """An environment function, like `openai_environment`, for the gateway's `wire` at `base`."""

    def environment(base: str, model: str = "contract-model") -> dict[str, str]:
        gateway = f"{base}/api/model-provider"
        if wire == "anthropic":
            return {
                "BOT_PROVIDER": "anthropic",
                "BOT_MODEL": "claude-sonnet-5-5",
                "ANTHROPIC_API_KEY": DEPLOYMENT_KEY,
                "ANTHROPIC_BASE_URL": f"{gateway}/anthropic",
                "OPENAI_API_KEY": "",
                "OPENAI_BASE_URL": "",
            }
        return {
            "BOT_PROVIDER": "",
            "BOT_MODEL": model,
            "OPENAI_API_KEY": DEPLOYMENT_KEY,
            "OPENAI_BASE_URL": f"{gateway}/v1",
            "ANTHROPIC_API_KEY": "",
        }

    environment.__name__ = f"gateway_{wire}_environment"
    return environment


def with_run_key(body: dict, wire: str, refresh: str | None = None) -> dict:
    """`body` as the server sends a harness it runs: with the run's own gateway token.

    With `refresh`, the route also carries the credential that renews the token when it runs out.
    """
    route = {"via": wire, "token": RUN_KEY, **({"refresh": refresh} if refresh else {})}
    return {
        **body,
        "forwardedProps": {
            **(body.get("forwardedProps") or {}),
            "openbotModelRoute": route,
            "openbotOrganization": "contract-organization",
        },
    }


# A run's pass that runs out part way, the credential that renews it, and the pass it is renewed to.
REFRESH_KEY = "obgr_contract-refresh-credential"
FRESH_KEY = "obgw_contract-fresh-run-token"
# What the gateway answers a pass that ran out with, on each wire (and `x-openbot-pass: expired`).
EXPIRED_BODIES = {
    "anthropic": {
        "type": "error",
        "error": {
            "type": "authentication_error",
            "message": "OpenBot couldn't tell who sent this model request.",
        },
    },
    "openai": {
        "error": {
            "message": "OpenBot couldn't tell who sent this model request.",
            "type": "authentication_error",
            "code": "openbot_gateway_401",
        }
    },
}


class PassGate:
    """OpenBot's model gateway's passes, in front of `fake_provider`.

    A model call on a pass in `expired` is refused with the gateway's 401 for a pass that ran out
    (`x-openbot-pass: expired`, unless not `flagged`: then a bare 401, as a provider's own refusal
    of a key passes through). `POST /api/model-provider/pass` with `refresh` as its bearer answers
    `fresh`, unless `refuse_pass`; every credential it was offered is in `passes`. As the server
    does, it renews only for the engine that holds the pass: the request must also carry `engine`,
    the engine's `MANAGED_AGENT_TOKEN`, as `x-openbot-agent-token` (each one offered is in
    `engines`); a model call that carries it is in `leaked`. `renew_delay` holds each renewal that
    long, so calls that ran out together are seen to wait on one.
    """

    def __init__(
        self,
        *,
        expired: tuple[str, ...] = (RUN_KEY,),
        refresh: str = REFRESH_KEY,
        fresh: str = FRESH_KEY,
        engine: str = "contract-token",
        flagged: bool = True,
        refuse_pass: bool = False,
        renew_delay: float = 0.0,
    ):
        self.expired = set(expired)
        self.refresh = refresh
        self.fresh = fresh
        self.engine = engine
        self.flagged = flagged
        self.refuse_pass = refuse_pass
        self.renew_delay = renew_delay
        self.passes: list[str] = []
        self.engines: list[str | None] = []
        self.leaked: list[str] = []

    async def renew(self, bearer: str, engine: str | None):
        import asyncio

        from fastapi.responses import JSONResponse

        self.passes.append(bearer)
        self.engines.append(engine)
        if self.renew_delay:
            await asyncio.sleep(self.renew_delay)
        if self.refuse_pass or bearer != self.refresh or engine != self.engine:
            return JSONResponse(EXPIRED_BODIES["openai"], status_code=401)
        return JSONResponse({"token": self.fresh})

    def refusal(self, key: str, path: str):
        from fastapi.responses import JSONResponse

        if key not in self.expired:
            return None
        wire = "anthropic" if path.endswith("/messages") else "openai"
        headers = {"x-openbot-pass": "expired"} if self.flagged else {}
        return JSONResponse(EXPIRED_BODIES[wire], status_code=401, headers=headers)


def check_pass_refresh(app_for, wire: str, *, path: str = "/", token: str = "contract-token") -> None:
    """A run whose pass runs out part way renews it once and finishes with its answer.

    The run's first model call is refused because its pass ran out. The harness asks the gateway for
    a fresh one with the run's refresh credential, once, sends the call again with it, and every
    later call of the run carries the fresh pass. See `shared/run_model_key.py`.
    """
    from fastapi.testclient import TestClient

    keys: list[str] = []
    gate = PassGate(engine=token)
    with fake_provider(keys, gate) as (base, bodies):
        with TestClient(app_for(gateway_environment(wire)(base))) as client:
            started = len(keys)
            response = client.post(
                path,
                json=with_run_key(conversation(), wire, refresh=REFRESH_KEY),
                headers={"x-openbot-agent-token": token},
            )
            assert response.status_code == 200, response.text
            types = [e["type"] for e in run_events(response.text)]
            assert "RUN_FINISHED" in types and "RUN_ERROR" not in types, response.text
    ran = keys[started:]
    assert gate.passes == [REFRESH_KEY], gate.passes
    # The renewal, and only the renewal, carried the engine's own secret.
    assert gate.engines == [token] and gate.leaked == [], (gate.engines, gate.leaked)
    assert ran[:1] == [RUN_KEY], ran
    assert ran[1:] and set(ran[1:]) == {FRESH_KEY}, ran
    assert bodies, "the model was never answered"
    text = json.dumps(bodies)
    assert REFRESH_KEY not in text and FRESH_KEY not in text and RUN_KEY not in text


def check_run_keys(keys: list[str], ran_with_token: int, bodies: list[dict]) -> None:
    """The first `ran_with_token` model requests carried the run's token, the rest the environment's.

    And neither the token nor the organization reached the model in a request body.
    """
    assert ran_with_token > 0, "the run with a token never reached the model"
    assert set(keys[:ran_with_token]) == {RUN_KEY}, keys
    assert keys[ran_with_token:] and set(keys[ran_with_token:]) == {DEPLOYMENT_KEY}, keys
    text = json.dumps(bodies)
    assert RUN_KEY not in text and "contract-organization" not in text


def check_gateway_keys(app_for, wire: str, *, path: str = "/", token: str = "contract-token") -> None:
    """A harness calls the gateway with its run's token, and with the environment's key without one.

    `app_for(environment)` sets `environment` (a dict) for the harness and answers its app on a
    fresh import. Two runs on one process, as the server sends them: the first with a token, the
    second without.
    """
    from fastapi.testclient import TestClient

    keys: list[str] = []
    with fake_provider(keys) as (base, bodies):
        with TestClient(app_for(gateway_environment(wire)(base))) as client:
            # What a framework asks at start (a model listing) is no run's, and keeps its key.
            started = len(keys)
            ran_with_token = 0
            runs = (
                with_run_key(conversation(), wire),
                conversation(thread_id="contract-thread-2", run_id="contract-run-2"),
            )
            for body in runs:
                response = client.post(path, json=body, headers={"x-openbot-agent-token": token})
                assert response.status_code == 200, response.text
                types = [e["type"] for e in run_events(response.text)]
                assert "RUN_FINISHED" in types, response.text
                if not ran_with_token:
                    ran_with_token = len(keys) - started
    check_run_keys(keys[started:], ran_with_token, bodies)


def contract_cache_key(thread_id: str) -> str:
    """The key OpenBot sends for a thread: `openbot-` and 32 hex of its SHA-256 (toolkit's own)."""
    import hashlib

    return f"openbot-{hashlib.sha256(thread_id.encode('utf-8')).hexdigest()[:32]}"


def check_prompt_cache_key(
    app_for, *, path: str = "/", token: str = "contract-token", with_token: bool = True
) -> None:
    """Every OpenAI call of a run carries OpenAI's prompt cache key for the run's thread.

    Three runs on one process, as the server sends them: two of one thread, one of another. Each
    OpenAI call (Chat Completions or Responses) of a run is keyed by its own thread, the same key on
    every call and run of that thread and another for the other, and the thread's id itself is
    never sent. Through OpenBot's model gateway, with the run's token (`with_token`) and on the
    deployment's key alike. See `shared/run_model_key.py`.
    """
    from fastapi.testclient import TestClient

    keyed = []
    with fake_provider() as (base, bodies):
        with TestClient(app_for(gateway_environment("openai")(base))) as client:
            for thread, run in (
                ("contract-thread", "contract-run"),
                ("contract-thread", "contract-run-2"),
                ("contract-thread-other", "contract-run-3"),
            ):
                started = len(bodies)
                body = conversation(thread_id=thread, run_id=run)
                if run == "contract-run-2":
                    # The thread's next run, as the server sends it: the answer, then a new turn.
                    body["messages"] += [
                        {"id": "a2", "role": "assistant", "content": "ok"},
                        {"id": "u3", "role": "user", "content": "And one more thing?"},
                    ]
                response = client.post(
                    path,
                    json=with_run_key(body, "openai") if with_token else body,
                    headers={"x-openbot-agent-token": token},
                )
                assert response.status_code == 200, response.text
                types = [e["type"] for e in run_events(response.text)]
                assert "RUN_FINISHED" in types, response.text
                calls = bodies[started:]
                assert calls, f"the run on {thread} never reached the model"
                keyed.append((thread, [call.get("prompt_cache_key") for call in calls]))
    for thread, keys in keyed:
        assert keys == [contract_cache_key(thread)] * len(keys), (thread, keys)
    assert "contract-thread" not in json.dumps([keys for _, keys in keyed])


def check_refused_prompt_cache_key(app_for, *, path: str = "/", token: str = "contract-token") -> None:
    """An address that refuses the key still answers the run, and is sent no key again.

    An older server's gateway can send the key on to an OpenAI-compatible address that does not
    know it, which answers 400 naming it: the call is sent again as the framework made it, the run
    finishes, and the next run's calls carry no key at all. See `shared/run_model_key.py`.
    """
    from fastapi.testclient import TestClient

    with fake_provider(refuse_cache_key=True) as (base, bodies):
        with TestClient(app_for(gateway_environment("openai")(base))) as client:
            seen = []
            for run in ("contract-run", "contract-run-2"):
                started = len(bodies)
                response = client.post(
                    path,
                    json=with_run_key(conversation(run_id=run), "openai"),
                    headers={"x-openbot-agent-token": token},
                )
                assert response.status_code == 200, response.text
                types = [e["type"] for e in run_events(response.text)]
                assert "RUN_FINISHED" in types and "RUN_ERROR" not in types, response.text
                seen.append([call.get("prompt_cache_key") for call in bodies[started:]])
    first, second = seen
    # The first call was keyed and refused, then sent again without the key.
    assert first[:2] == [contract_cache_key("contract-thread"), None], first
    assert second and set(second) == {None}, second


@contextmanager
def fake_provider(
    keys: list[str] | None = None,
    gate: PassGate | None = None,
    refuse_cache_key: bool = False,
    headers: list[tuple[str, dict]] | None = None,
    overloaded: int = 0,
) -> Iterator[tuple[str, list[dict]]]:
    """An OpenAI- and Anthropic-compatible model on localhost that answers "ok" and records bodies.

    Yields `(base_url, bodies)`: every request body in arrival order. Serves Chat Completions,
    Responses and Messages, streamed and not, since which one a framework uses is its own choice.
    Given `keys`, also writes down the key each model request presented, as OpenAI's SDK sends it
    (`Authorization: Bearer`) or Anthropic's (`x-api-key`). Given `gate`, the gateway's passes
    stand in front of it (`PassGate`). With `refuse_cache_key`, an OpenAI call that carries
    `prompt_cache_key` is refused as an OpenAI-compatible address that does not know it refuses it.
    Given `headers`, writes down each request's path and headers. With `overloaded`, the first that
    many Messages calls are answered as Anthropic answers a model at capacity (529,
    `overloaded_error`).
    """
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse, StreamingResponse

    bodies: list[dict] = []
    app = FastAPI()

    def refusing(body: dict):
        if not refuse_cache_key or "prompt_cache_key" not in body:
            return None
        return JSONResponse(
            {
                "error": {
                    "message": "Unrecognized request argument supplied: prompt_cache_key",
                    "type": "invalid_request_error",
                    "param": "prompt_cache_key",
                    "code": None,
                }
            },
            status_code=400,
        )

    if keys is not None or gate is not None or headers is not None:

        @app.middleware("http")
        async def presented(request: Request, call_next):
            if headers is not None:
                headers.append((request.url.path, dict(request.headers)))
            bearer = request.headers.get("authorization", "")
            key = (
                bearer[len("Bearer ") :]
                if bearer.startswith("Bearer ")
                else request.headers.get("x-api-key", "")
            )
            engine = request.headers.get("x-openbot-agent-token")
            if gate is not None and request.url.path == "/pass":
                return await gate.renew(key, engine)
            if gate is not None and engine is not None:
                gate.leaked.append(request.url.path)
            if keys is not None:
                keys.append(key)
            refused = gate.refusal(key, request.url.path) if gate is not None else None
            return refused or await call_next(request)

    def sse(lines):
        async def stream():
            for line in lines:
                yield line

        return StreamingResponse(stream(), media_type="text/event-stream")

    @app.post("/v1/chat/completions")
    async def chat(request: Request):
        body = await request.json()
        bodies.append(body)
        refused = refusing(body)
        if refused is not None:
            return refused
        model = body.get("model", "contract-model")
        if not body.get("stream"):
            return JSONResponse(
                {
                    "id": "c",
                    "object": "chat.completion",
                    "created": 0,
                    "model": model,
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "stop",
                            "message": {"role": "assistant", "content": "ok"},
                        }
                    ],
                    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
                }
            )
        chunk = {
            "id": "c",
            "object": "chat.completion.chunk",
            "created": 0,
            "model": model,
            "choices": [
                {"index": 0, "delta": {"role": "assistant", "content": "ok"}, "finish_reason": None}
            ],
        }
        done = {**chunk, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
        return sse(
            [f"data: {json.dumps(chunk)}\n\n", f"data: {json.dumps(done)}\n\n", "data: [DONE]\n\n"]
        )

    @app.post("/v1/responses")
    async def responses(request: Request):
        body = await request.json()
        bodies.append(body)
        refused = refusing(body)
        if refused is not None:
            return refused
        model = body.get("model", "contract-model")
        item = {
            "id": "msg",
            "type": "message",
            "role": "assistant",
            "status": "completed",
            "content": [{"type": "output_text", "text": "ok", "annotations": []}],
        }
        response = {
            "id": "resp",
            "object": "response",
            "created_at": 0,
            "model": model,
            "status": "completed",
            "output": [item],
            "parallel_tool_calls": False,
            "tool_choice": "auto",
            "tools": [],
            "usage": {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2},
        }
        if not body.get("stream"):
            return JSONResponse(response)
        events = [
            {"type": "response.created", "response": {**response, "status": "in_progress", "output": []}},
            {"type": "response.output_item.added", "output_index": 0, "item": {**item, "content": []}},
            {"type": "response.output_text.delta", "output_index": 0, "content_index": 0, "item_id": "msg", "delta": "ok"},
            {"type": "response.output_item.done", "output_index": 0, "item": item},
            {"type": "response.completed", "response": response},
        ]
        return sse(
            [
                f"event: {event['type']}\ndata: {json.dumps({**event, 'sequence_number': index})}\n\n"
                for index, event in enumerate(events)
            ]
        )

    busy = {"left": overloaded}

    @app.post("/v1/messages")
    async def messages(request: Request):
        body = await request.json()
        bodies.append(body)
        if busy["left"] > 0:
            busy["left"] -= 1
            return JSONResponse(
                {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}},
                status_code=529,
            )
        message = {
            "id": "msg",
            "type": "message",
            "role": "assistant",
            "model": body.get("model", "claude"),
            "stop_sequence": None,
        }
        if not body.get("stream"):
            return JSONResponse(
                {
                    **message,
                    "content": [{"type": "text", "text": "ok"}],
                    "stop_reason": "end_turn",
                    "usage": {"input_tokens": 1, "output_tokens": 1},
                }
            )
        events = [
            ("message_start", {"type": "message_start", "message": {**message, "content": [], "stop_reason": None, "usage": {"input_tokens": 1, "output_tokens": 0}}}),
            ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
            ("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "ok"}}),
            ("content_block_stop", {"type": "content_block_stop", "index": 0}),
            ("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 1}}),
            ("message_stop", {"type": "message_stop"}),
        ]
        return sse([f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events])

    with _serving(app) as base:
        yield base, bodies


# Gemini 3 and later give the first function call of each model step a thought signature, and refuse
# a request whose current turn (everything after the newest user message) holds a step whose first
# call comes back without it: https://ai.google.dev/gemini-api/docs/thought-signatures. Google's
# OpenAI-compatible endpoint carries it as `tool_calls[i].extra_content.google.thought_signature`.
GEMINI_MODEL = "gemini-3.8-flash"
# Google's documented values for a call whose signature is not available, which skip the check.
GEMINI_DUMMY_SIGNATURES = ("skip_thought_signature_validator", "context_engineering_is_the_way_to_go")
GEMINI_MISSING = (
    "Function call is missing a thought_signature in functionCall parts. This is required for "
    "tools to work correctly, and missing thought_signature may lead to degraded model "
    "performance. Additional data, function call `default_api:{name}` , position {position}. "
    "Please refer to https://ai.google.dev/gemini-api/docs/thought-signatures for more details."
)
LOOK_UP_ORDER = {
    "name": "look_up_order",
    "description": "Look up the status of an order by its number.",
    "parameters": {
        "type": "object",
        "properties": {"order": {"type": "string", "description": "The order number."}},
        "required": ["order"],
    },
}


def gemini_environment(base: str, model: str = GEMINI_MODEL) -> dict[str, str]:
    """A Gemini model on OpenBot's model gateway at `base`, as OpenBot Cloud's AI connection runs it.

    An OpenAI-compatible address, as a Gemini key saved in Settings or OpenBot Desktop is too
    (Google's own host, which a test cannot serve).
    """
    return {
        "BOT_PROVIDER": "",
        "BOT_MODEL": model,
        "OPENAI_API_KEY": "contract-key",
        "OPENAI_BASE_URL": f"{base}/api/model-provider/v1",
        "ANTHROPIC_API_KEY": "",
        "GOOGLE_API_KEY": "",
    }


def tool_call_run(thread_id: str, messages: list[dict], run_id: str = "gemini-run") -> dict:
    return {
        "threadId": thread_id,
        "runId": run_id,
        "state": {},
        "messages": messages,
        "tools": [LOOK_UP_ORDER],
        "context": [],
        "forwardedProps": {},
    }


@contextmanager
def fake_gemini() -> Iterator[tuple[str, dict]]:
    """Gemini at its OpenAI-compatible Chat Completions, with its thought-signature rule.

    A request with no tool result pending gets a call to `look_up_order`, signed. A request after a
    tool result is checked as Gemini checks it: the first call of each step in the current turn must
    carry the signature Gemini gave it, or one of Google's documented dummies; otherwise it is
    refused with Google's 400. Yields `(base_url, state)`, where `state` holds `issued` (the
    signature given, by call id), `returned` (the signature each checked step carried) and
    `refusals`. Served at `/v1/...` and at the gateway's `/api/model-provider/v1/...`. A Responses
    API call is refused as Google refuses it, 404 with an empty body.
    """
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse, StreamingResponse

    state: dict[str, Any] = {"issued": {}, "returned": [], "refusals": [], "bodies": []}
    app = FastAPI()

    def says_something(message: dict) -> bool:
        content = message.get("content")
        if isinstance(content, list):
            return any(isinstance(part, dict) and (part.get("text") or "").strip() for part in content)
        return bool((content or "").strip()) if isinstance(content, str) else False

    def turn_start(messages: list[dict]) -> int:
        """The newest user message with words: where Gemini's current turn begins."""
        return max(
            (i for i, m in enumerate(messages) if m.get("role") == "user" and says_something(m)),
            default=-1,
        )

    def refusal(body: dict) -> str | None:
        messages = body.get("messages") or []
        start = turn_start(messages)
        for index, message in enumerate(messages[start + 1 :], start + 1):
            calls = message.get("tool_calls") if message.get("role") == "assistant" else None
            if not calls:
                continue
            first = calls[0]
            google = (first.get("extra_content") or {}).get("google") or {}
            signature = google.get("thought_signature")
            state["returned"].append(signature)
            if signature in GEMINI_DUMMY_SIGNATURES:
                continue
            if not signature:
                return GEMINI_MISSING.format(name=first["function"]["name"], position=index)
            if signature != state["issued"].get(first.get("id")):
                return "Thought signature is not valid."
        return None

    @app.post("/v1/chat/completions")
    async def chat(request: Request):
        body = await request.json()
        state["bodies"].append(body)
        refused = refusal(body)
        if refused:
            state["refusals"].append(refused)
            error = {"code": 400, "message": refused, "status": "INVALID_ARGUMENT"}
            return JSONResponse([{"error": error}], status_code=400)
        messages = body.get("messages") or []
        model = body.get("model", GEMINI_MODEL)
        if any(m.get("role") == "tool" for m in messages[turn_start(messages) + 1 :]):
            message = {"role": "assistant", "content": "Order 42 has shipped."}
            finish = "stop"
        else:
            number = len(state["issued"]) + 1
            call_id = f"call_gemini_{number}"
            signature = base64.b64encode(f"gemini-signature-{number}".encode()).decode()
            state["issued"][call_id] = signature
            message = {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {
                        "id": call_id,
                        "type": "function",
                        "function": {"name": "look_up_order", "arguments": '{"order": "42"}'},
                        "extra_content": {"google": {"thought_signature": signature}},
                    }
                ],
            }
            finish = "tool_calls"
        usage = {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}
        head = {"id": "gemini", "created": 0, "model": model}
        if not body.get("stream"):
            choice = {"index": 0, "finish_reason": finish, "message": message}
            return JSONResponse({**head, "object": "chat.completion", "choices": [choice], "usage": usage})
        # Streamed in Google's own shape, as captured from generativelanguage.googleapis.com on
        # 2026-12-10 (gemini-3.8-flash): the whole answer or the whole call in the first chunk, a
        # call with no `index`, `usage` on every chunk, and a last chunk that finishes with "stop"
        # even after a call, carrying the answer's own thought signature when it was words.
        chunk = {**head, "object": "chat.completion.chunk", "usage": usage}
        delta = {key: value for key, value in message.items() if value is not None}
        last: dict[str, Any] = {"role": "assistant"}
        if "tool_calls" not in delta:
            signature = base64.b64encode(b"gemini-answer-signature").decode()
            last["extra_content"] = {"google": {"thought_signature": signature}}
        chunks = [
            {**chunk, "choices": [{"delta": delta, "index": 0}]},
            {**chunk, "choices": [{"delta": last, "finish_reason": "stop", "index": 0}]},
        ]

        async def stream():
            for chunk in chunks:
                yield f"data: {json.dumps(chunk)}\n\n"
            yield "data: [DONE]\n\n"

        return StreamingResponse(stream(), media_type="text/event-stream")

    @app.post("/v1/responses")
    async def no_responses_api(request: Request):
        """Google serves no Responses API: 404 with an empty body, as its own host answers."""
        from fastapi.responses import Response

        state["bodies"].append(await request.json())
        return Response(status_code=404)

    with _serving(app) as base:
        yield base, state


def check_gemini_handback(
    app_for,
    *,
    path: str = "/",
    token: str = "contract-token",
    warm: bool = True,
    thread_keeps_signature: bool = True,
) -> dict:
    """A Bot on Gemini 3 finishes a tool call the server ran between two runs.

    Run one: the person asks, the model calls `look_up_order`, and the run ends with the call, as it
    does for every tool the server runs. Run two: the thread comes back as the server sends it, the
    call (with the `encryptedValue` the run gave it, if any, unless not `thread_keeps_signature`, as
    in a thread from before) and its result. `warm` sends run two to the same process; otherwise to
    a fresh one, as on a second replica or after a restart. Answers the fake's state.
    """
    from fastapi.testclient import TestClient

    headers = {"x-openbot-agent-token": token}
    thread = f"gemini-{'warm' if warm else 'cold'}"
    asked = {"id": "u1", "role": "user", "content": "What is the status of order 42?"}
    with fake_gemini() as (base, state):
        environment = gemini_environment(base)
        with TestClient(app_for(environment)) as client:
            first = client.post(path, json=tool_call_run(thread, [asked], "run-1"), headers=headers)
            assert first.status_code == 200, first.text
            tool_call = _the_call(run_events(first.text))
            if not thread_keeps_signature:
                tool_call.pop("encryptedValue", None)
            messages = [
                asked,
                {"id": "a1", "role": "assistant", "content": "", "toolCalls": [tool_call]},
                {"id": "t1", "role": "tool", "toolCallId": tool_call["id"], "content": '{"status": "shipped"}'},
            ]
            second_run = tool_call_run(thread, messages, "run-2")
            if warm:
                second = client.post(path, json=second_run, headers=headers)
        if not warm:
            with TestClient(app_for(environment)) as client:
                second = client.post(path, json=second_run, headers=headers)
    assert second.status_code == 200, second.text
    assert state["refusals"] == [], state["refusals"]
    types = [e["type"] for e in run_events(second.text)]
    assert "RUN_ERROR" not in types and "RUN_FINISHED" in types, second.text
    assert state["returned"], "the handed-back call never reached Gemini as a call"
    return state


def _the_call(events: list[dict]) -> dict:
    """The one tool call a run made, as the thread keeps it after the run.

    From the run's last MESSAGES_SNAPSHOT when it sent one, otherwise from its tool call events
    (START, ARGS and END, or CHUNKs, as the integration chooses). A REASONING_ENCRYPTED_VALUE for the
    call becomes its `encryptedValue`, as AG-UI's client applies it.
    """
    snapshots = [e for e in events if e["type"] == "MESSAGES_SNAPSHOT"]
    if snapshots:
        [call] = [
            call
            for message in snapshots[-1]["messages"]
            if message.get("role") == "assistant"
            for call in message.get("toolCalls") or []
        ]
        # Only what an AG-UI tool call holds comes back in the thread; anything else a snapshot
        # carries (a provider's own fields) does not.
        call = {key: call[key] for key in ("id", "type", "function", "encryptedValue") if key in call}
    else:
        [started] = [
            e for e in events if e["type"] in ("TOOL_CALL_START", "TOOL_CALL_CHUNK") and e.get("toolCallName")
        ]
        call_id = started["toolCallId"]
        arguments = "".join(
            e.get("delta") or ""
            for e in events
            if e["type"] in ("TOOL_CALL_ARGS", "TOOL_CALL_CHUNK") and e.get("toolCallId", call_id) == call_id
        )
        call = {
            "id": call_id,
            "type": "function",
            "function": {"name": started["toolCallName"], "arguments": arguments or "{}"},
        }
    for e in events:
        if e["type"] == "REASONING_ENCRYPTED_VALUE" and e.get("subtype") == "tool-call" and e.get("entityId") == call["id"]:
            call["encryptedValue"] = e["encryptedValue"]
    return call


@contextmanager
def _serving(app) -> Iterator[str]:
    """`app` on 127.0.0.1, also at OpenBot's model gateway addresses. Yields its base url."""
    import uvicorn

    # Bound here and handed to the server, so the port is never free for another process.
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]

    async def served(scope, receive, send):
        # Also at OpenBot's model gateway addresses (`gateway_environment`), as the gateway serves
        # each wire: `/api/model-provider/v1/...` and `/api/model-provider/anthropic/v1/...`.
        path = scope.get("path", "")
        for prefix in ("/api/model-provider/anthropic", "/api/model-provider"):
            if path.startswith(prefix + "/"):
                scope = {key: value for key, value in scope.items() if key != "raw_path"}
                scope["path"] = path[len(prefix) :]
                break
        await app(scope, receive, send)

    server = uvicorn.Server(uvicorn.Config(served, log_level="error"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started and time.monotonic() < deadline:
        # exact-wait: polls a flag on this process's own server thread.
        time.sleep(0.01)
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        thread.join(timeout=10)
        listener.close()


def run_events(response_text: str) -> list[dict[str, Any]]:
    """The AG-UI events in an SSE response body, for asserting the run finished cleanly."""
    events = []
    for line in response_text.splitlines():
        if line.startswith("data:"):
            payload = line[len("data:"):].strip()
            if payload:
                try:
                    events.append(json.loads(payload))
                except json.JSONDecodeError:
                    pass
    return events
