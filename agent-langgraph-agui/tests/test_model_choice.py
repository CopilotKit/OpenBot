"""The model a run answers on: the server's choice, or one the deployment's credential offers.

Every check goes through the production AG-UI endpoint and is made on what reaches the provider:
the request at its HTTP boundary. Every model answer comes from aimock (`model_answers.py`).
Providers that take a base URL are pointed at it; providers whose address the client pins
(OpenAI's own API, the ChatGPT plan's Codex backend) reach it from the send of the HTTP client
their SDK uses (`httpx2`), path kept, and the URL the client addressed is what a test asserts on.

The Codex backend's listing, which is not a model's answer, is answered at `httpx`'s send (the
harness's own read of it) and follows openai/codex: `ModelsResponse` with `ModelInfo` rows
(`codex-rs/protocol/src/openai_models.rs`, with the fields of the `parses_models_response` fixture
in `codex-rs/codex-api/src/endpoint/models.rs`).
"""

import json
import sys
from contextlib import ExitStack, contextmanager
from pathlib import Path
from uuid import uuid4

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))

from model_answers import (
    any_request,
    answering,
    at_base_url,
    reach_pinned_hosts,
    verbatim,
)
from src import main
from test_provider_boundaries import _write_synthetic_chatgpt_store

TOKEN = "synthetic-server-token"


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    for name in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_BASE_URL",
        "BOT_MODEL",
        "BOT_PROVIDER",
        "CHATGPT_AUTH_FILE",
        "CHATGPT_CODEX_CLIENT_VERSION",
        "GOOGLE_API_KEY",
        "GOOGLE_GENERATIVE_AI_BASE_URL",
        "LANGCHAIN_CODEX_ORIGINATOR",
        "OPENAI_API_BASE",
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
    ]:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    from langchain_openai.chat_models import _client_utils

    # One pooled sync HTTP client per base URL, per process: never one from another test. (Each
    # model builds its own async client since langchain-openai 1.8.2.)
    _client_utils._cached_sync_httpx_client.cache_clear()
    yield
    _client_utils._cached_sync_httpx_client.cache_clear()


def codex_model(slug, priority, *, visibility="list", efforts=("low", "medium", "high"), default="medium", name=None):
    """One `ModelInfo` row as the Codex backend lists it."""
    return {
        "slug": slug,
        "display_name": name or slug,
        "description": f"{slug} description",
        "default_reasoning_level": default,
        "supported_reasoning_levels": [
            {"effort": effort, "description": f"{effort} reasoning"} for effort in efforts
        ],
        "shell_type": "shell_command",
        "visibility": visibility,
        "minimal_client_version": [0, 99, 0],
        "supported_in_api": True,
        "priority": priority,
        "upgrade": None,
        "availability_nux": None,
        "base_instructions": "You are Codex.",
        "support_verbosity": False,
        "default_verbosity": None,
        "apply_patch_tool_type": None,
        "truncation_policy": {"mode": "bytes", "limit": 10_000},
        "supports_image_detail_original": False,
        "context_window": 272_000,
        "experimental_supported_tools": [],
    }


# What a ChatGPT plan lists today, in the backend's own order, which is not priority order.
PLAN_LISTING = [
    codex_model("gpt-5.4-mini", 8, efforts=("low", "medium", "high"), name="GPT-5.4 Mini"),
    codex_model(
        "gpt-5.6-sol",
        2,
        efforts=("low", "medium", "high", "xhigh", "ultra"),
        default="medium",
        name="GPT-5.6 Sol",
    ),
    codex_model("codex-auto-review", 0, visibility="hide", name="Auto review"),
    codex_model("gpt-5.6-terra", 4, efforts=("none", "low", "medium", "high"), default="low", name="GPT-5.6 Terra"),
    codex_model("gpt-legacy", 1, visibility="none"),
]


