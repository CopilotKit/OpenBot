"""LangGraph as a Bot, through the AG-UI integration rather than by hand.

The framework is served through `ag-ui-langgraph`, which is the package the AG-UI project
maintains, so the protocol is not ours to keep working. It is also the managed Bot: the team
edition's Risk Analyst runs on it.
"""

import hmac
import os
import re
import sys
from pathlib import Path

# The spec file every language in the box reads: one level above this Bot in the repository, and
# one level above /app/src in the image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from model_call_policy import route_for
from model_providers import bot_settings, responses_by_route, stateless_fields
from output_limit import operator_output_cap, starting_output_cap
from run_model_key import RunModelKey, run_prompt_cache_key

from ag_ui_langgraph import add_langgraph_fastapi_endpoint
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from langchain.chat_models import init_chat_model
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import START, MessagesState, StateGraph

from . import (
    chatgpt_images,
    chatgpt_models,
    model_retries,
    progress_updates,
    prompt_cache,
    reasoning,
)
from .thought_signatures import SignedChatOpenAI, is_gemini, signed
from .tool_runtime import (
    ToolAwareAgent,
    billing_refusal,
    bind_tools,
    current_tools,
    execute_tools,
    model_messages,
    next_step,
    provider_message,
    provider_refusal,
)

TOKEN_HEADER = "x-openbot-agent-token"

# Provider names supported by LangChain's public init_chat_model contract. A colon in an opaque
# compatible model ID (for example qwen2.5:1.5b) is not a provider separator.
MODEL_PROVIDERS = {
    "anthropic",
    "anthropic_bedrock",
    "azure_ai",
    "azure_openai",
    "baseten",
    "bedrock",
    "bedrock_converse",
    "cohere",
    "deepseek",
    "fireworks",
    "google_anthropic_vertex",
    "google_genai",
    "google_vertexai",
    "groq",
    "huggingface",
    "ibm",
    "langsmith",
    "litellm",
    "meta",
    "mistralai",
    "nvidia",
    "ollama",
    "openai",
    "openrouter",
    "perplexity",
    "together",
    "upstage",
    "xai",
}

OPENBOT_PROVIDER_ALIASES = {
    "google": "google_genai",
}


def _normalize_openai_base_url():
    base_url = os.environ.get("OPENAI_BASE_URL")
    if base_url is None:
        return
    base_url = base_url.strip()
    if base_url:
        os.environ["OPENAI_BASE_URL"] = base_url
    else:
        os.environ.pop("OPENAI_BASE_URL", None)


def _google_genai_kwargs(provider: str):
    if provider != "google_genai":
        return {}
    base_url = (os.environ.get("GOOGLE_GENERATIVE_AI_BASE_URL") or "").strip()
    if not base_url:
        return {}
    return {"base_url": base_url}


def _resolve_provider(provider: str):
    return OPENBOT_PROVIDER_ALIASES.get(provider, provider)


# `requiresResponsesApi` in shared/model-providers.ts, the rule every Bot in the box decides by:
# `gpt-5.6-*` and every `gpt-6*` take function tools only on the Responses API, and the `-pro` and
# `-codex` models are not served on Chat Completions at all. OpenAI's own words: "GPT-6 Astra,
# GPT-6.1 Sol, and GPT-6.1 Terra support Chat Completions, but tool calling requires Responses."
# `gpt-5.4*` and `gpt-5.5*` take tools on Chat Completions only without a reasoning effort: with one,
# "Function tools with reasoning_effort are not supported for gpt-5.5 in /v1/chat/completions."
_RESPONSES_API_MODEL = re.compile(
    r"^gpt-5\.[4-9]|^gpt-[6-9]|^(?:gpt-[\d.]+|o\d+)-pro\b|^gpt-[\d.]+-codex\b"
)

# The efforts each integration takes, as its own field declares them: `reasoning_effort` (alias
# `effort`) in langchain-anthropic, `reasoning_effort` (alias `thinking_level`) in
# langchain-google-genai.
ANTHROPIC_EFFORTS = frozenset({"low", "medium", "high", "xhigh", "max"})
GOOGLE_EFFORTS = frozenset({"minimal", "low", "medium", "high"})


