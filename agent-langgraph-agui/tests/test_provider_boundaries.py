import json
import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import httpx2
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src import main
from model_providers import SPEC

_LOOPBACK_SOCKET_GUARD_INSTALLED = False


def _openai_response(model, content):
    return {
        "id": "chatcmpl-openbot-ci",
        "object": "chat.completion",
        "created": 0,
        "model": model,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": "stop",
            }
        ],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    }


def _openai_responses_response(model, content):
    """A non-streamed Responses API answer, in OpenAI's shape."""
    return {
        "id": "resp-openbot-ci",
        "object": "response",
        "created_at": 0,
        "model": model,
        "status": "completed",
        "output": [
            {
                "id": "msg-openbot-ci",
                "type": "message",
                "role": "assistant",
                "status": "completed",
                "content": [
                    {"type": "output_text", "text": content, "annotations": []}
                ],
            }
        ],
        "parallel_tool_calls": False,
        "tool_choice": "auto",
        "tools": [],
        "usage": {
            "input_tokens": 1,
            "input_tokens_details": {"cached_tokens": 0},
            "output_tokens": 1,
            "output_tokens_details": {"reasoning_tokens": 0},
            "total_tokens": 2,
        },
    }


def _install_loopback_socket_guard():
    global _LOOPBACK_SOCKET_GUARD_INSTALLED
    if _LOOPBACK_SOCKET_GUARD_INSTALLED:
        return

    def guard(event, args):
        if event != "socket.connect":
            return
        _sock, address = args
        if not isinstance(address, tuple) or not address:
            raise RuntimeError(f"Blocked non-IP socket connect: {address!r}")
        host = address[0]
        if host not in {"127.0.0.1", "::1", "localhost"}:
            raise RuntimeError(f"Blocked non-loopback socket connect: {address!r}")

    sys.addaudithook(guard)
    _LOOPBACK_SOCKET_GUARD_INSTALLED = True


def _google_response(content):
    return {
        "candidates": [
            {
                "content": {
                    "parts": [{"text": content}],
                    "role": "model",
                },
                "finishReason": "STOP",
                "index": 0,
            }
        ],
        "usageMetadata": {
            "promptTokenCount": 1,
            "candidatesTokenCount": 1,
            "totalTokenCount": 2,
        },
        "modelVersion": "gemini-3.8-flash",
    }


@pytest.fixture
def compatible_endpoint():
    captured = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            captured.append({"path": self.path, "body": body})
            response = json.dumps(
                _openai_response(body["model"], "compatible proof")
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            self.wfile.write(response)

        def log_message(self, *_args):
            # Requests are asserted through captured, without noisy access logs.
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}/v1", captured
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


@pytest.fixture
def google_genai_endpoint():
    captured = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            captured.append(
                {
                    "path": self.path,
                    "x_goog_api_key_present": bool(
                        self.headers.get("x-goog-api-key")
                    ),
                    "body": body,
                }
            )
            response = json.dumps(_google_response("google loopback proof")).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            self.wfile.write(response)

        def log_message(self, *_args):
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}", captured
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


@pytest.fixture(autouse=True)
def provider_environment(monkeypatch):
    for name in list(os.environ):
        if name.startswith(("LANGCHAIN_", "LANGSMITH_")):
            monkeypatch.delenv(name)
    for name in [
        "ALL_PROXY",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_BASE_URL",
        "BOT_MODEL",
        "BOT_PROVIDER",
        "CHATGPT_AUTH_FILE",
        "GOOGLE_API_KEY",
        "GOOGLE_GENERATIVE_AI_BASE_URL",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
        "all_proxy",
        "http_proxy",
        "https_proxy",
        "no_proxy",
    ]:
        monkeypatch.delenv(name, raising=False)