class CodexBackend:
    """`chatgpt.com/backend-api/codex`: the plan's listing, and its answers from aimock.

    The listing (`/models`) is answered here, as the backend lists it: it is not a model's answer.
    Every answer comes from aimock, which the plan's requests reach from the HTTP client's send
    with their path kept (`reach_pinned_hosts`). aimock starts at the first answer, with what the
    test has set by then.
    """

    def __init__(self, models):
        self.models = models
        self.listing_status = 200
        self.listings = []
        # The real backend refuses a model the plan does not offer; a test turns that on.
        self.refuse_unlisted = False
        # A refusal sent inside the streamed answer instead of as an HTTP status: a function of
        # the model, giving the Responses events the backend streams. A test sets it.
        self.stream_refusal = None
        self._stack = ExitStack()
        self._backend = None

    def _answering(self):
        if self._backend is None:
            self._backend = self._stack.enter_context(answering(self._fixtures()))
        return self._backend

    def _fixtures(self):
        listed = {row["slug"] for row in self.models if row["visibility"] == "list"}
        fixtures = []
        for model in sorted({row["slug"] for row in self.models} | {"gpt-5.5"}):
            if self.refuse_unlisted and model not in listed:
                detail = (
                    f"The '{model}' model is not supported when using Codex with a ChatGPT account."
                )
                answers = verbatim(400, {"detail": detail})
            elif self.stream_refusal:
                answers = [
                    {
                        "response": {
                            "raw": {"wire": "openai-responses", "events": self.stream_refusal(model)}
                        }
                    }
                ]
            else:
                answers = [{"response": {"content": f"answered on {model}"}}]
            fixtures += [{**answer, "match": {"model": model}} for answer in answers]
        return fixtures

    @property
    def answers(self):
        """Each request the plan's answers were asked with: its body and headers as sent."""
        if self._backend is None:
            return []
        assert set(self._backend.targeted) == {"https://chatgpt.com/backend-api/codex/responses"}
        return [
            {"body": request["body"], "headers": request["headers"]}
            for request in self._backend.requests
        ]

    def close(self):
        self._stack.close()

    def install(self, monkeypatch):
        listing_send = httpx.AsyncClient.send

        async def listing(client, request, **kwargs):
            if request.url.host != "chatgpt.com":
                return await listing_send(client, request, **kwargs)
            assert request.method == "GET"
            assert request.url.path == "/backend-api/codex/models"
            self.listings.append(
                {"query": dict(request.url.params), "headers": dict(request.headers)}
            )
            if self.listing_status != 200:
                return httpx.Response(self.listing_status, json={"detail": "unavailable"}, request=request)
            return httpx.Response(200, json={"models": self.models}, request=request)

        monkeypatch.setattr(httpx.AsyncClient, "send", listing)
        reach_pinned_hosts(monkeypatch, self._answering)
        return self


@pytest.fixture
def plan(monkeypatch, tmp_path):
    """A desktop signed in to a ChatGPT plan, with Compose's default `BOT_MODEL`."""
    auth_file = tmp_path / "chatgpt-auth.json"
    _write_synthetic_chatgpt_store(auth_file)
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(auth_file))
    monkeypatch.setenv("BOT_MODEL", "gpt-5.5")
    backend = CodexBackend(PLAN_LISTING).install(monkeypatch)
    yield backend
    backend.close()


def run_body(*, model=None, tools=(), content="Say hello.", send_once=None):
    props = {"openbotRun": "synthetic-run-assertion"}
    if model is not None:
        props["openbotModel"] = model
    if send_once is not None:
        props["openbotSendOnce"] = send_once
    return {
        "threadId": str(uuid4()),
        "runId": str(uuid4()),
        "messages": [{"id": "user-1", "role": "user", "content": content}],
        "tools": [
            {
                "name": name,
                "description": "Public protocol proof",
                "parameters": {"type": "object", "properties": {}},
            }
            for name in tools
        ],
        "context": [],
        "state": {},
        "forwardedProps": props,
    }


async def run(body):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=main.app), base_url="http://harness"
    ) as client:
        response = await client.post("/", json=body, headers={"x-openbot-agent-token": TOKEN})
    assert response.status_code == 200
    return [
        json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")
    ]


def finished(events):
    assert [e["type"] for e in events if e["type"].startswith("RUN_")] == [
        "RUN_STARTED",
        "RUN_FINISHED",
    ], events
    return events


def said(events):
    """The words the run streamed to the person."""
    return "".join(e["delta"] for e in events if e["type"] == "TEXT_MESSAGE_CONTENT")


async def get(path, token=TOKEN):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=main.app), base_url="http://harness"
    ) as client:
        headers = {"x-openbot-agent-token": token} if token else {}
        return await client.get(path, headers=headers)


# The regression: on a ChatGPT plan with Compose's default `BOT_MODEL=gpt-5.5`, every message
# failed with "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account."