def requires_responses_api(model: str) -> bool:
    """Whether this OpenAI model has to be driven through the Responses API.

    A gateway's namespaced name (`openai/gpt-5.6-terra`) is the model it names.
    """
    return bool(_RESPONSES_API_MODEL.search(model.strip().split("/")[-1]))


def _provider_kwargs(provider: str, model: str, effort: str):
    """What this provider's integration is given beyond the model: its API, and the run's effort.

    An effort is sent only when the run carries one, under the field that provider reads, so a run
    without one gets the model's own default.

    - OpenAI, wherever it is reached: the Responses API for a model that takes tools only there,
      with `reasoning.effort`; Chat Completions otherwise, with `reasoning_effort`.
    - Any other model at an OpenAI-compatible endpoint: `reasoning_effort`, on whichever API the
      integration picks. Most serve only Chat Completions (Gemini's and xAI's compatible
      endpoints), and the integration moves `reasoning_effort` to `reasoning.effort` itself when
      it picks Responses.

    THE MODEL DECIDES, NOT THE ADDRESS. A gateway or a proxy in front of OpenAI (LiteLLM, Portkey,
    a company's own, a test's recorder) is an `OPENAI_BASE_URL`, and the address cannot say which
    API a model takes. Decided by the address, `gpt-5.6-terra` behind one was sent to Chat
    Completions and refused every run that offered a tool: "Function tools with reasoning_effort
    are not supported for gpt-5.6-terra in /v1/chat/completions." The built-in Bots decide the
    same way (`chooseOpenAIApi` on the server). An operator who set `COPILOTKIT_OPENAI_API=chat`
    has decided, as there.
    - Anthropic: `output_config.effort`, through langchain-anthropic's `effort`. And on a model that
      writes progress updates, `thinking: {"type": "adaptive", "display": "updates"}` with its beta
      header (progress_updates.py).
    - Google: `thinkingConfig.thinkingLevel`, through langchain-google-genai's `thinking_level`.
    """
    if provider == "openai":
        chat_only = (os.environ.get("COPILOTKIT_OPENAI_API") or "").strip() == "chat"
        # A provider whose own row in shared/model-call-policy.json moved to the Responses API, at
        # the address that row names (xAI): stateless as the row says, its reasoning asked back so
        # the next step can give it back (`openAIApiOn` in shared/openai-api.ts, the same rule).
        route = route_for(
            base_url=(os.environ.get("OPENAI_BASE_URL") or "").strip() or None,
            provider="openai",
            model=model,
        )
        if responses_by_route(route) and not requires_responses_api(model) and not chat_only:
            return {
                "use_responses_api": True,
                **stateless_fields(route),
                **({"reasoning": {"effort": effort}} if effort else {}),
            }
        if requires_responses_api(model) and not chat_only:
            # Stateless, each step's reasoning items given back with their encrypted content, where
            # the route carries reasoning so (reasoning.py): the next step and the next run send
            # them back, as Codex does.
            return {
                "use_responses_api": True,
                **reasoning.responses_kwargs(reasoning.openai_route(model)),
                **({"reasoning": {"effort": effort}} if effort else {}),
            }
        return {"reasoning_effort": effort} if effort else {}
    if provider == "anthropic":
        # A model that writes progress updates is asked for them (progress_updates.py), beside the
        # run's effort.
        return {
            **({"effort": effort} if effort in ANTHROPIC_EFFORTS else {}),
            **progress_updates.anthropic_kwargs(model),
        }
    if provider == "google_genai" and effort in GOOGLE_EFFORTS:
        return {"thinking_level": effort}
    return {}


def _chatgpt_auth_file(store: str) -> Path:
    path = Path(store)
    if not path.exists():
        raise FileNotFoundError(f"CHATGPT_AUTH_FILE points to a missing file: {path}")
    if path.is_dir():
        raise IsADirectoryError(
            f"CHATGPT_AUTH_FILE must point to a file, not a directory: {path}"
        )
    if not os.access(path, os.R_OK):
        raise PermissionError(f"CHATGPT_AUTH_FILE is not readable: {path}")
    with path.open("rb"):
        pass
    return path