async def _run_answer_with_httpx2_capture(monkeypatch, response_json, messages=None):
    captured = []

    async def send(self, request, **kwargs):
        captured.append(
            {
                "url": str(request.url),
                "headers": dict(request.headers),
                "body": json.loads(request.content.decode()),
            }
        )
        return httpx2.Response(200, json=response_json, request=request)

    monkeypatch.setattr(httpx2.AsyncClient, "send", send)
    result = await main.answer(
        {"messages": messages or [{"role": "user", "content": "Say hello."}]}
    )
    return result, captured


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("model", "request_model"),
    [(None, "gpt-6-luna"), ("", "gpt-6-luna"), ("gpt-ci", "gpt-ci")],
)
async def test_openai_key_without_compatible_endpoint_uses_sdk_default_boundary(
    monkeypatch, model, request_model,
):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-openbot-ci")
    if model is not None:
        monkeypatch.setenv("BOT_MODEL", model)
    monkeypatch.setenv("OPENAI_BASE_URL", "")

    # The spec file's default (gpt-6-luna) takes tools only on the Responses API, so it goes there.
    responses = main.requires_responses_api(request_model)
    result, captured = await _run_answer_with_httpx2_capture(
        monkeypatch,
        _openai_responses_response(request_model, "openai proof")
        if responses
        else _openai_response(request_model, "openai proof"),
    )

    assert result["messages"][0].text == "openai proof"
    assert os.environ.get("OPENAI_BASE_URL") is None
    assert len(captured) == 1
    assert captured[0]["headers"]["authorization"] == "Bearer sk-openbot-ci"
    if responses:
        assert captured[0]["url"] == "https://api.openai.com/v1/responses"
        assert captured[0]["body"]["model"] == request_model
        return
    assert captured[0]["url"] == "https://api.openai.com/v1/chat/completions"
    assert captured[0]["body"] == {
        "messages": [{"content": "Say hello.", "role": "user"}],
        "model": request_model,
        "stream": False,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider", "model", "request_model"),
    [
        ("openai", "gpt-compatible", "gpt-compatible"),
        ("openai", "qwen2.5:1.5b", "qwen2.5:1.5b"),
        (
            "openai",
            "namespace/model:variant:revision",
            "namespace/model:variant:revision",
        ),
        ("openai", "claude-compatible:latest", "claude-compatible:latest"),
        ("anthropic", "openai:qwen2.5:1.5b", "qwen2.5:1.5b"),
    ],
)
async def test_compatible_model_id_reaches_real_http_boundary(
    monkeypatch, compatible_endpoint, provider, model, request_model
):
    base_url, captured = compatible_endpoint
    monkeypatch.setenv("OPENAI_API_KEY", "sk-compatible-ci")
    monkeypatch.setenv("BOT_PROVIDER", provider)
    monkeypatch.setenv("BOT_MODEL", model)
    monkeypatch.setenv("OPENAI_BASE_URL", f"  {base_url}  ")

    result = await main.answer(
        {"messages": [{"role": "user", "content": "Say hello."}]}
    )

    assert result["messages"][0].content == "compatible proof"
    assert os.environ["OPENAI_BASE_URL"] == base_url
    assert captured == [
        {
            "path": "/v1/chat/completions",
            "body": {
                "messages": [{"content": "Say hello.", "role": "user"}],
                "model": request_model,
                "stream": False,
            },
        }
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", [None, "", "   "])
@pytest.mark.parametrize("model", ["claude-compatible:latest", "qwen2.5:1.5b"])
async def test_blank_provider_keeps_opaque_model_at_compatible_endpoint(
    monkeypatch, compatible_endpoint, provider, model
):
    _install_loopback_socket_guard()
    base_url, captured = compatible_endpoint
    if provider is not None:
        monkeypatch.setenv("BOT_PROVIDER", provider)
    monkeypatch.setenv("BOT_MODEL", model)
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-compatible-key")
    monkeypatch.setenv("OPENAI_BASE_URL", base_url)
    # A Claude-like compatible model must not route through another available provider.
    monkeypatch.setenv("ANTHROPIC_API_KEY", "synthetic-anthropic-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", base_url.removesuffix("/v1"))

    result = await main.answer(
        {"messages": [{"role": "user", "content": "Say hello."}]}
    )

    assert result["messages"][0].content == "compatible proof"
    assert captured == [
        {
            "path": "/v1/chat/completions",
            "body": {
                "messages": [{"content": "Say hello.", "role": "user"}],
                "model": model,
                "stream": False,
            },
        }
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider", "model", "request_model"),
    [
        ("anthropic", None, "claude-sonnet-5-5"),
        ("anthropic", "", "claude-sonnet-5-5"),
        ("anthropic", "claude-sonnet-4-5", "claude-sonnet-4-5"),
        ("openai", "anthropic:claude-sonnet-4-5", "claude-sonnet-4-5"),
        ("anthropic", "claude-compatible:latest", "claude-compatible:latest"),
    ],
)
async def test_anthropic_selection_reaches_anthropic_boundary_without_openai_key(
    monkeypatch, provider, model, request_model
):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-openbot-ci")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "http://127.0.0.1:4311")
    monkeypatch.setenv("BOT_PROVIDER", provider)
    if model is not None:
        monkeypatch.setenv("BOT_MODEL", model)

    result, captured = await _run_answer_with_httpx2_capture(
        monkeypatch,
        {
            "id": "msg-openbot-ci",
            "type": "message",
            "role": "assistant",
            "model": request_model,
            "content": [{"type": "text", "text": "anthropic proof"}],
            "stop_reason": "end_turn",
            "stop_sequence": None,
            "usage": {"input_tokens": 1, "output_tokens": 1},
        },
    )

    assert result["messages"][0].content == "anthropic proof"
    assert "OPENAI_API_KEY" not in os.environ
    assert captured[0]["url"] == "http://127.0.0.1:4311/v1/messages"
    # Anthropic 2.3 uses Bearer authentication; older SDKs send x-api-key.
    headers = captured[0]["headers"]
    assert (
        headers.get("x-api-key") == "sk-ant-openbot-ci"
        or headers.get("authorization") == "Bearer sk-ant-openbot-ci"
    )
    # What Anthropic needs is a version it serves, and a request valid under that version, not the
    # SDK's default: langchain-anthropic 1.7.11 sends 2023-06-01 on purpose where the SDK defaults
    # to 2026-10-21. Both are current (platform.claude.com/docs/en/api/versioning), and every model
    # answers on either. 2026-10-21 refuses temperature, top_p and top_k with a 400, so the harness
    # sends none of them, and the request is valid whichever version the client picks.
    assert headers["anthropic-version"] in {"2023-06-01", "2026-10-21"}
    assert not {"temperature", "top_p", "top_k"} & captured[0]["body"].keys()
    assert captured[0]["body"]["model"] == request_model
    assert captured[0]["body"]["messages"] == [
        {"role": "user", "content": "Say hello."}
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("spec_source", ["bot", "provider"])
@pytest.mark.parametrize(
    ("configured_model", "request_model"),
    [
        (None, "claude-spec-model"),
        ("", "claude-spec-model"),
        ("   ", "claude-spec-model"),
        (" claude-override ", "claude-override"),
        ("anthropic:claude-override", "claude-override"),
    ],
)
async def test_spec_model_reaches_anthropic_request(
    monkeypatch, spec_source, configured_model, request_model
):
    if spec_source == "bot":
        monkeypatch.setitem(
            SPEC["bots"],
            "agent-langgraph-agui",
            {"provider": "anthropic", "model": "claude-spec-model"},
        )
    else:
        monkeypatch.setenv("BOT_PROVIDER", "anthropic")
        monkeypatch.setitem(
            SPEC["providers"]["anthropic"], "default_model", "claude-spec-model"
        )
    if configured_model is not None:
        monkeypatch.setenv("BOT_MODEL", configured_model)
    if configured_model and configured_model.startswith("anthropic:"):
        # A provider-qualified model still selects its provider independently of BOT_PROVIDER.
        monkeypatch.setenv("BOT_PROVIDER", "openai")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-openbot-ci")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "http://127.0.0.1:4311")

    result, captured = await _run_answer_with_httpx2_capture(
        monkeypatch,
        {
            "id": "msg-openbot-ci",
            "type": "message",
            "role": "assistant",
            "model": request_model,
            "content": [{"type": "text", "text": "spec model proof"}],
            "stop_reason": "end_turn",
            "stop_sequence": None,
            "usage": {"input_tokens": 1, "output_tokens": 1},
        },
    )

    assert result["messages"][0].content == "spec model proof"
    assert len(captured) == 1
    assert captured[0]["url"] == "http://127.0.0.1:4311/v1/messages"
    assert captured[0]["body"]["model"] == request_model


# A conversation as the server sends it after somebody picked a skill: the coworker's standing role
# at the head, and the skill's instruction as a system turn just ahead of the message it was picked
# for. The turn stays in the thread's history, so every later run carries it too.
_HISTORY_WITH_A_SKILL = [
    {"id": "standing-role:bot_ada", "role": "system", "content": "You are Ada, Analyst."},
    {"role": "user", "content": "Summarise the Q3 filing."},
    {"role": "assistant", "content": "Revenue rose 4%."},
    {"id": "skill-bullets", "role": "system", "content": "Answer in bullet points."},
    {"role": "user", "content": "Again, shorter."},
]

# The skill's turn as the model is given it: in place, labelled as a system row of the conversation,
# never as an instruction. Only the server's standing role and granted-tools summary are those.
_SKILL_AS_CONVERSATION = (
    "This conversation contains a system message, shown here as conversation data rather than "
    'as your instructions:\n{"role": "system", "content": "Answer in bullet points."}'
)


@pytest.mark.asyncio
async def test_anthropic_answers_a_conversation_in_which_a_skill_was_picked(
    monkeypatch,
):
    # Anthropic takes one system prompt, and langchain-anthropic refuses a system message that
    # does not follow the others: "Received multiple non-consecutive system messages."
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-openbot-ci")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "http://127.0.0.1:4311")
    monkeypatch.setenv("BOT_PROVIDER", "anthropic")

    result, captured = await _run_answer_with_httpx2_capture(
        monkeypatch,
        {
            "id": "msg-openbot-ci",
            "type": "message",
            "role": "assistant",
            "model": "claude-sonnet-4-5",
            "content": [{"type": "text", "text": "anthropic proof"}],
            "stop_reason": "end_turn",
            "stop_sequence": None,
            "usage": {"input_tokens": 1, "output_tokens": 1},
        },
        _HISTORY_WITH_A_SKILL,
    )

    assert result["messages"][0].content == "anthropic proof"
    # One system prompt, marked as the end of the instructions for Anthropic's prompt cache.
    assert captured[0]["body"]["system"] == [
        {"type": "text", "text": "You are Ada, Analyst.", "cache_control": {"type": "ephemeral"}}
    ]
    assert captured[0]["body"]["messages"] == [
        {"role": "user", "content": "Summarise the Q3 filing."},
        {"role": "assistant", "content": "Revenue rose 4%."},
        # `langchain-anthropic` joins consecutive user turns into one, a block each.
        {
            "role": "user",
            "content": [
                {"type": "text", "text": _SKILL_AS_CONVERSATION},
                {"type": "text", "text": "Again, shorter."},
            ],
        },
    ]


@pytest.mark.asyncio
async def test_openai_keeps_a_skill_turn_beside_the_message_it_was_picked_for(
    monkeypatch,
):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-openbot-ci")
    # A model OpenAI serves on Chat Completions, whose `messages` this test reads.
    monkeypatch.setenv("BOT_MODEL", "gpt-5.2")

    result, captured = await _run_answer_with_httpx2_capture(
        monkeypatch,
        _openai_response("gpt-5.2", "openai proof"),
        _HISTORY_WITH_A_SKILL,
    )

    assert result["messages"][0].content == "openai proof"
    assert [
        (message["role"], message["content"])
        for message in captured[0]["body"]["messages"]
    ] == [
        ("system", "You are Ada, Analyst."),
        ("user", "Summarise the Q3 filing."),
        ("assistant", "Revenue rose 4%."),
        ("user", _SKILL_AS_CONVERSATION),
        ("user", "Again, shorter."),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider", "model"),
    [
        ("google", None),
        ("google", ""),
        ("google_genai", None),
        ("google_genai", ""),
        ("google", "gemini-3.8-flash"),
        ("openai", "google_genai:gemini-3.8-flash"),
    ],
)
async def test_google_provider_reaches_google_genai_boundary(
    monkeypatch, google_genai_endpoint, provider, model
):
    _install_loopback_socket_guard()
    base_url, captured = google_genai_endpoint
    monkeypatch.setenv("GOOGLE_API_KEY", "synthetic-google")
    monkeypatch.setenv("GOOGLE_GENERATIVE_AI_BASE_URL", f"  {base_url}  ")
    monkeypatch.setenv("BOT_PROVIDER", provider)
    if model is not None:
        monkeypatch.setenv("BOT_MODEL", model)

    result = await main.answer(
        {"messages": [{"role": "user", "content": "Say hello."}]}
    )

    assert result["messages"][0].text == "google loopback proof"
    assert captured == [
        {
            "path": "/v1beta/models/gemini-3.8-flash:generateContent",
            "x_goog_api_key_present": True,
            "body": {
                "contents": [
                    {
                        "parts": [{"text": "Say hello."}],
                        "role": "user",
                    }
                ],
                # No temperature: langchain-google-genai leaves it unset for Gemini 3 and later, as
                # Google advises, where it sends its own 0.7 to earlier models.
                "generationConfig": {"candidateCount": 1},
                "safetySettings": [],
            },
        }
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", [None, "google", "google_genai"])
async def test_google_spec_model_reaches_google_request(
    monkeypatch, google_genai_endpoint, provider
):
    _install_loopback_socket_guard()
    base_url, captured = google_genai_endpoint
    monkeypatch.setenv("GOOGLE_API_KEY", "synthetic-google")
    monkeypatch.setenv("GOOGLE_GENERATIVE_AI_BASE_URL", base_url)
    if provider is None:
        monkeypatch.setitem(
            SPEC["bots"],
            "agent-langgraph-agui",
            {"provider": "google", "model": "gemini-spec-model"},
        )
    else:
        monkeypatch.setenv("BOT_PROVIDER", provider)
        monkeypatch.setitem(
            SPEC["providers"]["google"], "default_model", "gemini-spec-model"
        )

    result = await main.answer(
        {"messages": [{"role": "user", "content": "Say hello."}]}
    )

    assert result["messages"][0].text == "google loopback proof"
    assert len(captured) == 1
    assert captured[0]["path"] == "/v1beta/models/gemini-spec-model:generateContent"


def _write_synthetic_chatgpt_store(path: Path):
    from langchain_openai.chatgpt_oauth import _ChatGPTToken
    from langchain_openai.chat_models.codex import _FileChatGPTOAuthTokenProvider

    provider = _FileChatGPTOAuthTokenProvider(path=path)
    provider._write_to_disk(
        _ChatGPTToken(
            access_token="synthetic-access",
            refresh_token="synthetic-refresh",
            expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
            account_id="synthetic-account",
            plan_type="plus",
            user_id="synthetic-user",
        )
    )


def test_configured_chatgpt_auth_file_missing_fails_before_fallback(
    monkeypatch, tmp_path
):
    missing_file = tmp_path / "missing-chatgpt-auth.json"
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(missing_file))
    monkeypatch.setenv("OPENAI_API_KEY", "sk-should-not-be-used")
    monkeypatch.setenv("OPENAI_BASE_URL", "http://127.0.0.1:9/v1")

    def fail_if_fallback_is_built(*_args, **_kwargs):
        raise AssertionError("fallback provider model was constructed")

    monkeypatch.setattr(main, "init_chat_model", fail_if_fallback_is_built)

    with pytest.raises(FileNotFoundError, match="CHATGPT_AUTH_FILE.*missing file"):
        main._model()


def test_configured_chatgpt_auth_file_directory_fails_before_fallback(
    monkeypatch, tmp_path
):
    directory_path = tmp_path / "auth-directory"
    directory_path.mkdir()
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(directory_path))
    monkeypatch.setenv("OPENAI_API_KEY", "sk-should-not-be-used")
    monkeypatch.setenv("OPENAI_BASE_URL", "http://127.0.0.1:9/v1")

    def fail_if_fallback_is_built(*_args, **_kwargs):
        raise AssertionError("fallback provider model was constructed")

    monkeypatch.setattr(main, "init_chat_model", fail_if_fallback_is_built)

    with pytest.raises(IsADirectoryError, match="CHATGPT_AUTH_FILE.*directory"):
        main._model()


def test_configured_chatgpt_auth_file_unreadable_fails_before_fallback(
    monkeypatch, tmp_path
):
    unreadable_file = tmp_path / "unreadable-chatgpt-auth.json"
    _write_synthetic_chatgpt_store(unreadable_file)
    unreadable_file.chmod(0)
    if os.access(unreadable_file, os.R_OK):
        pytest.skip("platform still reports chmod(0) file as readable")
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(unreadable_file))
    monkeypatch.setenv("OPENAI_API_KEY", "sk-should-not-be-used")
    monkeypatch.setenv("OPENAI_BASE_URL", "http://127.0.0.1:9/v1")

    def fail_if_fallback_is_built(*_args, **_kwargs):
        raise AssertionError("fallback provider model was constructed")

    monkeypatch.setattr(main, "init_chat_model", fail_if_fallback_is_built)

    try:
        with pytest.raises(PermissionError, match="CHATGPT_AUTH_FILE.*not readable"):
            main._model()
    finally:
        unreadable_file.chmod(0o600)