@pytest.mark.asyncio
async def test_a_plan_answers_on_a_model_it_lists_when_the_configured_one_is_not_offered(plan):
    events = finished(await run(run_body()))

    assert [answer["body"]["model"] for answer in plan.answers] == ["gpt-5.6-sol"], (
        "the first listed model in Codex's priority order, never one the plan does not list"
    )
    assert said(events) == "answered on gpt-5.6-sol"


@pytest.mark.asyncio
async def test_a_plan_keeps_the_configured_model_when_it_lists_it(plan, monkeypatch):
    monkeypatch.setenv("BOT_MODEL", "gpt-5.4-mini")

    finished(await run(run_body()))

    assert [answer["body"]["model"] for answer in plan.answers] == ["gpt-5.4-mini"]


@pytest.mark.asyncio
async def test_a_plan_whose_listing_cannot_be_read_keeps_the_configured_model(plan):
    plan.listing_status = 503

    finished(await run(run_body()))

    assert [answer["body"]["model"] for answer in plan.answers] == ["gpt-5.5"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("choice", "reasoning"),
    [
        ({"model": "gpt-5.6-terra", "reasoningEffort": "high"}, {"effort": "high"}),
        ({"model": "gpt-5.6-terra", "reasoningEffort": "none"}, {"effort": "none"}),
        ({"model": "gpt-5.6-terra"}, None),
    ],
)
async def test_the_servers_model_and_effort_reach_the_codex_backend(plan, choice, reasoning):
    events = finished(await run(run_body(model=choice)))

    body = plan.answers[0]["body"]
    assert body["model"] == "gpt-5.6-terra"
    assert body.get("reasoning") == reasoning
    assert "openbotModel" not in json.dumps(events), "server props never reach the snapshot"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "choice",
    [{"model": 5}, {"model": "  "}, "gpt-5.6-terra", {"reasoningEffort": "high"}],
)
async def test_a_malformed_server_choice_is_ignored(plan, monkeypatch, choice):
    monkeypatch.setenv("BOT_MODEL", "gpt-5.4-mini")

    finished(await run(run_body(model=choice)))

    assert plan.answers[0]["body"]["model"] == "gpt-5.4-mini"
    assert "reasoning" not in plan.answers[0]["body"]


@pytest.mark.asyncio
async def test_an_effort_outside_the_servers_spelling_is_not_sent(plan):
    finished(await run(run_body(model={"model": "gpt-5.6-sol", "reasoningEffort": "ultra"})))

    assert plan.answers[0]["body"]["model"] == "gpt-5.6-sol"
    assert "reasoning" not in plan.answers[0]["body"]


@pytest.mark.asyncio
async def test_a_plan_refusing_a_model_ends_the_run_with_its_reason_and_refreshes_the_listing(plan):
    plan.refuse_unlisted = True
    assert (await get("/models")).status_code == 200
    assert len(plan.listings) == 1

    events = await run(run_body(model={"model": "gpt-5.5"}))

    errors = [event for event in events if event["type"] == "RUN_ERROR"]
    assert [event["type"] for event in events][-1] == "RUN_ERROR", events
    assert "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account." in (
        errors[-1]["message"]
    )
    # A refused model is not a sign-in problem: it is a refusal, which the server says in words.
    assert errors[-1].get("code") == "OPENBOT_MODEL_REFUSED"
    # The listing is read again on the next use, not after six hours.
    assert (await get("/models")).status_code == 200
    assert len(plan.listings) == 2


# The Codex backend's refusal of a tool schema, as the harness log showed it on OpenBot Desktop:
# `openai.APIError: Invalid JSON schema: regex lookaround is not supported. Found at
# $.properties.email_address.pattern.` raised from `bind_tools(model).ainvoke`. The message is the
# backend's, verbatim. The envelope is the one shape that raises that class from a stream: the
# OpenAI SDK raises `APIError` (no status, `body` = the `error` object) for a server-sent event
# whose data carries an `error` object (`openai/_streaming.py`), and reads only its `message`.
SCHEMA_REFUSAL = (
    "Invalid JSON schema: regex lookaround is not supported. Found at "
    "$.properties.email_address.pattern."
)


def schema_refused_in_stream(model):
    """The backend's stream for that refusal: the response begins, then an `error` event. aimock
    sends these events as written, each framed as the Responses API frames its events."""
    created = {
        "id": "resp-proof",
        "object": "response",
        "created_at": 0,
        "model": model,
        "status": "in_progress",
        "output": [],
        "parallel_tool_calls": False,
        "tool_choice": "auto",
        "tools": [],
    }
    return [
        {"type": "response.created", "response": created, "sequence_number": 0},
        {"type": "error", "error": {"message": SCHEMA_REFUSAL}, "sequence_number": 1},
    ]