# The header a caller that retries its own model calls sends OpenBot's model gateway.
OWN_RETRIES_HEADER = "x-openbot-retries"


def _retries(provider: str, *, headers: bool = True) -> dict:
    """The model client's own retries, switched off: this engine asks again itself.

    Each provider's integration retries a failed call on its own (`max_retries`: two for OpenAI and
    Anthropic, five more for Gemini), and cannot tell a passing 429 from an account out of credit,
    so out of credit was asked again before the person was told. A step is asked again in
    `model_retries` instead, by the same rules as every other engine, and nowhere else; a run the
    server retries itself (`openbotSendOnce`) is asked once there.

    `langchain-google-genai` reads `max_retries=0` as "Google's default" and 1 as one attempt.

    AND EVERY CALL SAYS SO (`x-openbot-retries: own`), so OpenBot's model gateway, wherever a base
    URL points at it, passes the provider's answer through rather than asking it again as well: the
    gateway retries by the same shared policy for a caller that doesn't say this. As the TypeScript
    engine does (`ownRetriesFetch` in agent-langgraph-ts/src/models.ts). A provider reached directly
    ignores the header. Not on the ChatGPT plan's client (`headers=False`), whose backend is
    chatgpt.com and never the gateway, nor on a provider the gateway never serves (Bedrock, Cohere).
    """
    kwargs = {"max_retries": 1 if provider == "google_genai" else 0}
    # Only the integrations that can reach the gateway, each by its own keyword for extra headers.
    name = {
        "openai": "default_headers",
        "anthropic": "default_headers",
        "google_genai": "additional_headers",
    }.get(provider)
    if headers and name:
        kwargs[name] = {OWN_RETRIES_HEADER: "own"}
    return kwargs


