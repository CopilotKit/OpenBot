import importlib
import json
import socket
import sys
import threading
import time
from pathlib import Path

import pytest
import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

TOKEN = "test-token"
RUN = {
    "threadId": "thread-1",
    "runId": "run-1",
    "state": {},
    "messages": [{"id": "m1", "role": "user", "content": "Say hello"}],
    "tools": [],
    "context": [],
    "forwardedProps": {},
}


def _sse(events):
    async def stream():
        for event in events:
            yield event

    return StreamingResponse(stream(), media_type="text/event-stream")


def _provider_app(seen, bodies):
    app = FastAPI()

    @app.post("/v1/chat/completions")
    async def openai_chat(request: Request):
        body = await request.json()
        seen.append(("openai", body["model"]))
        bodies.append(body)
        # Strict OpenAI-compatible endpoints (including Google's Gemini endpoint) reject unknown
        # Agno-internal fields under `tools[i].function` such as `external_execution`.
        for idx, tool in enumerate(body.get("tools") or []):
            fn = tool.get("function") if isinstance(tool, dict) else None
            if isinstance(fn, dict):
                for forbidden in ("external_execution", "requires_confirmation", "approval_type"):
                    if forbidden in fn:
                        return JSONResponse(
                            {
                                "error": {
                                    "code": 400,
                                    "message": (
                                        f'Invalid JSON payload received. Unknown name "{forbidden}"'
                                        f" at 'tools[{idx}].function': Cannot find field."
                                    ),
                                    "status": "INVALID_ARGUMENT",
                                }
                            },
                            status_code=400,
                        )
        if not body.get("stream"):
            return JSONResponse(
                {
                    "id": "c",
                    "object": "chat.completion",
                    "created": 0,
                    "model": body["model"],
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "stop",
                            "message": {"role": "assistant", "content": "hello"},
                        }
                    ],
                }
            )
        chunk = {
            "id": "c",
            "object": "chat.completion.chunk",
            "created": 0,
            "model": body["model"],
            "choices": [
                {
                    "index": 0,
                    "delta": {"role": "assistant", "content": "hello"},
                    "finish_reason": None,
                }
            ],
        }
        done = {**chunk, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
        return _sse(
            [f"data: {json.dumps(chunk)}\n\n", f"data: {json.dumps(done)}\n\n", "data: [DONE]\n\n"]
        )

    @app.post("/v1/responses")
    async def openai_responses(request: Request):
        """OpenAI's Responses API, where a model that needs it is sent (`openai_api`)."""
        body = await request.json()
        seen.append(("openai-responses", body["model"]))
        bodies.append(body)
        item = {
            "id": "msg",
            "type": "message",
            "role": "assistant",
            "status": "completed",
            "content": [{"type": "output_text", "text": "hello", "annotations": []}],
        }
        response = {
            "id": "resp",
            "object": "response",
            "created_at": 0,
            "model": body["model"],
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
            {"type": "response.output_item.added", "output_index": 0, "item": {**item, "content": [], "status": "in_progress"}},
            {"type": "response.output_text.delta", "output_index": 0, "content_index": 0, "item_id": "msg", "delta": "hello"},
            {"type": "response.output_item.done", "output_index": 0, "item": item},
            {"type": "response.completed", "response": response},
        ]
        return _sse(
            [
                f"event: {event['type']}\ndata: {json.dumps({**event, 'sequence_number': index})}\n\n"
                for index, event in enumerate(events)
            ]
        )

    @app.post("/v1/messages")
    async def anthropic_messages(request: Request):
        body = await request.json()
        seen.append(("anthropic", body["model"]))
        bodies.append(body)
        # What Anthropic answers for Claude 4.5 and 4.6 (Haiku, Sonnet and Opus), word for word
        # from the model-compatibility run: they take a temperature or a `top_p`, never both.
        if "temperature" in body and "top_p" in body:
            return JSONResponse(
                {
                    "type": "error",
                    "error": {
                        "type": "invalid_request_error",
                        "message": "`temperature` and `top_p` cannot both be specified for this model.",
                    },
                },
                status_code=400,
            )
        message = {
            "id": "msg",
            "type": "message",
            "role": "assistant",
            "model": body["model"],
            "stop_sequence": None,
        }
        if not body.get("stream"):
            return JSONResponse(
                {
                    **message,
                    "content": [{"type": "text", "text": "hello"}],
                    "stop_reason": "end_turn",
                    "usage": {"input_tokens": 1, "output_tokens": 1},
                }
            )
        events = [
            ("message_start", {"type": "message_start", "message": {**message, "content": [], "stop_reason": None, "usage": {"input_tokens": 1, "output_tokens": 0}}}),
            ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
            ("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "hello"}}),
            ("content_block_stop", {"type": "content_block_stop", "index": 0}),
            ("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 1}}),
            ("message_stop", {"type": "message_stop"}),
        ]
        return _sse([f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events])

    return app


@pytest.fixture
def provider():
    seen = []
    bodies = []
    # Bound here and handed to the server, so the port is never free for another process.
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    server = uvicorn.Server(
        uvicorn.Config(_provider_app(seen, bodies), log_level="error")
    )
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.01)
    yield f"http://127.0.0.1:{port}", seen, bodies
    server.should_exit = True
    thread.join(timeout=10)
    listener.close()


CHOICES = {
    "an Anthropic key": (
        lambda base: {
            "BOT_PROVIDER": "anthropic",
            "BOT_MODEL": "claude-sonnet-4-5",
            "ANTHROPIC_API_KEY": "test-key",
            "ANTHROPIC_BASE_URL": base,
            "OPENAI_API_KEY": "",
            "OPENAI_BASE_URL": "",
        },
        ("anthropic", "claude-sonnet-4-5"),
    ),
    "an OpenAI-compatible endpoint": (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "local-model",
            "OPENAI_API_KEY": "no-key-needed",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai", "local-model"),
    ),
    # An endpoint that namespaces its catalogue. The whole name has to reach it; a slash is not a
    # provider already being named. GPT-5.6 takes function tools only on the Responses API, so it
    # is sent there (`openai_api` in shared/model_providers.py).
    "an OpenAI-compatible endpoint that namespaces its catalogue": (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "openai/gpt-5.6-terra",
            "OPENAI_API_KEY": "no-key-needed",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai-responses", "openai/gpt-5.6-terra"),
    ),
    "an OpenAI-compatible endpoint whose model name contains a slash": (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "qwen/qwen3-8b",
            "OPENAI_API_KEY": "no-key-needed",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai", "qwen/qwen3-8b"),
    ),
    # The default: Compose passes `gpt-5.5` when the model screen names no model, and Agno sends a
    # temperature and a `top_p` on every request, which LiteLLM refuses for that reasoning model.
    # It is sent to the Responses API, as every Bot sends it (`openai_api`).
    "an OpenAI key": (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "gpt-5.5",
            "OPENAI_API_KEY": "test-key",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai-responses", "gpt-5.5"),
    ),
}


@pytest.mark.parametrize("choice", list(CHOICES))
def test_a_run_reaches_the_model_the_setup_screen_chose(monkeypatch, provider, choice):
    base, seen, _ = provider
    environment, expected = CHOICES[choice]
    response = _run(monkeypatch, environment(base))

    assert response.status_code == 200
    assert '"RUN_FINISHED"' in response.text
    assert '"RUN_ERROR"' not in response.text
    assert seen == [expected]


# The Claude models the picker lists that take a temperature or a `top_p` but not both. Agno sends
# both on every request (0.7 and 1.0), so every run on one of them was refused before this Bot
# answered.
CLAUDE_TAKING_ONE_SAMPLING_PARAM = [
    "claude-haiku-4-5",
    "claude-opus-4-5",
    "claude-opus-4-6",
    "claude-sonnet-4-5",
    "claude-sonnet-4-6",
]


@pytest.mark.parametrize("model", CLAUDE_TAKING_ONE_SAMPLING_PARAM)
def test_a_claude_model_is_sent_a_temperature_and_no_top_p(monkeypatch, provider, model):
    base, seen, bodies = provider
    response = _run(
        monkeypatch,
        {
            "BOT_PROVIDER": "anthropic",
            "BOT_MODEL": model,
            "ANTHROPIC_API_KEY": "test-key",
            "ANTHROPIC_BASE_URL": base,
            "OPENAI_API_KEY": "",
            "OPENAI_BASE_URL": "",
        },
    )

    assert response.status_code == 200
    assert '"RUN_ERROR"' not in response.text
    assert '"RUN_FINISHED"' in response.text
    assert seen == [("anthropic", model)]
    assert bodies[0]["temperature"] == 0.7
    assert "top_p" not in bodies[0]


def test_frontend_tools_strip_agno_internal_keys_for_strict_endpoints(monkeypatch, provider):
    base, seen, bodies = provider
    run_with_tool = {
        **RUN,
        "tools": [
            {
                "name": "lookup",
                "description": "Look up a record",
                "parameters": {"type": "object", "properties": {}},
            }
        ],
    }
    response = _run(
        monkeypatch,
        {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "gemini-3.8-flash",
            "OPENAI_API_KEY": "test-key",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        run_with_tool,
    )

    assert response.status_code == 200
    assert '"RUN_ERROR"' not in response.text
    assert '"RUN_FINISHED"' in response.text
    assert seen == [("openai", "gemini-3.8-flash")]
    sent_tools = bodies[0]["tools"]
    assert len(sent_tools) == 1
    fn = sent_tools[0]["function"]
    assert fn["name"] == "lookup"
    assert "external_execution" not in fn
    assert "requires_confirmation" not in fn
    assert "approval_type" not in fn


def _run(monkeypatch, environment, run=RUN):
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    for key, value in environment.items():
        monkeypatch.setenv(key, value)

    from src import main

    main = importlib.reload(main)
    return TestClient(main.app).post("/agui", json=run, headers={"x-openbot-agent-token": TOKEN})