@pytest.mark.asyncio
async def test_a_refusal_inside_the_streamed_answer_ends_the_run_with_a_terminal_error(plan):
    """Raised, it ended the stream with no terminal event, and the person read "Remote agent ended
    without a terminal event." in red, with nothing about why."""
    plan.stream_refusal = schema_refused_in_stream

    events = await run(run_body(model={"model": "gpt-5.6-terra"}, tools=["connect_app"]))

    types = [event["type"] for event in events]
    assert types[0] == "RUN_STARTED", events
    assert types[-1] == "RUN_ERROR", "every run ends with a terminal event"
    assert "RUN_FINISHED" not in types
    # The provider's words, marked as a refusal, so the server says it in words of its own
    # (the server) and keeps these for its log.
    assert events[-1]["code"] == "OPENBOT_MODEL_REFUSED"
    assert SCHEMA_REFUSAL in events[-1]["message"]
    # The tools went to the backend: this is the request the backend refused.
    assert [tool["name"] for tool in plan.answers[0]["body"]["tools"]] == ["connect_app"]


@pytest.mark.asyncio
async def test_a_run_that_fails_for_its_own_reason_still_ends_with_a_terminal_error(
    plan, monkeypatch
):
    """Not every failure is the provider's. Whatever it is, the run says so and ends."""

    async def broken():
        raise RuntimeError("synthetic harness fault")

    monkeypatch.setattr(main, "_plan_model", broken)

    events = await run(run_body())

    assert [event["type"] for event in events][-1] == "RUN_ERROR", events
    assert events[-1]["message"] == "The Bot stopped before it finished answering. Try again."
    # The harness's own words stay in its log, never in front of the person.
    assert "synthetic harness fault" not in json.dumps(events)


@pytest.mark.asyncio
async def test_models_answers_the_plans_listing_in_the_servers_shape(plan, monkeypatch):
    monkeypatch.setenv("LANGCHAIN_CODEX_ORIGINATOR", "openbot-proof")

    response = await get("/models")

    assert response.status_code == 200
    assert response.json() == {
        "object": "list",
        "data": [
            {
                "id": "gpt-5.6-sol",
                "label": "GPT-5.6 Sol",
                "efforts": ["low", "medium", "high", "xhigh"],
                "default_effort": "medium",
                "priority": 2,
            },
            {
                "id": "gpt-5.6-terra",
                "label": "GPT-5.6 Terra",
                "efforts": ["none", "low", "medium", "high"],
                "default_effort": "low",
                "priority": 4,
            },
            {
                "id": "gpt-5.4-mini",
                "label": "GPT-5.4 Mini",
                "efforts": ["low", "medium", "high"],
                "default_effort": "medium",
                "priority": 8,
            },
        ],
    }
    [request] = plan.listings
    assert request["query"] == {"client_version": "0.167.0"}
    # The same credentials the plan's answers carry (`_ChatOpenAICodex._build_headers`).
    assert request["headers"]["authorization"] == "Bearer synthetic-access"
    assert request["headers"]["chatgpt-account-id"] == "synthetic-account"
    assert request["headers"]["originator"] == "openbot-proof"


@pytest.mark.asyncio
async def test_models_leaves_out_what_a_listing_does_not_say(plan):
    bare = {
        key: value
        for key, value in codex_model("gpt-bare", 3).items()
        if key not in {"default_reasoning_level", "display_name"}
    }
    plan.models = [{**bare, "supported_reasoning_levels": []}, {**codex_model("gpt-x", 1), "priority": None}]

    response = await get("/models")

    assert response.json()["data"] == [
        {"id": "gpt-bare", "label": "gpt-bare", "priority": 3},
        {"id": "gpt-x", "label": "gpt-x", "efforts": ["low", "medium", "high"], "default_effort": "medium"},
    ]