def _model(plan_models=None):
    """The model this Bot thinks with, chosen by which credential the deployment gave it.

    THE SERVER CHOOSES FIRST. A run that carries `openbotModel` (`current_tools().model` and
    `.effort`) answers on that model, at that effort, on whichever credential the deployment has;
    the server only sends a model that credential offers. A run without one answers on the
    deployment's configuration below, as every run did before the server chose.

    A SIGNED-IN CHATGPT PLAN IS NOT AN API KEY, and this is the only place that difference shows up.
    A plan token is a bearer for `chatgpt.com/backend-api/codex`, and `langchain-openai` pins that
    address and refuses a caller-supplied one on purpose, so pointing `OPENAI_BASE_URL` at it and
    passing the token as a key does not work and is not meant to. The Codex chat model is the
    supported way in, and it is selected by the presence of the token rather than by another
    setting, so nothing can say "plan" while holding a key.

    A PLAN ANSWERS ONLY ON A MODEL IT OFFERS. The configured model is used on a plan only when the
    plan's own listing (`plan_models`, see `chatgpt_models`) has it; otherwise the plan's default,
    the first model it lists. `BOT_MODEL` defaults to `gpt-5.5` in Compose, and a plan that did not
    offer it refused every message. With no listing to go by, the configured model, as before.

    A recognized `provider:model` choice keeps its provider. Otherwise the model is an opaque ID
    and the selected provider is passed separately, including when that ID contains a colon.
    """
    run = current_tools()
    configured_model = os.environ.get("BOT_MODEL")
    store = (os.environ.get("CHATGPT_AUTH_FILE") or "").strip()
    if store:
        # A signed-in ChatGPT plan ignores BOT_PROVIDER, retaining this Bot's file model unless
        # BOT_MODEL overrides it. Other providers use the fully resolved settings below.
        file_row = bot_settings("agent-langgraph-agui", {})
        configured = (configured_model or "").strip() or file_row.model
        model = run.model or chatgpt_models.plan_model(configured, plan_models)
        store_path = _chatgpt_auth_file(store)
        # Private and experimental, both deliberately. `langchain-openai` exports no public Codex
        # model and warns in the module that this one is unofficial. That is a maintenance cost we
        # took knowingly rather than a reason to withhold the plan, because a subscription someone
        # already pays for is the whole point of offering it on the model screen.
        from langchain_openai.chat_models.codex import _ChatOpenAICodex

        from .chatgpt_store import ChatGptTokenStore

        # THE STORE FILE, NOT A BARE TOKEN. An access token expires within the hour and cannot be
        # renewed; the store holds the refresh token, and this provider renews from it. A Bot given
        # only the access token works until lunchtime and then reports an auth error nobody can
        # explain.
        #
        # ONE SESSION PER CONVERSATION, OR NOTHING IS CACHED. The plan's backend reads a call back
        # from its prompt cache only when the call shares a `session-id` header with the one that
        # wrote it ("ChatGPT derives cache affinity from the Responses session-id header",
        # openai/codex `codex-rs/core/src/client.rs`). The integration sends one since
        # langchain-openai 1.8.3 (langchain-ai/langchain#41949), a random one per instance unless
        # told otherwise, and this engine makes an instance per step, so every step would be a
        # session of its own. So each call carries its thread's key as its session, the key every
        # OpenAI call of the run already carries (`run_model_key.prompt_cache_key`): the same on
        # every step and run of a conversation, another for another conversation, and never the
        # thread's id itself. And as its `prompt_cache_key` too, since Codex sends the two equal.
        # Measured on Cloud on 9 Dec 2026 through OpenBot's model gateway, which sent no session
        # and the instructions at the top level, as this engine did before 1.8.3: a plan's calls
        # read 9.4% of their input from the cache, and 89% of them read nothing.
        session = run_prompt_cache_key()
        return _ChatOpenAICodex(
            model=model,
            token_provider=ChatGptTokenStore(path=store_path),
            **(
                {"session_id": session, "model_kwargs": {"prompt_cache_key": session}}
                if session
                else {}
            ),
            # The Codex backend is the Responses API, so `reasoning.effort`; `_ChatOpenAICodex`
            # inherits `ChatOpenAI.reasoning` and sends it as it is.
            **({"reasoning": {"effort": run.effort}} if run.effort else {}),
            # Stateless already (the backend refuses `store`); each reasoning item's encrypted
            # content asked for, so the next step and run hand it back (reasoning.py), as Codex does.
            **(
                {"include": include}
                if (include := reasoning.responses_include(reasoning.route_policy("chatgpt-plan")))
                else {}
            ),
            **_retries("openai", headers=False),
        )

    _normalize_openai_base_url()
    settings = bot_settings("agent-langgraph-agui")
    if settings.provider == "google_genai":
        # LangChain's provider spelling is also an existing BOT_PROVIDER choice. Resolve its
        # defaults through the spec's Google row before mapping back to the SDK spelling.
        settings = bot_settings(
            "agent-langgraph-agui", {**os.environ, "BOT_PROVIDER": "google"}
        )
    provider = _resolve_provider(settings.provider)
    model = run.model or settings.model
    prefix, separator, named = model.partition(":")
    if separator and prefix in MODEL_PROVIDERS:
        provider, model = prefix, named
    return _chat_model(
        model,
        provider,
        **_google_genai_kwargs(provider),
        **_provider_kwargs(provider, model, run.effort),
        **_retries(provider),
        **_output_cap(provider, model),
    )


def _output_cap(provider: str, model: str) -> dict:
    """The largest answer a step asks for (shared/output_limit.py, the rule every engine shares).

    Claude is asked for the model's own largest answer, as Claude Code asks: 128,000 tokens on a
    fifth-generation Claude, and 32,000 for a model the table doesn't list (one the integration has
    no profile for got its fallback of a few thousand). OpenAI and Gemini are sent no cap, so the
    provider gives the model's largest. An operator's `BOT_MAX_OUTPUT_TOKENS` caps every provider,
    as Claude Code's CLAUDE_CODE_MAX_OUTPUT_TOKENS does, and is never sent larger.
    """
    field = {"openai": "max_tokens", "anthropic": "max_tokens", "google_genai": "max_output_tokens"}
    operator = operator_output_cap(os.environ)
    if operator is not None and provider in field:
        return {field[provider]: operator}
    if provider == "anthropic":
        return {"max_tokens": starting_output_cap(model)}
    return {}