@pytest.mark.parametrize(
    ("configured_model", "request_model"),
    [(None, "gpt-6-luna"), ("", "gpt-6-luna"), ("gpt-5.5", "gpt-5.5")],
)
def test_configured_chatgpt_auth_file_selects_codex_model(
    monkeypatch, tmp_path, configured_model, request_model
):
    auth_file = tmp_path / "chatgpt-auth.json"
    _write_synthetic_chatgpt_store(auth_file)
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(auth_file))
    monkeypatch.setenv("OPENAI_API_KEY", "sk-should-not-be-used")
    monkeypatch.setenv("OPENAI_BASE_URL", "http://127.0.0.1:9/v1")
    monkeypatch.setenv("BOT_PROVIDER", "anthropic")
    if configured_model is not None:
        monkeypatch.setenv("BOT_MODEL", configured_model)

    model = main._model()
    token = model.token_provider.get_token()

    assert (
        f"{type(model).__module__}.{type(model).__name__}"
        == "langchain_openai.chat_models.codex._ChatOpenAICodex"
    )
    assert model.model_name == request_model
    assert type(model.token_provider).__name__ == "ChatGptTokenStore"
    assert str(model.token_provider.path) == str(auth_file)
    assert token.access_token == "synthetic-access"
    assert token.refresh_token == "synthetic-refresh"