@pytest.mark.asyncio
async def test_models_is_read_once_for_six_hours_and_keeps_the_last_good_listing(plan, monkeypatch):
    monkeypatch.setenv("CHATGPT_CODEX_CLIENT_VERSION", "0.170.1")
    first = (await get("/models")).json()
    assert (await get("/models")).json() == first
    assert len(plan.listings) == 1
    assert plan.listings[0]["query"] == {"client_version": "0.170.1"}

    from src import chatgpt_models

    chatgpt_models.PLAN_MODELS.invalidate()
    plan.listing_status = 503
    assert (await get("/models")).json() == first, "a failed refresh keeps the last good listing"
    assert len(plan.listings) == 2


@pytest.mark.asyncio
async def test_models_needs_the_server_token(plan):
    assert (await get("/models", token=None)).status_code == 401
    assert (await get("/models", token="wrong")).status_code == 401
    assert plan.listings == []


@pytest.mark.asyncio
async def test_models_is_not_found_without_a_plan(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-synthetic")

    response = await get("/models")

    assert response.status_code == 404


@pytest.mark.asyncio
async def test_models_says_so_when_the_listing_cannot_be_read(plan):
    plan.listing_status = 401

    response = await get("/models")

    assert response.status_code == 502


# Every other credential: the server's model and effort, under each provider's own field.


@contextmanager
def openai_api(monkeypatch):
    """OpenAI's own API, which the client addresses at api.openai.com, answered by aimock (Chat
    Completions and Responses). Yields a list, filled once the block ends, of each request's
    `{"url", "body"}`: the URL the client addressed and the body as sent."""
    captured = []
    with answering(any_request("openai proof")) as openai:
        reach_pinned_hosts(monkeypatch, openai)
        yield captured
    captured += [
        {"url": url, "body": request["body"]}
        for url, request in zip(openai.targeted, openai.requests, strict=True)
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("effort", ["low", None])
async def test_openai_takes_a_responses_model_on_the_responses_api_with_its_effort(monkeypatch, effort):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-synthetic")
    monkeypatch.setenv("BOT_PROVIDER", "openai")
    choice = {"model": "gpt-6.1-terra", **({"reasoningEffort": effort} if effort else {})}
    with openai_api(monkeypatch) as captured:
        events = finished(await run(run_body(model=choice, tools=["lookup"])))

    [request] = captured
    assert request["url"] == "https://api.openai.com/v1/responses"
    assert said(events) == "openai proof"
    assert request["body"]["model"] == "gpt-6.1-terra"
    assert [tool["name"] for tool in request["body"]["tools"]] == ["lookup"]
    assert request["body"].get("reasoning") == ({"effort": effort} if effort else None)
    assert "reasoning_effort" not in request["body"]


@pytest.mark.asyncio
@pytest.mark.parametrize("effort", ["minimal", None])
async def test_openai_takes_a_chat_completions_model_with_reasoning_effort(monkeypatch, effort):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-synthetic")
    monkeypatch.setenv("BOT_PROVIDER", "openai")
    # gpt-5.2 takes function tools and an effort on Chat Completions (OpenAI, 2026-11-17).
    choice = {"model": "gpt-5.2", **({"reasoningEffort": effort} if effort else {})}
    with openai_api(monkeypatch) as captured:
        events = finished(await run(run_body(model=choice)))

    [request] = captured
    assert request["url"] == "https://api.openai.com/v1/chat/completions"
    assert said(events) == "openai proof"
    assert request["body"]["model"] == "gpt-5.2"
    assert request["body"].get("reasoning_effort") == effort
    assert "reasoning" not in request["body"]


@pytest.mark.asyncio
@pytest.mark.parametrize("effort", ["high", None])
async def test_a_compatible_endpoint_gets_reasoning_effort_on_chat_completions(monkeypatch, effort):
    choice = {"model": "gemini-3.1-pro-preview", **({"reasoningEffort": effort} if effort else {})}
    with at_base_url() as (base, bodies):
        monkeypatch.setenv("OPENAI_API_KEY", "synthetic-compatible-key")
        monkeypatch.setenv("OPENAI_BASE_URL", f"{base}/v1")
        monkeypatch.setenv("BOT_MODEL", "configured-model")
        finished(await run(run_body(model=choice)))

    [body] = bodies
    assert "messages" in body, "Chat Completions, which every compatible endpoint serves"
    assert body["model"] == "gemini-3.1-pro-preview"
    assert body.get("reasoning_effort") == effort


@pytest.mark.asyncio
@pytest.mark.parametrize("effort", ["low", None])
@pytest.mark.parametrize("model", ["gpt-5.6-terra", "gpt-5.5"])
async def test_a_responses_model_behind_a_base_url_is_called_on_the_responses_api(
    monkeypatch, effort, model
):
    # FOUND IN THE LIVE CHECK, whose model requests go through a recorder at OPENAI_BASE_URL. Told
    # to run on gpt-5.6-terra, the harness sent it to Chat Completions because an address was set,
    # and OpenAI refused every run that offered a tool: "Function tools with reasoning_effort are
    # not supported for gpt-5.6-terra in /v1/chat/completions." The person read "Your model
    # provider is having problems right now." gpt-5.5 with an effort is refused the same way.
    choice = {"model": model, **({"reasoningEffort": effort} if effort else {})}
    with at_base_url() as (base, bodies):
        monkeypatch.setenv("OPENAI_API_KEY", "synthetic-proxied-key")
        monkeypatch.setenv("OPENAI_BASE_URL", f"{base}/v1")
        monkeypatch.setenv("BOT_PROVIDER", "openai")
        finished(await run(run_body(model=choice, tools=["lookup"])))

    [body] = bodies
    assert "input" in body and "messages" not in body, "the Responses API, not Chat Completions"
    assert body["model"] == model
    assert [tool["name"] for tool in body["tools"]] == ["lookup"]
    assert body.get("reasoning") == ({"effort": effort} if effort else None)
    assert "reasoning_effort" not in body


@pytest.mark.asyncio
async def test_an_operator_who_chose_chat_completions_keeps_it_behind_a_base_url(monkeypatch):
    with at_base_url() as (base, bodies):
        monkeypatch.setenv("OPENAI_API_KEY", "synthetic-proxied-key")
        monkeypatch.setenv("OPENAI_BASE_URL", f"{base}/v1")
        monkeypatch.setenv("BOT_PROVIDER", "openai")
        monkeypatch.setenv("COPILOTKIT_OPENAI_API", "chat")
        finished(await run(run_body(model={"model": "gpt-5.6-terra"})))

    [body] = bodies
    assert "messages" in body


@pytest.mark.asyncio
@pytest.mark.parametrize("effort", ["xhigh", "low", None])
async def test_anthropic_gets_output_config_effort(monkeypatch, effort):
    choice = {"model": "claude-opus-5-5", **({"reasoningEffort": effort} if effort else {})}
    with at_base_url() as (base, bodies):
        monkeypatch.setenv("BOT_PROVIDER", "anthropic")
        monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-synthetic")
        monkeypatch.setenv("ANTHROPIC_BASE_URL", base)
        finished(await run(run_body(model=choice)))

    [body] = bodies
    assert body["model"] == "claude-opus-5-5"
    assert body.get("output_config") == ({"effort": effort} if effort else None)


@pytest.mark.asyncio
@pytest.mark.parametrize("effort", ["low", None])
async def test_google_gets_its_thinking_level(monkeypatch, effort):
    choice = {"model": "gemini-3.1-pro-preview", **({"reasoningEffort": effort} if effort else {})}
    with answering(any_request("google proof")) as google:
        monkeypatch.setenv("BOT_PROVIDER", "google")
        monkeypatch.setenv("GOOGLE_API_KEY", "synthetic-google")
        monkeypatch.setenv("GOOGLE_GENERATIVE_AI_BASE_URL", google.url)
        events = finished(await run(run_body(model=choice)))

    [request] = google.requests
    assert "/models/gemini-3.1-pro-preview:" in request["path"]
    # The request as the client sent it: the thread it asked about is there.
    assert request["body"]["contents"][-1]["parts"] == [{"text": "Say hello."}]
    thinking = request["body"].get("generationConfig", {}).get("thinkingConfig")
    if effort is None:
        assert thinking is None
    else:
        # The proto field, which the API reads under either spelling; SDK releases differ.
        assert thinking in ({"thinkingLevel": "LOW"}, {"thinking_level": "LOW"})
    # A Gemini step's words reach the thread in the snapshot.
    [*_, snapshot] = [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"]
    assert snapshot["messages"][-1]["content"] == "google proof"


# A run the server retries itself is asked once. Any other run is asked again by this engine, and
# never by the client's own retries as well (model_retries.py).

RATE_LIMITED = (
    429,
    {
        "error": {
            "message": "Rate limit reached for requests per min.",
            "type": "rate_limit_error",
            "code": "rate_limit_exceeded",
        }
    },
    # So the client's own retries, where it makes them, do not wait.
    {"retry-after-ms": "1", "retry-after": "0"},
)


@contextmanager
def rate_limited(monkeypatch):
    """The provider's own API, which the client addresses at its pinned host, answering every call
    with a rate limit (aimock). Yields what it was sent (`Provider`)."""
    every_call = [{**answer, "match": {}} for answer in verbatim(*RATE_LIMITED)]
    with answering(every_call) as limited:
        reach_pinned_hosts(monkeypatch, limited)
        yield limited


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider", "key", "model", "host"),
    [
        ("openai", "OPENAI_API_KEY", "gpt-5.5", "https://api.openai.com/v1/responses"),
        ("openai", "OPENAI_API_KEY", "gpt-6.1-terra", "https://api.openai.com/v1/responses"),
        ("anthropic", "ANTHROPIC_API_KEY", "claude-sonnet-5", "https://api.anthropic.com/v1/messages"),
    ],
)
async def test_a_run_the_server_retries_itself_asks_the_model_once(
    monkeypatch, provider, key, model, host
):
    monkeypatch.setenv(key, "sk-synthetic")
    monkeypatch.setenv("BOT_PROVIDER", provider)
    with rate_limited(monkeypatch) as limited:
        events = await run(run_body(model={"model": model}, send_once=True))

    assert [request["status"] for request in limited.requests] == [429]
    assert limited.targeted == [host]
    assert [e["type"] for e in events if e["type"].startswith("RUN_")] == ["RUN_STARTED", "RUN_ERROR"]


@pytest.mark.asyncio
@pytest.mark.parametrize("send_once", [None, False, "true"])
async def test_any_other_run_asks_a_passing_rate_limit_again_ten_times(monkeypatch, send_once):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-synthetic")
    monkeypatch.setenv("BOT_PROVIDER", "openai")
    with rate_limited(monkeypatch) as limited:
        events = await run(run_body(model={"model": "gpt-5.5"}, send_once=send_once))

    # The first call and the shared policy's ten tries for a passing 429; the client makes none.
    assert [request["status"] for request in limited.requests] == [429] * 11
    assert [e["type"] for e in events if e["type"].startswith("RUN_")] == ["RUN_STARTED", "RUN_ERROR"]


@pytest.mark.asyncio
async def test_without_a_server_choice_the_deployment_model_answers(monkeypatch):
    with at_base_url() as (base, bodies):
        monkeypatch.setenv("OPENAI_API_KEY", "synthetic-compatible-key")
        monkeypatch.setenv("OPENAI_BASE_URL", f"{base}/v1")
        monkeypatch.setenv("BOT_MODEL", "configured-model")
        finished(await run(run_body()))

    [body] = bodies
    assert body["model"] == "configured-model"
    assert "reasoning_effort" not in body


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        # shared/model-providers.test.ts, case for case.
        ("gpt-5.6-terra", True),
        ("gpt-6", True),
        ("gpt-6.1-terra", True),
        ("gpt-5.5", True),
        (" gpt-5.6-terra", True),
        ("\tgpt-6 ", True),
        ("claude-sonnet-4-5", False),
        ("gemini-3.8-flash", False),
        ("gpt-5.6-luna", True),
        ("gpt-6-astra", True),
        ("gpt-6.1-sol", True),
        ("gpt-5-pro", True),
        ("gpt-5-pro-2025-10-06", True),
        ("gpt-5.5-pro", True),
        ("o3-pro", True),
        ("gpt-5.3-codex", True),
        ("gpt-5.5-2026-04-23", True),
        ("gpt-5.4", True),
        ("gpt-5.4-2026-03-05", True),
        ("gpt-5.4-mini", True),
        ("gpt-5.4-mini-2026-03-17", True),
        ("gpt-5.4-nano", True),
        ("gpt-5", False),
        ("gpt-5-mini", False),
        ("gpt-5-nano", False),
        ("gpt-5.1", False),
        ("gpt-5.1-2025-11-13", False),
        ("gpt-5.2", False),
        ("gpt-5.2-2025-12-11", False),
        ("o3", False),
        ("openai/gpt-5.6-terra", True),
        ("openai/gpt-5.5", True),
        ("openai/gpt-5.2", False),
        ("openai/gpt-oss-20b", False),
        ("qwen/qwen3-8b", False),
    ],
)
def test_the_responses_api_rule_matches_the_shared_one(model, expected):
    assert main.requires_responses_api(model) is expected