def _chat_model(model: str, provider: str, **kwargs):
    """`init_chat_model`, except that OpenAI-compatible models keep Gemini's thought signatures.

    `init_chat_model` makes an `openai` model as `ChatOpenAI(model=..., **kwargs)`; this makes the
    same, as `SignedChatOpenAI`, which differs only for a Gemini model (thought_signatures.py).
    """
    if provider == "openai":
        return SignedChatOpenAI(model=model, **kwargs)
    return init_chat_model(model, model_provider=provider, **kwargs)


async def _plan_model():
    """`_model`, given the plan's listing when it has to choose a plan's model by itself."""
    store = (os.environ.get("CHATGPT_AUTH_FILE") or "").strip()
    if not store or current_tools().model:
        return _model()
    from .chatgpt_store import ChatGptTokenStore

    offered = await chatgpt_models.PLAN_MODELS.models(
        ChatGptTokenStore(path=_chatgpt_auth_file(store))
    )
    return _model(plan_models=offered)


def _system_turns_first(messages):
    """Every system message ahead of the conversation, in the order it was given.

    ANTHROPIC TAKES ONE SYSTEM PROMPT, AT THE TOP. `langchain-anthropic` joins system messages that
    follow one another into it, and refuses one that comes after a conversation turn: "Received
    multiple non-consecutive system messages." A skill somebody picked used to arrive here as a
    system turn just ahead of their message, and failed every later run in that conversation on
    Anthropic before the model was asked. A skill now reaches the model as a labelled conversation
    entry (`model_messages`), but the server's quoted personal memory does too, ahead of the
    standing role, so the server's own instructions can still follow a conversation turn.

    Moved rather than merged, because the integration already joins the ones that are adjacent.
    Only for Anthropic: OpenAI takes a system turn anywhere, and `langchain-google-genai` already
    gathers every system message into Gemini's one system instruction by itself.
    """
    from langchain_core.messages import SystemMessage, convert_to_messages

    messages = convert_to_messages(messages)
    return [
        *(message for message in messages if isinstance(message, SystemMessage)),
        *(message for message in messages if not isinstance(message, SystemMessage)),
    ]


def _wants_system_turns_first(model) -> bool:
    """
    Anthropic is the provider that refuses non-consecutive system turns, and it is asked for by
    class rather than by `BOT_PROVIDER` because `BOT_MODEL` can name a provider on its own.

    The import is here rather than at the top of the file because this module is imported to read
    a deployment's provider configuration in places that install no provider package at all, and a
    missing import there would answer that question with a crash.
    """
    try:
        from langchain_anthropic import ChatAnthropic
    except ImportError:
        return False
    return isinstance(model, ChatAnthropic)