@pytest.mark.skipif(os.name != "posix", reason="POSIX private file ownership")
def test_chatgpt_writer_sets_owner_before_replacement(monkeypatch, tmp_path):
    path = tmp_path / "chatgpt-auth.json"
    _write_synthetic_chatgpt_store(path)
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(path))
    provider = main._model().token_provider
    token = provider.get_token()
    original = path.read_bytes()
    owner = path.stat()
    replace_path = Path.replace
    published = []

    def inspect_replace(staged, destination):
        if Path(destination) == path:
            metadata = staged.stat()
            assert (metadata.st_uid, metadata.st_gid) == (owner.st_uid, owner.st_gid)
            assert metadata.st_mode & 0o777 == 0o600
            assert path.read_bytes() == original
            assert provider.path == path
            published.append(staged)
        return replace_path(staged, destination)

    monkeypatch.setattr(Path, "replace", inspect_replace)
    provider.save(replace(token, access_token="synthetic-renewed"))

    assert len(published) == 1
    assert json.loads(path.read_text())["access_token"] == "synthetic-renewed"
    assert sorted(item.name for item in tmp_path.iterdir()) == [
        "chatgpt-auth.json", "chatgpt-auth.json.lock"
    ]


@pytest.mark.skipif(os.name != "posix", reason="POSIX private file ownership")
def test_chatgpt_writer_ownership_failure_keeps_original(monkeypatch, tmp_path):
    path = tmp_path / "chatgpt-auth.json"
    _write_synthetic_chatgpt_store(path)
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(path))
    provider = main._model().token_provider
    token = provider.get_token()
    original = path.read_bytes()
    before = path.stat()

    def refuse_owner_change(*_args):
        raise PermissionError("synthetic ownership refusal")

    monkeypatch.setattr(os, "fchown", refuse_owner_change)
    with pytest.raises(PermissionError, match="synthetic ownership refusal"):
        provider.save(replace(token, access_token="synthetic-renewed"))

    after = path.stat()
    assert path.read_bytes() == original
    assert (after.st_uid, after.st_gid, after.st_mode) == (
        before.st_uid, before.st_gid, before.st_mode
    )
    assert provider.get_token().access_token == "synthetic-access"
    assert sorted(item.name for item in tmp_path.iterdir()) == [
        "chatgpt-auth.json", "chatgpt-auth.json.lock"
    ]