async def answer(state: MessagesState):
    from openai import AuthenticationError, PermissionDeniedError
    from langchain_openai.chatgpt_oauth import _ChatGPTOAuthRefreshError

    # Here rather than at the top, like the imports above: it needs langchain-core, and this
    # module is also imported to read a deployment's provider configuration without it.
    from . import progress_reminder

    try:
        model = await _plan_model()
        if progress_updates.asks_for_updates(model):
            current_tools().progress.asked = True
        # Whose reasoning this step's model writes and reads back (reasoning.py).
        reasoning.for_model(current_tools().reasoning, model)
        # Read from the graph's own thread: where a silent stretch ends, the model is reminded to
        # say a line (progress_reminder.py).
        places = progress_reminder.reminder_places(
            state["messages"], current_tools().progress.asked
        )
        form = progress_reminder.reminder_form(model)
        messages = model_messages(state["messages"])
        # Each earlier step the thread brought, with the reasoning its model wrote, when that is
        # this model's provider's: never another provider's (reasoning.py).
        messages = reasoning.with_reasoning(messages, current_tools().reasoning)
        if is_gemini(model):
            # Only Gemini can read one: no other provider is sent a call's sealed value.
            messages = signed(messages, current_tools().signatures)
        if _wants_system_turns_first(model):
            messages = _system_turns_first(messages)
        # Put in after the system turns are moved up, so a reminder stays where it was put.
        if form == progress_reminder.SYSTEM and places:
            model = progress_reminder.in_place(model)
        for _ in range(3):
            # On Claude, the tools, the instructions and the conversation so far are marked for
            # Anthropic's prompt cache, so each step reads what the step before it wrote.
            cache = prompt_cache.caches_prompt(model)
            asked = prompt_cache.with_cached_instructions(messages) if cache else messages
            try:
                sent = progress_reminder.with_reminders(asked, places, form)
                # A passing failure (a dropped connection, a server error, an overload, a passing
                # 429) is asked again there, and the person sees "Reconnecting…" meanwhile.
                answered = await model_retries.ask(
                    bind_tools(model, cache), sent, retries=not current_tools().send_once
                )
                return {"messages": [answered]}
            except Exception as error:
                # A proxy that takes no cache mark: asked again unmarked, for good.
                if cache and prompt_cache.refuses_prompt_cache(error):
                    prompt_cache.stop_prompt_cache(model)
                    continue
                # A proxy that takes no system message mid-thread: reminded in the person's turn.
                if (
                    form == progress_reminder.SYSTEM
                    and places
                    and progress_reminder.refuses_system_reminder(error)
                ):
                    progress_reminder.stop_system_reminders(model)
                    form = progress_reminder.TURN
                    continue
                raise
        raise RuntimeError("The model refused every way this Bot knows to ask it.")
    except (AuthenticationError, PermissionDeniedError, _ChatGPTOAuthRefreshError) as error:
        # Typed provider boundary only. A callback or harness 401 is a different credential. A
        # 403 for an account out of credit (xAI answers so) is not a sign-in problem at all.
        if not billing_refusal(error):
            current_tools().connection["authentication_failed"] = True
        raise
    except Exception as error:
        if provider_refusal(error) and chatgpt_models.is_model_refusal(provider_message(error)):
            # The plan no longer offers a model it listed: read the listing again before the
            # next answer instead of trusting this one for the rest of its six hours.
            chatgpt_models.PLAN_MODELS.invalidate()
        raise


builder = StateGraph(MessagesState)
builder.add_node("answer", answer)
builder.add_edge(START, "answer")
builder.add_node("tools", execute_tools)
builder.add_conditional_edges("answer", next_step)
builder.add_edge("tools", "answer")
# A checkpointer, because the AG-UI integration reads a thread's state by id and LangGraph refuses
# to without one. In memory rather than in Postgres: OpenBot's database is where a conversation
# lives, and two stores remembering the same thread is how they come to disagree. So this one is
# never used across runs either: `WholeThreadAgent` gives every run its own, empty.
graph = builder.compile(checkpointer=MemorySaver())

# On a Claude model with preserved thinking, a thinking block sent back whose prefix changed is
# dropped, never the request refused (reasoning.py, shared/reasoning_carry.py). At import, so it
# sits under anything a test later puts in front of the HTTP client.
reasoning.install(current_tools)

app = FastAPI()
# Each run's model calls carry its own gateway token, in its organization. See run_model_key.py.
app.add_middleware(RunModelKey)


@app.middleware("http")
async def refuse_without_the_server_token(request: Request, call_next):
    if request.url.path != "/health":
        expected = (os.environ.get("MANAGED_AGENT_TOKEN") or "").strip()
        offered = (request.headers.get(TOKEN_HEADER) or "").strip()
        if not expected or not hmac.compare_digest(offered.encode("utf-8"), expected.encode("utf-8")):
            return JSONResponse({"error": "unauthorised"}, status_code=401)
    return await call_next(request)


@app.get("/health")
async def health():
    return {"ok": True, "harness": "langgraph"}


@app.get("/models")
async def plan_models():
    """The models the signed-in ChatGPT plan offers, for the server's model picker.

    `{"object": "list", "data": [{"id", "label", "efforts", "default_effort", "priority"}]}`, in
    the plan's own order, the first being its default; a key the listing had no value for is left
    out. Only a Bot signed in to a plan has one: any other Bot's models are its provider's to list.
    """
    store = (os.environ.get("CHATGPT_AUTH_FILE") or "").strip()
    if not store:
        return JSONResponse(
            {"error": "This Bot is not signed in to a ChatGPT plan."}, status_code=404
        )
    from .chatgpt_store import ChatGptTokenStore

    try:
        token_provider = ChatGptTokenStore(path=_chatgpt_auth_file(store))
    except OSError:
        return JSONResponse(
            {"error": "This Bot's ChatGPT sign-in could not be read."}, status_code=502
        )
    models = await chatgpt_models.PLAN_MODELS.models(token_provider)
    if models is None:
        return JSONResponse(
            {"error": "The ChatGPT plan's model list could not be read."}, status_code=502
        )
    return {"object": "list", "data": [model.as_entry() for model in models]}


def _plan_token_provider():
    """The signed-in plan's token store and None, or None and a JSONResponse saying why not."""
    store = (os.environ.get("CHATGPT_AUTH_FILE") or "").strip()
    if not store:
        return None, JSONResponse(
            {"error": "This Bot is not signed in to a ChatGPT plan."}, status_code=404
        )
    from .chatgpt_store import ChatGptTokenStore

    try:
        return ChatGptTokenStore(path=_chatgpt_auth_file(store)), None
    except OSError:
        return None, JSONResponse(
            {"error": "This Bot's ChatGPT sign-in could not be read."}, status_code=502
        )


@app.get("/images")
async def plan_images():
    """The image model the signed-in ChatGPT plan makes pictures with, for the server's catalog.

    `{"object": "list", "data": [{"id", "label", "vendor", "edits"}]}`, or an empty `data` with
    `unavailable: {reason, planType?}` when the plan makes none: `not_included` for a plan that
    never has pictures (Free), `refused` once the backend said this plan doesn't include them. The
    plan's token never leaves this engine. See `chatgpt_images`.
    """
    from langchain_openai.chatgpt_oauth import _ChatGPTOAuthRefreshError

    provider, refusal = _plan_token_provider()
    if refusal:
        return refusal
    try:
        return await chatgpt_images.availability(provider)
    except _ChatGPTOAuthRefreshError:
        return JSONResponse(
            {"error": "This Bot's ChatGPT sign-in has to be done again."}, status_code=502
        )


@app.post("/images")
async def plan_image(request: Request):
    """One picture made on the signed-in ChatGPT plan.

    Takes `{prompt, aspect?: square|portrait|landscape, inputImages?: [{data, mimeType}]}`, where
    `data` is base64 and any input image makes it an edit. Answers 200 with
    `{image: {data, mimeType, width?, height?}, model: {id, label, vendor, edits}, generationId?}`,
    400 for a body it can't send on, and 502 with `{error: {reason, message?, resetsAt?, fixUrl?,
    status?}}` when the plan made no picture (the reasons are `chatgpt_images.ImageFailure`'s).
    """
    provider, refusal = _plan_token_provider()
    if refusal:
        return refusal
    try:
        body = await request.json()
    except ValueError:
        return JSONResponse({"error": "The body must be JSON."}, status_code=400)
    try:
        image_request = chatgpt_images.parse_request(body)
    except chatgpt_images.ImageRequestError as error:
        return JSONResponse({"error": str(error)}, status_code=400)
    try:
        made = await chatgpt_images.make_image(provider, image_request)
    except chatgpt_images.ImageFailure as failure:
        return JSONResponse(failure.as_entry(), status_code=502)
    return made.as_entry()


# No count ends a run. A call the caller owns ends the run on its own, so there a run is one model
# step; but a deployment's tools are answered here, step after step in one run, and LangGraph's
# 25 graph steps ended a turn at its twelfth tool call with an error. A person's turn has no step
# ceiling: it ends when the model answers in words, or when the caller stops the run.
add_langgraph_fastapi_endpoint(
    app=app,
    agent=ToolAwareAgent(name="openbot", graph=graph, config={"recursion_limit": sys.maxsize}),
    path="/",
)