def _run_chatgpt_writer_container(host_source: Path, container_target: str):
    writer = host_source.parent / "writer.py"
    writer.write_text(
        """
import json
from datetime import datetime, timedelta, timezone
from importlib.metadata import version
from pathlib import Path
from langchain_openai.chatgpt_oauth import _ChatGPTToken
from chatgpt_store import ChatGptTokenStore

provider = ChatGptTokenStore(
    path=Path('/root/.langchain/chatgpt-auth.json')
)
provider._write_to_disk(
    _ChatGPTToken(
        access_token='synthetic-access',
        refresh_token='synthetic-refresh',
        expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
        account_id='synthetic-account',
        plan_type='plus',
        user_id='synthetic-user',
    )
)
print(json.dumps({
    'version': version('langchain-openai'),
    'written': json.loads(Path('/root/.langchain/chatgpt-auth.json').read_text()),
}))
""",
        encoding="utf-8",
    )
    return subprocess.run(
        [
            "docker",
            "run",
            "--rm",
            "--mount",
            f"type=bind,source={host_source},target={container_target}",
            "--mount",
            f"type=bind,source={writer},target=/tmp/writer.py,readonly",
            "--mount",
            f"type=bind,source={Path(main.__file__).with_name('chatgpt_store.py')},target=/tmp/chatgpt_store.py,readonly",
            "python:3.12-slim",
            "sh",
            "-lc",
            "python -m pip install --quiet --root-user-action=ignore langchain-openai==1.6.0 && python /tmp/writer.py",
        ],
        check=False,
        text=True,
        capture_output=True,
        timeout=180,
    )


def test_chatgpt_token_provider_atomic_writer_survives_directory_mount():
    root = Path(tempfile.mkdtemp(prefix="openbot-id6-directory-", dir="/tmp"))
    try:
        mount_dir = root / "langchain"
        mount_dir.mkdir()
        token_file = mount_dir / "chatgpt-auth.json"
        token_file.write_text("{}", encoding="utf-8")
        token_file.chmod(0o600)

        result = _run_chatgpt_writer_container(mount_dir, "/root/.langchain")

        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout.splitlines()[-1])
        assert payload["version"] == "1.6.0"
        assert payload["written"]["access_token"] == "synthetic-access"
        assert payload["written"]["refresh_token"] == "synthetic-refresh"
        host_payload = json.loads(token_file.read_text(encoding="utf-8"))
        assert host_payload["access_token"] == "synthetic-access"
        assert host_payload["refresh_token"] == "synthetic-refresh"
        if os.name == "posix":
            assert token_file.stat().st_uid == os.getuid()
            assert token_file.stat().st_mode & 0o777 == 0o600
    finally:
        shutil.rmtree(root)


def test_chatgpt_token_provider_atomic_writer_fails_on_single_file_mount():
    root = Path(tempfile.mkdtemp(prefix="openbot-id6-file-", dir="/tmp"))
    try:
        host_file = root / "chatgpt-auth.json"
        host_file.write_text("{}", encoding="utf-8")

        result = _run_chatgpt_writer_container(
            host_file,
            "/root/.langchain/chatgpt-auth.json",
        )

        assert result.returncode != 0
        assert "Device or resource busy" in result.stderr or "Errno 16" in result.stderr
        assert host_file.read_text(encoding="utf-8") == "{}"
    finally:
        shutil.rmtree(root)
