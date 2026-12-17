"""Keep client tools inside their original Claude SDK query.

Every new query answers from the whole thread the server sent; see `replay`.

Each client tool's MCP handler answers a placeholder (`_forwarded_to_client`),
and a synchronous PostToolUse hook replaces it with the client's real result,
matched by tool-use ID, before Claude sees it. AG-UI requests consume
segments of the same running SDK query, resolving hooks by tool-use ID, and a
step that brings tools the query does not hold, or may call none, carries on
the same query too (`_hold_step`), so its conversation and cache carry on.

It also keeps a failed tool call failed in the history that ends the turn; see
`_keep_failures`, and passes a reply Claude Code recovered from a broken stream on once; see
`_OneReply`. A large tool result reaches the model whole up to `INLINE_RESULT_CHARS`, the model can
open one Claude Code saved to a file (`own_tool_results_only`), and the history keeps it whole
either way (`_keep_saved_results`).

A turn fits the model's window: the model's own window decides, not one Claude Code assumes
(`UNKNOWN_MODEL_WINDOW`), a full Bot looks up its app tools rather than being sent all of them
(`TOOL_SEARCH`), and a turn the model still refuses as too long is tried once more with every tool
result cut (`_pump`).
"""

import asyncio
import hashlib
import json
import logging
import os
import re
from contextlib import aclosing, suppress
from dataclasses import dataclass, field, replace
from typing import get_args

from ag_ui.core import (
    CustomEvent,
    EventType,
    ReasoningEncryptedValueEvent,
    RunErrorEvent,
    RunFinishedEvent,
    RunStartedEvent,
)
from ag_ui_claude_sdk import ClaudeAgentAdapter
from ag_ui_claude_sdk.utils import (
    convert_agui_tool_to_claude_sdk,
    create_state_management_tool,
)
from claude_agent_sdk import (
    AssistantMessage,
    CLIConnectionError,
    CLINotFoundError,
    EffortLevel,
    HookMatcher,
    ResultMessage,
    TextBlock,
    ThinkingBlock,
    ToolAnnotations,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
    create_sdk_mcp_server,
)
from claude_agent_sdk.types import StreamEvent

from .progress import ProgressLines
from .replay import (
    CONTEXT_WINDOW_PROP,
    INTERRUPT_SECONDS,
    RESULT_CHARS,
    as_sent_to_model,
    claude_code_rule,
    cut_note,
    finish_regardless,
    run_model_id,
    run_replayed_query,
    system_instructions,
)
from .run_model_proxy import query_environment, refresh
from .session import NOT_CARRIED_EVENT, Sessions, StepContent, thinking_family

# shared/, on the path `.replay` puts it on.
from app_note import (  # noqa: E402
    SYSTEM_REMINDER_CLOSE,
    SYSTEM_REMINDER_OPEN,
    is_app_note,
    is_app_note_text,
    is_person_message,
)

logger = logging.getLogger(__name__)


def _trailing_user_messages(messages):
    """The user messages a run ends on, after its last step or result: what came since."""
    trailing = []
    for message in reversed(messages):
        if getattr(message, "role", None) != "user":
            break
        trailing.append(message)
    return trailing[::-1]


def _app_note_words(message):
    """An app note's words, without its `<system-reminder>` tags: Claude Code wraps the context a
    hook adds in its own, and escapes any tag it finds in it."""
    content = message.content
    text = (
        content
        if isinstance(content, str)
        else "".join(getattr(part, "text", None) or "" for part in content or [])
    )
    if is_app_note_text(text):
        text = text.strip().removeprefix(SYSTEM_REMINDER_OPEN).removesuffix(SYSTEM_REMINDER_CLOSE)
    return text.strip()

# The efforts `ClaudeAgentOptions.effort` takes (the CLI's `--effort`), read from the SDK itself.
SDK_EFFORTS = frozenset(get_args(EffortLevel))

AG_UI_TOOL_PREFIX = "mcp__ag_ui__"
# Every tool of the `ag_ui` server, in Claude Code's permission-rule syntax
# (https://code.claude.com/docs/en/permissions: "`mcp__puppeteer__*` matches every tool from the
# `puppeteer` server").
AG_UI_TOOLS = f"{AG_UI_TOOL_PREFIX}*"

# The most characters a tool's name may have at the model provider, Anthropic's limit.
#
# Claude Code names each of OpenBot's tools `mcp__ag_ui__<name>`, so a name over 52 characters goes
# past it. An app's actions are named `mcp__<app>__<ACTION>`, and many are that long:
# `mcp__composio-slack__SLACK_FETCH_CONVERSATION_HISTORY` is 53 before the prefix. Such a tool
# cannot be loaded or called, and a request that carries it is refused.
TOOL_NAME_LIMIT = 64


def callable_name(name):
    """The name a tool is given in Claude Code: its own when it fits, otherwise cut and ended with a
    short hash of the whole, so two long names that share a start never meet.

    The same name always gives the same answer, so a call is named back to the tool it is
    (`offered_names`) on every run.
    """
    room = TOOL_NAME_LIMIT - len(AG_UI_TOOL_PREFIX)
    if len(name) <= room:
        return name
    digest = hashlib.sha256(name.encode()).hexdigest()[:8]
    return f"{name[: room - len(digest) - 1].rstrip('_')}_{digest}"


def offered_names(tool_names):
    """The name each tool is offered by, keyed by the name Claude Code calls it, where they differ."""
    return {
        callable_name(name): name for name in tool_names if callable_name(name) != name
    }


# Where Claude Code reads that an MCP tool loads with the session rather than behind its tool
# search (code.claude.com/docs/en/mcp, "Mark a tool to load upfront or stay deferred").
ALWAYS_LOAD = "anthropic/alwaysLoad"

# OpenBot's screen guide: where in OpenBot a task is done, and the way a person shows a Bot how by
# hand (the Recorder). Named after the settings app like an app action, so it stayed behind the search
# with the rest of OpenBot settings, and the model saw it only if it searched for it. FOUND IN THE
# END-TO-END TEST: asked to learn a task by watching the person, it never searched, and offered to
# watch in its own browser in 8 runs of 8. The built-in engine sends it on every step too
# (`SETTINGS_IN_FRONT` in the server's tool-search.ts).
HOW_DO_I = "mcp__openbot-settings__how_do_i"


def loaded_upfront(input_data):
    """The tools Claude Code is to hold from the start of the session instead of finding them.

    Claude Code defers every MCP tool behind `ToolSearch`, OpenBot's own included, so a Bot searched
    before it could remember a fact or draw a chart, and searched again on a follow-up for the very
    app action it had just used. Loaded upfront:
    - OpenBot's own tools, the ones not named after an app (`mcp__<app>__<ACTION>`): a Bot's memory,
      its routines, its questions to the person, its computer and the components it draws. Few, and
      used on most turns.
    - Every tool this conversation has already called: what a follow-up is most likely to need.
    - Every tool OpenBot's own search found in this conversation (`found`).
    - OpenBot's screen guide, `how_do_i` (`HOW_DO_I`).

    An app's other actions, the hundreds, stay behind the search, and so do OpenBot settings' other
    tools.
    """
    names = {tool.name for tool in input_data.tools or []}
    called = {
        call.function.name
        for message in input_data.messages or []
        if getattr(message, "role", None) == "assistant"
        for call in getattr(message, "tool_calls", None) or []
    }
    return {
        name
        for name in names
        if not name.startswith("mcp__")
        or name == HOW_DO_I
        or name in called
        or name in found(input_data)
    }


# The first line of every answer OpenBot's `search_tools` gives, naming the tools it found.
TOOLS_FOUND_LINE = "Tools found:"


def found(input_data):
    """The tools OpenBot's own search found in this conversation, read from its answers' first line.

    The model was told it can call them from its next step; held behind Claude Code's ToolSearch, it
    had to search for each a second time first.
    """
    names = set()
    for message in input_data.messages or []:
        if getattr(message, "role", None) != "tool":
            continue
        content = getattr(message, "content", None)
        if not isinstance(content, str):
            continue
        # A replayed answer may arrive JSON-encoded once more.
        if content.startswith('"'):
            try:
                content = json.loads(content)
            except ValueError:
                continue
        first = content.split("\n", 1)[0]
        if first.startswith(TOOLS_FOUND_LINE):
            names.update(
                name.strip() for name in first[len(TOOLS_FOUND_LINE) :].split(",") if name.strip()
            )
    return names


def _loaded_upfront_in(server_config, names):
    """The `ag_ui` server with `ALWAYS_LOAD` set on the tools named, by their callable names.

    The SDK builds a tool's `_meta` from its annotations and has no field for this, so the server's
    own tool listing is wrapped and the flag added to what it lists. A server built some other way
    is left as it is, and every tool stays behind the search, as before.
    """
    server = server_config.get("instance")
    entry = server.get_request_handler("tools/list") if hasattr(server, "get_request_handler") else None
    if entry is None or not names:
        if names:
            logger.warning("Could not mark tools to load upfront; every tool stays behind ToolSearch.")
        return server_config
    listed = entry.handler

    async def listing(context, params):
        result = await listed(context, params)
        for tool in result.tools:
            if tool.name in names:
                tool.meta = {**(tool.meta or {}), ALWAYS_LOAD: True}
        return result

    server.add_request_handler("tools/list", entry.params_type, listing)
    return server_config

# How large a result of one of OpenBot's tools Claude Code keeps in the conversation, in characters.
#
# Claude Code keeps a tool result over 50,000 characters out of the conversation: it saves it to a
# file (`<config>/projects/<cwd>/<session>/tool-results/`) and shows the model a 2 KB preview and the
# path. Every OpenBot tool reaches this harness as an MCP tool, so a page of email, an app's tool
# list or a file the Bot read from its computer (up to 64,000 bytes) crossed it, and the turn's
# history then kept the preview in place of the result. Claude Code lets an MCP tool raise its own
# threshold, to at most 500,000, with `anthropic/maxResultSizeChars` (`ToolAnnotations` in the SDK).
# 100,000 is what Claude Code otherwise lets an MCP tool return (`MAX_MCP_OUTPUT_TOKENS`, 25,000
# tokens at the four characters a token it counts), so a result is never cut there and kept here.
# A replay holds no result longer than this either (`RESULT_CHARS` in `replay`).
INLINE_RESULT_CHARS = RESULT_CHARS

# How many times Claude Code retries a failed API request on its own (code.claude.com/docs/en/errors:
# `CLAUDE_CODE_MAX_RETRIES`, 10 by default, lowered "to surface failures faster in scripts").
#
# A delegated task's turn is retried by the server, which sorts the failure first and waits as long
# as the provider asked. Under that, Claude Code's own ten retries multiply the server's and spend
# the task's time before the server hears of the failure at all. So a run the server says it
# retries itself (`forwardedProps.openbotSendOnce`) starts its query with none, and the failure is
# handed back. Every other run keeps Claude Code's own retries.
MAX_RETRIES = "CLAUDE_CODE_MAX_RETRIES"


def sends_once(forwarded_props) -> bool:
    """Whether the server retries this run itself, and so wants each request sent once."""
    props = forwarded_props if isinstance(forwarded_props, dict) else {}
    return props.get("openbotSendOnce") is True


# Claude Code's switch for a model ID it does not know (code.claude.com/docs/en/env-vars).
#
# The Claude Code this harness ships (2.1.259, in claude-agent-sdk 0.2.152) predates Opus 5.5,
# Sonnet 5.5 and Haiku 5.5 (added in 2.1.280, 2.1.284 and 2.1.293), so it does not know the model
# OpenBot runs it on. Since 2.1.223 it holds a session on an unknown ID to the window it assumes for
# one, 200K tokens, and those models have 1M ("prompt is too long: … tokens > 1000000 maximum",
# measured on each). A Bot holding a few apps' tools and its instructions was near 200K before its
# first tool result came back, so the request after it was refused by Claude Code itself, without
# being sent: "Prompt is too long", on the first question of a conversation. Claude Code's own
# compaction could not help, because a replay is one first prompt and there is no earlier exchange
# to summarise (fixed upstream in 2.1.269). With this set, the provider's window decides.
UNKNOWN_MODEL_WINDOW = "CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT"

# How full Claude Code lets a query's context get before it compacts (code.claude.com/docs/en/
# model-config, "Set the auto-compact window"; it compacts about 33,000 short of it, 367,000 on a
# 400K window). Set on every run to the window of Claude Code's rule for the run's model
# (`room_rules.claude_code` in shared/model-call-policy.json, `claude_code_rule`), so the query
# compacts at the rule's compaction point: 367,000 on a native-1M Claude, Haiku 5.5 included, as
# Claude Code does by default ("Current models with a native 1M window compact near 400K tokens",
# read 12 Dec 2026), never at a per-model price cliff. The Claude Code this harness ships (2.1.259)
# does not know the 5.5 models' windows, so without it the window it would assume decides.
AUTO_COMPACT_WINDOW = "CLAUDE_CODE_AUTO_COMPACT_WINDOW"

# The largest message the SDK reads from Claude Code, in bytes (`ClaudeAgentOptions.max_buffer_size`).
#
# Claude Code reports each tool result to the SDK whole, as one JSON line, even one it saved to a file
# and showed the model only a preview of. The SDK's default is 1 MiB, and a web page larger than that
# ended the turn with "Failed to decode JSON: JSON message exceeded maximum buffer size of 1048576
# bytes" (measured live with a 1.19 MB page). Twice what the server inlines into one run
# (`MAX_INLINED_BYTES_PER_RUN`, 32 MiB), for the JSON escaping around it.
MESSAGE_BUFFER_BYTES = 64 * 1024 * 1024

# Claude Code's file-reading tool, given to a full Bot for its own saved tool results and nothing else.
READ_TOOL = "Read"

# Claude Code's search over the MCP tools a session holds, which loads a tool's definition when the
# model looks for it (code.claude.com/docs/en/mcp, "Scale with MCP tool search").
#
# Left out of `--tools`, Claude Code loads every MCP tool upfront (same page, "Configure tool
# search"), and every one of OpenBot's tools is an MCP tool here. A run carries up to 128 of a Bot's
# app tools (`MODEL_TOOL_LIMIT` in shared/model-tool-limit.ts), so a Bot holding a few apps sent all
# their definitions with every request: measured on the API with 128 real Composio tools and a 50 KB
# standing role, 133,798 input tokens for the first request of a conversation, and 27,932 with this
# tool offered. It runs nothing and reaches nothing outside the session: what it finds is a tool the
# run was already given, called through OpenBot as before.
TOOL_SEARCH = "ToolSearch"

# Claude Code's switch for that search (code.claude.com/docs/en/env-vars, `ENABLE_TOOL_SEARCH`).
#
# The Claude Code this harness ships (2.1.259) searches by default only when it talks to Anthropic's
# own API. With `ANTHROPIC_BASE_URL` set, a gateway or a proxy in front of the same API, it leaves
# the search off unless this is set, and loads every tool it holds upfront
# (code.claude.com/docs/en/mcp, "Tool search through a gateway": on by default behind one only from
# 2.1.304). Measured live on one task across three apps, through a proxy that passes every request
# on to Anthropic unchanged: each request carried 108 to 118 whole tool definitions and 109K to
# 150K input tokens, and `ToolSearch` was in none of them. Straight to Anthropic's API the same
# task carried 39 to 61 and 24K to 106K. A deployment behind a gateway is the proxy's shape.
# Set to `true`, the search is on wherever the model can use it. A gateway has to pass on
# the `defer_loading` field, `tool_reference` blocks and the `anthropic-beta` header for it; one
# that cannot is run with `ENABLE_TOOL_SEARCH=false` in this container's environment, which stands.
ENABLE_TOOL_SEARCH = "ENABLE_TOOL_SEARCH"

# What a full Bot is told `Read` is for. Its own description says it reads any file on "the local
# filesystem", and the person calls the computer's tool "Read file": asked to read a file on its
# computer, the Bot picked `Read`, was refused, and asked the person what to do.
READ_TOOL_NOTE = (
    "The Read tool opens only a tool result that was too large to show and was saved to a file, "
    "at the path the result names. For files on your computer, use your computer's tools."
)

# What the model is told when it calls a tool on the last step of a turn, which may call none.
ANSWER_NOW = (
    "No more tools can be used in this turn. Answer the person now with what you have, and say "
    "what is left undone."
)

# What a person is told when Claude Code never started, in place of the process error.
START_FAILED = (
    "This Bot couldn't start, so it didn't answer. Send your message again, and restart "
    "OpenBot if it keeps happening."
)


class ModelAuthenticationError(Exception):
    pass


def too_long(error):
    """Whether a refusal is the request being longer than the model's window.

    Claude Code says "Prompt is too long", and passes the API's own "prompt is too long: … tokens
    > … maximum" on when that is what it was told.
    """
    return isinstance(error, ModelRefusedError) and "prompt is too long" in str(error).lower()


def fitted_result(content):
    """A result the model endpoint can be shown whole: at most `INLINE_RESULT_CHARS`, saying so.

    Claude Code saves a longer one to a file and shows a preview and the path, and a Bot on the
    model endpoint holds no tool that can open it.
    """
    if not isinstance(content, str) or len(content) <= INLINE_RESULT_CHARS:
        return content
    return content[:INLINE_RESULT_CHARS] + cut_note(len(content) - INLINE_RESULT_CHARS)


class ModelRefusedError(Exception):
    """The model provider answered the run with an error, in Claude Code's words for it.

    Claude Code answers a failed request (out of credit, a rate limit, a plan's limit, an unknown
    model, a prompt too long, the API down, a dropped connection) with an assistant message of its
    own, marked with `error`. Streamed as one, it read as the Bot's answer: "API Error: Request
    rejected (429) · This request would exceed the rate limit …", and the turn finished as if it had
    worked. It ends the run as a RUN_ERROR instead, coded `OPENBOT_MODEL_REFUSED`, and the server says
    it in words.

    `category` is Claude Code's own name for what went wrong (`error_category`), sent on the
    RUN_ERROR as `metadata.errorCategory`. Only "refusal" says the model declined to answer; the
    others say why the request failed. The code stays the one every server reads, so a server that
    predates the category still places the words as it did.
    """

    def __init__(self, text, category=None):
        super().__init__(text)
        self.category = category


# What Claude Code calls an error on its message: `AssistantMessageError` in claude-agent-sdk
# 0.2.152 ("authentication_failed", "billing_error", "rate_limit", "invalid_request",
# "server_error", "unknown"), and the few more its CLI writes ("model_not_found", "account_on_hold",
# "oauth_org_not_allowed"). A name, never words: anything else is sent as "unknown".
CATEGORY = re.compile(r"^[a-z][a-z_]{0,39}$")


def error_category(message):
    """Claude Code's category for a failed message, or "refusal" when the model declined.

    Claude declining to answer is the one real refusal. Claude Code marks it `invalid_request`,
    the same as a malformed request, and tells them apart only by the message's stop reason.
    """
    if getattr(message, "stop_reason", None) == "refusal":
        return "refusal"
    error = message.error
    return error if isinstance(error, str) and CATEGORY.match(error) else "unknown"


class ModelUnreachableError(Exception):
    """Nothing answered at the model's address: the connection was refused, the host doesn't
    exist, or nothing answered in time. No provider said anything, so it is not a refusal.

    FOUND ON OPENBOT DESKTOP: a base URL with nothing listening at it. Claude Code says so in its
    own words, which went on as a refusal, and the person read that the provider "turned down the
    request". It ends the run coded `OPENBOT_MODEL_UNREACHABLE`, and the server puts the step that
    fits its edition in place of the second sentence.
    """


# Claude Code's own account of a request that never reached the API, as 2.1.259 (claude-agent-sdk
# 0.2.152) writes it: "API Error: " and then "Connection refused — a firewall or proxy may be blocking
# it (ConnectionRefused)", "Can't reach the API server — check your internet or DNS (ENOTFOUND)",
# "No internet route — …", "Unable to connect to API (…)" or "Request timed out. …". Not a dropped
# connection ("Connection dropped"), which reached the API, and not a certificate or a proxy the
# person has to fix ("Unable to connect to API: SSL …", "Couldn't connect through your proxy").
UNREACHED = re.compile(
    r"^API Error: (?:Connection refused\b|Can't reach the API server\b|No internet route\b"
    r"|Unable to connect to API\b(?!:)|Request timed out\b)"
)


def model_address():
    """Where Claude Code reaches the model, as host and port.

    Nothing else of the URL: a base URL can carry a user and password, and some gateways put a key
    in the path. Claude Code reads `ANTHROPIC_BASE_URL` from this container's environment.
    """
    from urllib.parse import urlsplit

    base = (os.environ.get("ANTHROPIC_BASE_URL") or "").strip() or "https://api.anthropic.com"
    try:
        parts = urlsplit(base)
        host, port = parts.hostname, parts.port
    except ValueError:
        return None
    if not host:
        return None
    shown = f"[{host}]" if ":" in host else host
    return f"{shown}:{port}" if port else shown


def unreachable_message(address):
    """The same sentence agent-langgraph-agui ends its run with (`unreachable_message`)."""
    at = f" at {address}" if address else ""
    return (
        f"OpenBot couldn't reach the AI model{at}. "
        "Check that it's running and the address is right."
    )


def refusal_text(message):
    """What Claude Code said about a refusal, or a name for it when it said nothing."""
    text = " ".join(
        block.text for block in message.content if isinstance(block, TextBlock) and block.text
    ).strip()
    return text or f"The model provider refused the request ({message.error})."


def not_started(error):
    """Whether this is the SDK saying Claude Code's process was never started.

    The SDK raises `CLIConnectionError` from `connect` with these messages (subprocess_cli.py in
    0.2.152), and also once a running process goes away, which is not a start failure.
    """
    return isinstance(error, CLINotFoundError) or (
        isinstance(error, CLIConnectionError)
        and str(error).startswith(
            ("Failed to start Claude Code", "Working directory does not exist")
        )
    )


def run_model(forwarded_props):
    """The `(model, effort)` the server chose for this run, or `None` when it chose none.

    The server sends `openbotModel: {"model": ..., "reasoningEffort": ...}` on both of this
    harness's paths and strips any a browser supplied, so it is the deployment's decision. A value
    of another shape is ignored. An effort the SDK does not take is not sent, and no effort means
    the model's own default.
    """
    props = forwarded_props if isinstance(forwarded_props, dict) else {}
    choice = props.get("openbotModel")
    if not isinstance(choice, dict):
        return None
    model = choice.get("model")
    if not isinstance(model, str) or not model.strip():
        return None
    effort = choice.get("reasoningEffort")
    return model.strip(), effort if effort in SDK_EFFORTS else None


@dataclass
class _ClientBoundary:
    tool_ids: set[str]


@dataclass
class _ThreadLock:
    """The lock the runs of one thread take turns on, and how many runs hold or wait on it."""

    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    runs: int = 0


@dataclass
class _Turn:
    # Every tool the query holds, by the name it is offered by: what it started with and what
    # steps since added (`_add_tools`).
    tool_names: set[str]
    tools: dict = field(default_factory=dict)
    # The tools the step under way offered. On the model endpoint a call to any other is refused.
    step_tools: set[str] = field(default_factory=set)
    # The step under way may call no tool: the model is told to answer.
    answer_only: bool = False
    # The `ag_ui` MCP server the query holds, which a step adds tools to.
    server: object = None
    queue: asyncio.Queue = field(default_factory=asyncio.Queue)
    results: dict[str, asyncio.Future] = field(default_factory=dict)
    offered: set[str] = field(default_factory=set)
    ended: set[str] = field(default_factory=set)
    announced: set[str] = field(default_factory=set)
    delivered: set[str] = field(default_factory=set)
    task: asyncio.Task | None = None
    cancelled: bool = False
    authentication_failed: bool = False
    # Tool calls Claude Code reported as failed, and the result the turn streamed for each.
    failed: set[str] = field(default_factory=set)
    failed_results: dict[str, str] = field(default_factory=dict)
    # Client calls whose result Claude Code saved to a file, and the result the browser sent.
    saved_results: dict[str, str] = field(default_factory=dict)
    # Client calls Claude Code has actually run, and so is waiting on the browser for. See
    # `_hand_to_browser`.
    invoked: set[str] = field(default_factory=set)
    # The assistant message streaming now has ended, so every call in it has reached the browser.
    settled: bool = False
    # The model the server chose when this query started, or that it was switched to since.
    model: str | None = None
    # The newest run's input: the whole thread, with every result the browser has sent so far.
    latest: object = None
    # Calls on the model endpoint to a tool the step did not offer, which Claude Code answers
    # itself. See `_not_held`.
    not_held: set[str] = field(default_factory=set)
    # Each step's reasoning value this turn sent, by the step's message id (session.py).
    reasoning: dict[str, str] = field(default_factory=dict)
    # The Claude Code session the turn ended in, once it ended cleanly (session.py).
    session_id: str | None = None
    # The query's session store: the session the thread carried, and what the turn adds to it.
    transcript: object = None
    # Notes OpenBot added after the results a run brought (a reminder, a nudge to carry on), not
    # yet handed to the query. The next result goes back with them beside it (`client_result`).
    app_notes: list[str] = field(default_factory=list)

    def result(self, tool_id):
        if tool_id not in self.results:
            self.results[tool_id] = asyncio.get_running_loop().create_future()
        return self.results[tool_id]


@dataclass
class _OneReply:
    """Claude Code's recovery from a broken model stream, passed on as the one reply it is.

    Claude Code recovers a model stream that breaks partway (a server error, a lost connection, a
    stall) by itself, in the same query, and the SDK passes on everything it streamed on the way.
    Passed on as it came, the person saw the Bot answer twice:

    - The break came after the reply's text was whole. Claude Code keeps the text, closes the
      message with no stop reason, and asks the model to resume "directly from where it stops - no
      apology, no recap". The model had nothing left to say and said its answer again, in other
      words, as a second message under the first. The end of the broken message and the start of
      the next are held back, so upstream reads the two as one message, and the model's words in
      the second are not passed on. A call it makes there still is.
    - The break came inside the text. Claude Code drops the fragment and the model answers from the
      start: in a new streamed message, or, when no block of the broken one was whole, in one it
      fetches again without streaming and hands over while the broken one is still open. Upstream
      kept that answer under the fragment's id and then wrote the fragment over it, so the person
      was left with the fragment alone. The fragment has already streamed; it is left out of the
      history the turn ends with, which is what the conversation keeps, and the answer is passed on
      as a reply of its own.
    - The stream never started. Claude Code asks again without streaming and hands each block over
      whole, with no stream events. Upstream streams text only from those: it said the reply from
      the turn's result under one id and kept the message itself in the history under another, so
      the reply was drawn twice. A message fetched without streaming is passed on as the stream it
      would have been, its text and calls one message as they are when streamed, ended at its call
      so the client-tool hand-over (`_hand_to_browser`) is not left waiting on it.

    A streamed message with a tool call in it is passed on as it came: the hand-over reads its
    boundaries.
    """

    # The assistant message streaming now: open, its API id, its blocks by index, whether it calls
    # a tool, and whether its last word was a stop with no reason, which is how Claude Code ends a
    # broken one.
    open: bool = False
    stream: str | None = None
    blocks: dict = field(default_factory=dict)
    calls: bool = False
    cut: bool = False
    # Text in it that Claude Code has handed over whole, and text that has streamed and not yet.
    whole: bool = False
    partial: bool = False
    # The reply was whole when its stream broke: the message's end and the next one's start are
    # held back, and the next one is the model saying it again.
    joining: bool = False
    restating: bool = False
    # The text message upstream has open, and the fragments left out of the turn's history.
    speaking: str | None = None
    dropped: set = field(default_factory=set)
    # A message fetched without streaming, being passed on as a stream: open, its API id, and the
    # index of its next block.
    replaying: bool = False
    replay_id: str | None = None
    replay_index: int = 0

    def feed(self, message):
        """What to hand upstream for one SDK message: it, nothing, or it with what it implies."""
        if getattr(message, "parent_tool_use_id", None):
            return [message]
        if isinstance(message, AssistantMessage) and not message.error:
            return self._assistant(message)
        if not isinstance(message, (StreamEvent, UserMessage, ResultMessage)):
            return [message]
        ended = self._end_replay()
        if isinstance(message, StreamEvent):
            return [*ended, *self._event(message)]
        return [*ended, message]

    def mend(self, event):
        """The AG-UI event to pass on for one upstream event."""
        if event.type == EventType.TEXT_MESSAGE_START:
            self.speaking = event.message_id
        if event.type == EventType.TEXT_MESSAGE_END:
            self.speaking = None
        if event.type == EventType.MESSAGES_SNAPSHOT and self.dropped:
            return event.model_copy(
                update={
                    "messages": [
                        message
                        for message in event.messages
                        if message.id not in self.dropped
                    ]
                }
            )
        return event

    def _event(self, message):
        event = message.event
        kind = event.get("type")
        if kind == "message_start":
            self.open, self.blocks, self.calls, self.cut = True, {}, False, False
            self.stream = (event.get("message") or {}).get("id")
            if self.joining:
                self.joining, self.restating = False, True
                return []
            self.restating = self.whole = self.partial = False
            return [message]
        if kind == "content_block_start":
            block = (event.get("content_block") or {}).get("type")
            self.blocks[event.get("index")] = block
            self.calls = self.calls or block == "tool_use"
            self.cut = False
        if kind in ("content_block_start", "content_block_delta", "content_block_stop"):
            if self.restating and self.blocks.get(event.get("index")) in (
                "text",
                "thinking",
                "redacted_thinking",
            ):
                return []
            if (event.get("delta") or {}).get("type") == "text_delta":
                self.partial = True
        if kind == "message_delta":
            self.cut = (event.get("delta") or {}).get("stop_reason") is None
        if kind == "message_stop":
            self.open = False
            if self.cut:
                return self._broke(message)
        return [message]

    def _broke(self, message):
        """The end of a message Claude Code closed with no stop reason: its stream broke, and Claude
        Code goes on with another request in the same query."""
        if self.calls:
            return [message]
        if self.restating or (self.whole and not self.partial):
            # Upstream keeps the message open, and reads the next one as more of it.
            self.open, self.joining = True, True
            return []
        self._drop_fragment()
        return [message]

    def _drop_fragment(self):
        """Leave the text that streamed in this message out of the turn's history, when Claude Code
        never had it whole: the model was not given it, and answers without it."""
        if self.partial and not self.whole and self.speaking:
            self.dropped.add(self.speaking)

    def _assistant(self, message):
        if self.replaying and message.message_id == self.replay_id:
            return self._unstreamed(message)
        # Claude Code names the API message each block came from; one not streamed has its own.
        unstreamed = bool(message.message_id) and message.message_id != self.stream
        if not self.open:
            return self._unstreamed(message) if unstreamed else [*self._end_replay(), message]
        if unstreamed and not self.calls:
            # Fetched again without streaming, while the broken message is still open.
            self._drop_fragment()
            self.open = False
            return [
                self._stream({"type": "message_stop"}),
                *self._unstreamed(message),
            ]
        if self.restating:
            kept = [
                block
                for block in message.content
                if not isinstance(block, (TextBlock, ThinkingBlock))
            ]
            if not kept:
                return []
            return [replace(message, content=kept)]
        if any(isinstance(block, TextBlock) for block in message.content):
            self.whole, self.partial = True, False
        return [message]

    def _unstreamed(self, message):
        """A message Claude Code fetched without streaming, passed on as the stream it would be.

        Claude Code hands such a message over a block at a time, each as its own AssistantMessage
        under the one API id, so blocks under the same id continue the message already open.
        """
        if not any(isinstance(block, (TextBlock, ToolUseBlock)) for block in message.content):
            return [message]
        events = []
        if not (self.replaying and message.message_id == self.replay_id):
            events = self._end_replay()
            events.append(
                self._stream(
                    {"type": "message_start", "message": {"role": "assistant", "content": []}}
                )
            )
            self.replaying, self.replay_id, self.replay_index = True, message.message_id, 0
        called = False
        for block in message.content:
            if isinstance(block, TextBlock):
                start = {"type": "text", "text": ""}
                delta = {"type": "text_delta", "text": block.text}
            elif isinstance(block, ToolUseBlock):
                start = {"type": "tool_use", "id": block.id, "name": block.name}
                delta = {
                    "type": "input_json_delta",
                    "partial_json": json.dumps(block.input),
                }
                called = True
            else:
                continue
            index = self.replay_index
            self.replay_index += 1
            events += [
                self._stream(
                    {"type": "content_block_start", "index": index, "content_block": start}
                ),
                self._stream(
                    {"type": "content_block_delta", "index": index, "delta": delta}
                ),
                self._stream({"type": "content_block_stop", "index": index}),
            ]
        # A call is the last block of its message, and Claude Code runs it now.
        return [*events, message, *(self._end_replay() if called else [])]

    def _end_replay(self):
        if not self.replaying:
            return []
        self.replaying = False
        return [self._stream({"type": "message_stop"})]

    @staticmethod
    def _stream(event):
        return StreamEvent(uuid="openbot-unstreamed", session_id="", event=event)


# The event ag-ui-claude-sdk 0.3 sends with every assistant message: its blocks whole, thinking and
# signatures included. Not passed on. Each step's thinking already reaches the caller once, in
# OpenBot's own format, on the message it belongs to (`REASONING_ENCRYPTED_VALUE`, session.py), and
# its words and calls as AG-UI events; this would send all of it again on every step, and the
# thinking in the clear.
RAW_ASSISTANT_CONTENT = "claude:assistant_content"

# CLAUDE CODE'S OWN RETRIES, SAID AS EVERY OPENBOT ENGINE SAYS THEM. Claude Code asks a failing model
# call again itself, and the gateway steps aside for it (`OWN_RETRIES`, run_model_proxy.py). Before
# each wait it sends `system/api_retry` with the attempt, the retries it allows and the wait
# (code.claude.com/docs/en/headless, "Handle API retries"), which ag-ui-claude-sdk passes on as a
# CUSTOM event named for it. The person's app reads OpenBot's one form (docs/agent-frameworks.md):
# `openbot.reconnecting` `{attempt, attempts, retryInMs}` before the wait, and `openbot.reconnected`
# once the answer starts. Said in that form here, in place of Claude Code's.
API_RETRY = "system:api_retry"
RECONNECTING = "openbot.reconnecting"
RECONNECTED = "openbot.reconnected"
# What shows the answer has started: its words, its thinking or a call.
_ANSWERING = ("TEXT_MESSAGE_", "TOOL_CALL_", "REASONING_", "THINKING_")


def retrying_said(value) -> CustomEvent | None:
    """Claude Code's `api_retry`, in OpenBot's form; None for one that says no attempt or wait."""
    data = value if isinstance(value, dict) else {}
    attempt, attempts, wait = (
        data.get("attempt"),
        data.get("max_retries"),
        data.get("retry_delay_ms"),
    )
    if not all(isinstance(number, (int, float)) for number in (attempt, attempts, wait)):
        return None
    return CustomEvent(
        type=EventType.CUSTOM,
        name=RECONNECTING,
        value={"attempt": int(attempt), "attempts": int(attempts), "retryInMs": int(wait)},
    )


def answering(event) -> bool:
    kind = getattr(event.type, "value", str(event.type))
    return any(kind.startswith(prefix) for prefix in _ANSWERING)

# What one of OpenBot's tools answers inside Claude Code before the client's real result replaces it.
FORWARDED_TO_CLIENT = "Tool call forwarded to client"


def _forwarded_to_client(name, args):
    """The MCP tool's own answer: a placeholder the PostToolUse hook replaces with the real result.

    Upstream (0.3) can await the client's result inside the tool itself, but it hands the resolver
    only the tool's name and arguments, which can't tell two parallel calls of one tool apart. The
    hook is given the call's own id (`client_result` in `build_options`), so the real result is
    matched there, as before.
    """
    return FORWARDED_TO_CLIENT


def _results_kept_inline(input_data):
    """The `ag_ui` MCP server upstream builds, with each tool's results kept in the conversation up
    to `INLINE_RESULT_CHARS`.

    Upstream builds it from this run's tools and, when the run carries state, its state tool, with
    no annotations. The SDK reads a tool's annotations when it builds the server, so it is built
    again rather than amended.
    """
    tools = []
    for tool in input_data.tools or []:
        try:
            converted = convert_agui_tool_to_claude_sdk(tool, _forwarded_to_client)
        except Exception as error:  # Upstream leaves out a tool it cannot convert, and so does this.
            logger.warning("Failed to convert tool: %s", error)
            continue
        # Named to fit the provider's limit once Claude Code puts its prefix on (`callable_name`).
        tools.append(replace(converted, name=callable_name(converted.name)))
    if input_data.state is not None:
        tools.append(create_state_management_tool())
    return _loaded_upfront_in(
        create_sdk_mcp_server(
            "ag_ui",
            "1.0.0",
            tools=[
                replace(tool, annotations=ToolAnnotations(maxResultSizeChars=INLINE_RESULT_CHARS))
                for tool in tools
            ],
        ),
        {callable_name(name) for name in loaded_upfront(input_data)},
    )


def saved_to_a_file(content):
    """Whether a tool result is Claude Code's notice that it saved the result to a file.

    Claude Code 2.1 words it two ways: `<persisted-output>` ... "Full output saved to: <path>" for a
    result over its size threshold, and "Error: result (...) exceeds maximum allowed tokens. Output
    has been saved to <path>" for an MCP result over `MAX_MCP_OUTPUT_TOKENS`.
    """
    return (
        isinstance(content, str)
        and "/tool-results/" in content
        and ("<persisted-output>" in content or "Output has been saved to" in content)
    )


def saved_results_folder(hook_input):
    """Where Claude Code saves this session's large tool results.

    `<config>/projects/<cwd>/<session>/tool-results`, beside the session's transcript at
    `<config>/projects/<cwd>/<session>.jsonl`; the hook is told both.
    """
    transcript = hook_input.get("transcript_path")
    session = hook_input.get("session_id")
    if not isinstance(transcript, str) or not transcript or not isinstance(session, str) or not session:
        return None
    return os.path.join(os.path.dirname(transcript), session, "tool-results")


async def own_tool_results_only(input_data, tool_use_id, context):
    """Let `Read` open a tool result Claude Code saved for this session, and nothing else.

    A full Bot is given no built-in tools (see `build_options`): its files and commands are on its
    own computer, under OpenBot's policy. Claude Code saves a tool result larger than its threshold
    to a file and tells the model to read it, and the model had nothing that could. `Read` is the
    tool Claude Code expects it to use, and this hook keeps it to this session's own saved results:
    any other path, in this container or anywhere else, is refused.
    """
    if input_data.get("tool_name") != READ_TOOL:
        return {}
    folder = saved_results_folder(input_data)
    path = (input_data.get("tool_input") or {}).get("file_path")
    if folder and isinstance(path, str) and path:
        folder = os.path.realpath(folder)
        target = os.path.realpath(path)
        if target != folder and os.path.commonpath([folder, target]) == folder:
            return {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "allow",
                }
            }
    return {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": "Read only opens a tool result that was saved to a file in "
            "this conversation. For this file, use your computer's tools instead.",
        }
    }


def _with_instructions(system_prompt, instructions):
    """The server's instructions first, then whatever the adapter already put there."""
    if isinstance(system_prompt, dict):  # A preset keeps its own prompt; add to its append.
        append = system_prompt.get("append")
        return {
            **system_prompt,
            "append": f"{instructions}\n\n{append}" if append else instructions,
        }
    return f"{instructions}\n\n{system_prompt}" if system_prompt else instructions


class OpenBotClaudeAgentAdapter(ClaudeAgentAdapter):
    def __init__(self, *args, model_only=False, **kwargs):
        super().__init__(*args, **kwargs)
        self._model_only = model_only
        self._turns: dict[str, _Turn] = {}
        self._segment_locks: dict[str, _ThreadLock] = {}
        # The Claude Code session each thread's last turn ended in, for its next turn (session.py).
        self._sessions = Sessions()

    def build_options(self, input_data=None, thread_id=None):
        # Read before the model endpoint drops its forwarded props: the server's choice of model
        # is the one prop it honours. Every query is built here, so a choice changed between runs
        # starts the next query on it.
        chosen = run_model(input_data.forwarded_props) if input_data else None
        once = sends_once(input_data.forwarded_props) if input_data else False
        if self._model_only and input_data:
            # The model endpoint accepts prompts and caller-owned tools, never SDK
            # configuration or an ungoverned state-management tool.
            input_data = input_data.model_copy(
                update={"state": None, "forwarded_props": {}}
            )
        # Nor does a full Bot take any. The server passes a run's forwarded props on as the browser
        # sent them, less its own `openbot*` keys (read above), and upstream applies a list of them
        # to Claude Code: `resume` and `fork_session` load another saved conversation, `model` and
        # `fallback_model` pick a model the organization never allowed, and `betas`, `max_turns`,
        # `max_budget_usd` and `output_format` change how it runs. None is the server's to send.
        options = super().build_options(
            input_data.model_copy(update={"forwarded_props": {}}) if input_data else None,
            thread_id,
        )
        if chosen:
            options.model, options.effort = chosen
        # On the gateway, the query's calls come back through this harness with the newest run
        # token of its thread. See run_model_proxy.py.
        options.env = {
            **(options.env or {}),
            UNKNOWN_MODEL_WINDOW: "1",
            # A query that sends each call once leaves the retries to the gateway.
            **query_environment(thread_id, owns_retries=not once),
        }
        if once:
            options.env[MAX_RETRIES] = "0"
        # A query keeps a turn's results inside Claude Code, so only its own compaction bounds the
        # steps after the replay: at the compaction point of Claude Code's rule for the model.
        forwarded = (
            input_data.forwarded_props
            if input_data and isinstance(input_data.forwarded_props, dict)
            else {}
        )
        options.env[AUTO_COMPACT_WINDOW] = str(
            claude_code_rule(
                chosen[0] if chosen else run_model_id({}),
                forwarded.get(CONTEXT_WINDOW_PROP),
            ).window
        )
        options.max_buffer_size = MESSAGE_BUFFER_BYTES
        if not self._model_only and input_data:
            # The model endpoint gets its instructions in context. A full Bot gets its standing
            # role only as a system message, which a user prompt cannot carry.
            instructions = system_instructions(input_data.messages)
            if instructions:
                options.system_prompt = _with_instructions(
                    options.system_prompt, instructions
                )
        tool_names = {tool.name for tool in input_data.tools} if input_data else set()
        # Upstream allows each `ag_ui` tool by name, and the SDK passes the list to Claude Code as
        # one `--allowedTools` argument, so it grew with every tool a Bot holds. A Bot offered all
        # of HubSpot, Notion and Calendar is offered hundreds. The `ag_ui` server holds exactly this
        # run's tools (and the state tool), so one rule for the server allows the same set.
        options.allowed_tools = [
            rule
            for rule in options.allowed_tools
            if not rule.startswith(AG_UI_TOOL_PREFIX)
        ]
        if "ag_ui" in (options.mcp_servers or {}):
            options.allowed_tools.append(AG_UI_TOOLS)
            options.mcp_servers = {
                **options.mcp_servers,
                "ag_ui": _results_kept_inline(input_data),
            }
            # The server this query holds, which a later step adds tools to (`_add_tools`).
            building = self._turns.get(thread_id)
            if building is not None:
                building.server = options.mcp_servers["ag_ui"].get("instance")

        def held():
            """The tools the query holds: what it started with, and any a step added since."""
            turn = self._turns.get(thread_id)
            return turn.tool_names if turn is not None else tool_names

        async def client_result(input_data, tool_use_id, context):
            turn = self._turns.get(thread_id)
            name = input_data.get("tool_name", "").removeprefix(AG_UI_TOOL_PREFIX)
            holding = held()
            if offered_names(holding).get(name, name) not in holding:
                return {}
            if turn is None or turn.cancelled:
                raise asyncio.CancelledError("The client tool query was cancelled")
            if not tool_use_id:
                raise RuntimeError("Claude did not identify the pending client tool")
            # Claude Code ran it, so the browser has a call to answer. See `_hand_to_browser`.
            turn.invoked.add(tool_use_id)
            self._hand_to_browser(turn)
            # The hook can arrive before the event consumer has seen TOOL_CALL_START.
            # Both paths use the SDK ID; names/arguments cannot disambiguate parallel calls.
            content = await turn.result(tool_use_id)
            if self._model_only:
                content = fitted_result(content)
            output = {
                "hookEventName": "PostToolUse",
                # At PostToolUse the CLI has removed the MCP response
                # envelope. Replacement is tool_result.content itself.
                "updatedMCPToolOutput": [{"type": "text", "text": content}],
            }
            # OpenBot's notes since the last step go beside the result, never inside it: Claude
            # Code wraps a hook's `additionalContext` in a system reminder "next to the tool
            # result" (https://code.claude.com/docs/en/hooks). The result's bytes stay the
            # browser's.
            notes, turn.app_notes = turn.app_notes, []
            if notes:
                output["additionalContext"] = "\n\n".join(notes)
            return {"hookSpecificOutput": output}

        options.hooks = {
            **(options.hooks or {}),
            "PostToolUse": [
                *(options.hooks or {}).get("PostToolUse", []),
                HookMatcher(
                    matcher="mcp__ag_ui__.*",
                    hooks=[client_result],
                    timeout=(self._query_timeout_seconds or 300) + 10,
                ),
            ],
        }
        if self._model_only:
            # No Bash, Read, Edit or any other of Claude Code's own tools. Only `ToolSearch`, which
            # finds and loads the definition of a tool the step already offers, as on a full Bot
            # (see `TOOL_SEARCH`): without it every app tool a step offers went with every request
            # in full, 133,798 tokens up front against 27,932 in the measurement there.
            options.tools = [TOOL_SEARCH]
            if not (os.environ.get(ENABLE_TOOL_SEARCH) or "").strip():
                options.env[ENABLE_TOOL_SEARCH] = "true"
            options.setting_sources = []
            options.strict_mcp_config = True
            options.permission_mode = "dontAsk"
            options.allowed_tools = [AG_UI_TOOLS, TOOL_SEARCH] if tool_names else [TOOL_SEARCH]
            options.mcp_servers = {
                name: server
                for name, server in options.mcp_servers.items()
                if name == "ag_ui"
            }

            async def only_offered(input_data, tool_use_id, context):
                """Only a tool the step under way offers, and the search that loads one."""
                turn = self._turns.get(thread_id)
                step = turn.step_tools if turn is not None else tool_names
                name = input_data.get("tool_name")
                if name == TOOL_SEARCH and not (turn is not None and turn.answer_only):
                    return {}
                if name in {f"{AG_UI_TOOL_PREFIX}{callable_name(offered)}" for offered in step}:
                    return {}
                return {
                    "hookSpecificOutput": {
                        "hookEventName": "PreToolUse",
                        "permissionDecision": "deny",
                        "permissionDecisionReason": ANSWER_NOW
                        if turn is not None and turn.answer_only
                        else "Built-in Bots may only call tools supplied by the OpenBot server.",
                    }
                }

            options.hooks["PreToolUse"] = [HookMatcher(hooks=[only_offered])]
        else:
            # A full Bot acts through what OpenBot grants it: its computer, its apps, web search,
            # Routines and `run_subagent`, each under the deployment's policy and audit trail.
            # Claude Code's own versions (WebSearch, Bash, Read, CronCreate, Agent, RemoteTrigger
            # and the rest) run in this container instead, ungoverned and unapproved. Left in
            # view, Claude reached for its own WebSearch, was refused, and told the person to
            # grant it. No built-ins, as on the model endpoint; OpenBot's tools still load.
            #
            # Except `Read`, held to the tool results Claude Code saves to a file for this session
            # (`own_tool_results_only`), which is the tool Claude Code tells the model to open one
            # with: a result over `INLINE_RESULT_CHARS`. With no `Read`, the Bot tried its
            # computer's `Read file` on the path, which OpenBot refused for a path outside the Bot's
            # workspace, then `grep` on its computer, a different machine, and lost the result.
            #
            # And `ToolSearch`, which only finds and loads the definitions of the tools this run
            # already holds (see `TOOL_SEARCH`).
            options.tools = [READ_TOOL, TOOL_SEARCH]
            # On behind a gateway too, unless whoever runs this container chose otherwise. The SDK
            # lays `options.env` over the container's own environment, so theirs is read here.
            if not (os.environ.get(ENABLE_TOOL_SEARCH) or "").strip():
                options.env[ENABLE_TOOL_SEARCH] = "true"
            # After the Bot's own instructions, which come first.
            prompt = options.system_prompt
            options.system_prompt = (
                f"{prompt}\n\n{READ_TOOL_NOTE}"
                if isinstance(prompt, str) and prompt
                else _with_instructions(prompt, READ_TOOL_NOTE)
            )
            options.hooks["PreToolUse"] = [
                *options.hooks.get("PreToolUse", []),
                HookMatcher(matcher=READ_TOOL, hooks=[own_tool_results_only]),
            ]
        return options

    async def _run_query(self, input_data, fit_results=False):
        # Never upstream `run`: it sends only the newest message to a worker that remembers the
        # rest, so a restart or an idle eviction forgets the thread. See `replay`.
        async for event in run_replayed_query(self, input_data, fit_results=fit_results):
            yield event

    async def _stream_claude_sdk(
        self, message_stream, thread_id, run_id, input_data, frontend_tool_names
    ):
        # Claude Code's own recovery from a broken model stream, passed on as one reply. See
        # `_OneReply`.
        reply = _OneReply()
        # A progress update the model wrote as a thinking block, a status line on AG-UI reasoning. See progress.py.
        progress = ProgressLines(lambda: getattr(self._turns.get(thread_id), "model", None))
        # Each step's content as Claude answered it, thinking first, for the step's message
        # (session.py), on a route that carries Claude's thinking back.
        family = thinking_family(getattr(self._turns.get(thread_id), "model", None))
        steps = StepContent()
        # The AG-UI message the step streaming now is: the id upstream gives its words or its calls.
        step = {"message": None}

        async def repaired():
            async for sent in message_stream:
                steps.feed(sent)
                for shown in progress.feed(sent):
                    for message in reply.feed(shown):
                        yield message

        # Preserve upstream text, reasoning, state, tool and snapshot translation,
        # but do not abandon the SDK stream when a client tool is emitted.
        async def messages():
            streaming = False
            async for message in repaired():
                if (
                    isinstance(message, AssistantMessage)
                    and message.error == "authentication_failed"
                ):
                    turn = self._turns.get(thread_id)
                    if turn:
                        turn.authentication_failed = True
                    # Claude Code's own words stay here, in the log: the sentence below replaces them.
                    logger.warning(
                        "The model provider refused the credential: %s", refusal_text(message)
                    )
                    raise ModelAuthenticationError(
                        "Sign in to your model provider again."
                    )
                if (
                    isinstance(message, AssistantMessage)
                    and message.error
                    and UNREACHED.match(refusal_text(message))
                ):
                    # Claude Code's own words stay here, in the log: the sentence replaces them.
                    logger.warning("The model couldn't be reached: %s", refusal_text(message))
                    raise ModelUnreachableError(unreachable_message(model_address()))
                if isinstance(message, AssistantMessage) and message.error:
                    category = error_category(message)
                    if category == "refusal":
                        logger.warning("The model declined to answer: %s", refusal_text(message))
                    else:
                        logger.warning(
                            "The model request failed (%s): %s", category, refusal_text(message)
                        )
                    raise ModelRefusedError(refusal_text(message), category)
                if (
                    isinstance(message, StreamEvent)
                    and message.event.get("type") == "message_start"
                ):
                    streaming = True
                    turn = self._turns.get(thread_id)
                    if turn:
                        turn.settled = False
                if (
                    isinstance(message, ResultMessage)
                    and not message.is_error
                    and self._turns.get(thread_id) is not None
                ):
                    # The turn ended cleanly in this session; the next turn may go on in it.
                    self._turns[thread_id].session_id = message.session_id
                if isinstance(message, UserMessage) and isinstance(message.content, list):
                    turn = self._turns.get(thread_id)
                    for block in message.content:
                        if not turn or not isinstance(block, ToolResultBlock):
                            continue
                        if block.is_error:
                            turn.failed.add(block.tool_use_id)
                        self._answered_without_browser(turn, block.tool_use_id)
                yield message
                complete = isinstance(message, AssistantMessage) and not streaming
                if (
                    isinstance(message, StreamEvent)
                    and message.event.get("type") == "message_stop"
                ):
                    streaming = False
                    complete = True
                if complete:
                    turn = self._turns[thread_id]
                    turn.settled = True
                    # The step's reasoning, on its message, once the message exists and before the
                    # run can end on the step's calls (`_hand_to_browser`). Only on a message the
                    # caller holds: one with words or a call.
                    value = steps.take(family)
                    if value and step["message"]:
                        turn.reasoning[step["message"]] = value
                        await turn.queue.put(
                            ReasoningEncryptedValueEvent(
                                type=EventType.REASONING_ENCRYPTED_VALUE,
                                subtype="message",
                                entity_id=step["message"],
                                encrypted_value=value,
                            )
                        )
                    step["message"] = None
                    self._hand_to_browser(turn)

        # Whether Claude Code is waiting to ask its model again (`API_RETRY`).
        retrying = False
        async for event in super()._stream_claude_sdk(
            messages(), thread_id, run_id, input_data, set()
        ):
            if event.type == EventType.CUSTOM and event.name == RAW_ASSISTANT_CONTENT:
                continue
            if event.type == EventType.CUSTOM and event.name == API_RETRY:
                said = retrying_said(event.value)
                if said is not None:
                    retrying = True
                    yield said
                continue
            if retrying and answering(event):
                retrying = False
                yield CustomEvent(type=EventType.CUSTOM, name=RECONNECTED, value={})
            if step["message"] is None:
                if event.type == EventType.TEXT_MESSAGE_START:
                    step["message"] = event.message_id
                elif event.type == EventType.TOOL_CALL_START and event.parent_message_id:
                    step["message"] = event.parent_message_id
            yield reply.mend(event)

    @staticmethod
    def _hand_to_browser(turn):
        """End this run on the client calls the browser has to answer, once there is one.

        The run ends here and the browser runs the calls, then sends their results in a run of its
        own, which picks the query up again (`run`). Two things have to be true first. The message
        that asked for them has ended, so the browser has every call in it whole. And Claude Code
        has run at least one of them: it can refuse a call itself before running it, for input it
        can't parse, and then nothing waits on the browser. Handed over anyway, the browser had
        nothing to run (the call already had Claude Code's error as its result), sent no run back,
        and the model's own answer to the refusal, a retry or the answer in words, stayed here
        unsent. The person saw the turn stop.

        Claude Code may run a message's calls one at a time, each waiting on the browser before the
        next, so the first one run hands over every call of the message still open.
        """
        ready = turn.ended - turn.announced
        if not turn.settled or not ready & turn.invoked:
            return
        turn.announced.update(ready)
        turn.queue.put_nowait(_ClientBoundary(ready))

    @staticmethod
    def _answered_without_browser(turn, tool_id):
        """Forget a client call Claude Code answered itself before it was handed to the browser.

        Only a refusal does that: a call Claude Code runs is answered with the browser's result,
        after it was handed over. The refused call is no longer waited on, so the run goes on with
        whatever the model does next.
        """
        if tool_id not in turn.offered or tool_id in turn.announced:
            return
        turn.offered.discard(tool_id)
        turn.ended.discard(tool_id)
        pending = turn.results.pop(tool_id, None)
        if pending is not None and not pending.done():
            pending.cancel()

    @staticmethod
    def _keep_saved_results(event, turn):
        """The history at the end of a turn, with a result Claude Code saved to a file in it whole.

        A result over its threshold reaches the model as a preview and a path in this container
        (see `INLINE_RESULT_CHARS`), and that notice is what the turn streamed as the call's result
        and kept in the history it ended with. Every later turn is a new query, in a session of its
        own, so the Bot was left with a path to another session's file and none of the result. For
        a call the browser answered, the browser's own result is put back: the history keeps the
        result, and the replay fits it to its budget like any other.
        """
        if event.type == EventType.TOOL_CALL_RESULT and saved_to_a_file(event.content):
            pending = turn.results.get(event.tool_call_id)
            if pending is None or not pending.done() or pending.cancelled():
                return event
            turn.saved_results[event.tool_call_id] = pending.result()
            turn.failed.discard(event.tool_call_id)
            return event.model_copy(update={"content": pending.result()})
        if event.type != EventType.MESSAGES_SNAPSHOT or not turn.saved_results:
            return event
        return event.model_copy(
            update={
                "messages": [
                    message.model_copy(update={"content": turn.saved_results[message.tool_call_id]})
                    if getattr(message, "role", None) == "tool"
                    and getattr(message, "tool_call_id", None) in turn.saved_results
                    else message
                    for message in event.messages
                ]
            }
        )

    @staticmethod
    def _keep_failures(event, turn):
        """The history at the end of a turn, with each failed call as the turn streamed it.

        AG-UI has no field for a failed tool result, so ag-ui-claude-sdk marks one in the
        TOOL_CALL_RESULT it streams, as `{"error": true, "content": "..."}`. The MESSAGES_SNAPSHOT
        it sends when the turn ends is built from the bare result, which drops the mark, and that
        snapshot is the history a reloaded conversation draws. A refused write or a blocked
        command then read as having worked. Each failed call's snapshot entry is given the result
        it streamed, so the two say the same thing.
        """
        if event.type == EventType.TOOL_CALL_RESULT and event.tool_call_id in turn.failed:
            turn.failed_results[event.tool_call_id] = event.content
            return event
        if event.type != EventType.MESSAGES_SNAPSHOT or not turn.failed_results:
            return event
        return event.model_copy(
            update={
                "messages": [
                    message.model_copy(update={"content": turn.failed_results[message.tool_call_id]})
                    if getattr(message, "role", None) == "tool"
                    and getattr(message, "tool_call_id", None) in turn.failed_results
                    else message
                    for message in event.messages
                ]
            }
        )

    @staticmethod
    def _keep_reasoning(event, turn):
        """The history at the end of a turn, with each step's reasoning on its message.

        The MESSAGES_SNAPSHOT upstream ends a turn with restates the turn's messages whole, built
        from their words and calls, and a caller replaces its thread with it: the value each step
        sent was gone from the thread the next run is built from. AG-UI: a snapshot that restates a
        message restates its encrypted value.
        """
        if event.type != EventType.MESSAGES_SNAPSHOT or not turn.reasoning:
            return event
        return event.model_copy(
            update={
                "messages": [
                    message.model_copy(update={"encrypted_value": turn.reasoning[message.id]})
                    if getattr(message, "role", None) == "assistant" and message.id in turn.reasoning
                    else message
                    for message in event.messages
                ]
            }
        )

    async def _pump(self, input_data, turn):
        try:
            try:
                await self._pump_query(input_data, turn)
            except ModelRefusedError as error:
                if not too_long(error) or turn.cancelled:
                    raise
                # Over the model's window. Once more, as a fresh query from the whole thread so
                # far with every tool result cut to its start, this turn's included (`fit_results`
                # in `replay`). Each cut result says how to ask for the rest. Refused again, the
                # person is told, in the server's words for it.
                logger.warning("The model refused the turn as too long; replaying it fitted: %s", error)
                await self._pump_query(turn.latest or input_data, turn, fit_results=True)
        except Exception as error:
            if not_started(error):
                # Claude Code never ran, so this sentence is all the conversation will show. The
                # process error ("[Errno 7] Argument list too long") is for the log.
                logger.error("Claude Code did not start: %s", error)
                await turn.queue.put(
                    RunErrorEvent(message=START_FAILED, code="OPENBOT_HARNESS_START_FAILED")
                )
                return
            category = error.category if isinstance(error, ModelRefusedError) else None
            await self._carry_after_error(input_data, turn)
            await turn.queue.put(
                RunErrorEvent(
                    message=str(error),
                    # Claude Code's own category, which the server tells the person by.
                    metadata={"errorCategory": category} if category else None,
                    code="OPENBOT_MODEL_AUTH_REQUIRED"
                    if isinstance(error, ModelAuthenticationError)
                    else "OPENBOT_MODEL_REFUSED"
                    if isinstance(error, ModelRefusedError)
                    else "OPENBOT_MODEL_UNREACHABLE"
                    if isinstance(error, ModelUnreachableError)
                    else None,
                )
            )
        finally:
            # Cancellation/timeout must never substitute a made-up successful result.
            # Upstream reports a query timeout without stopping its SDK worker.
            # Stop the CLI before cancelling hooks, which otherwise leave that
            # separate process waiting for a callback response that will never arrive.
            stop_worker = not turn.cancelled and any(
                not result.done() for result in turn.results.values()
            )
            if stop_worker:
                turn.cancelled = True
                await super().interrupt(input_data.thread_id)
            for result in turn.results.values():
                if not result.done():
                    result.cancel()
            if stop_worker:
                with suppress(asyncio.CancelledError):
                    await super().clear_session(input_data.thread_id)
            await turn.queue.put(None)

    async def _carry_after_error(self, input_data, turn):
        """Before a turn's error: what it added to the session, on the steps the caller holds, so
        the person's next message goes on in it whichever process takes it (session.py `failed`).
        The query has ended by now, and the SDK has written every entry to the store."""
        latest = turn.latest or input_data
        values, carried = self._sessions.failed(
            input_data.thread_id,
            turn.transcript,
            latest.messages,
            self._model_only,
            turn.reasoning,
            turn.model,
        )
        for message_id, value in values.items():
            turn.reasoning[message_id] = value
            await turn.queue.put(
                ReasoningEncryptedValueEvent(
                    type=EventType.REASONING_ENCRYPTED_VALUE,
                    subtype="message",
                    entity_id=message_id,
                    encrypted_value=value,
                )
            )
        if not carried:
            await turn.queue.put(self._not_carried())

    @staticmethod
    def _not_carried():
        """Said, not only logged: OpenBot counts it for the agents' alert."""
        return CustomEvent(type=EventType.CUSTOM, name=NOT_CARRIED_EVENT, value={"reason": "too_large"})

    @staticmethod
    def _named_as_offered(event, turn):
        """An event naming a call by the name it was offered by, not the one cut to fit Claude Code.

        Upstream names a call after the tool Claude Code called, `mcp__ag_ui__` taken off, which for a
        long name is the cut one (`callable_name`). The server answers a call by the name it offered,
        and the conversation keeps the history the turn ends with, so both are named back.
        """
        by_callable = offered_names(turn.tool_names)
        if not by_callable:
            return event
        if event.type == EventType.TOOL_CALL_START and event.tool_call_name in by_callable:
            return event.model_copy(
                update={"tool_call_name": by_callable[event.tool_call_name]}
            )
        if event.type != EventType.MESSAGES_SNAPSHOT:
            return event

        def named(call):
            name = call.function.name
            if name not in by_callable:
                return call
            return call.model_copy(
                update={"function": call.function.model_copy(update={"name": by_callable[name]})}
            )

        return event.model_copy(
            update={
                "messages": [
                    message.model_copy(
                        update={"tool_calls": [named(call) for call in message.tool_calls]}
                    )
                    if getattr(message, "role", None) == "assistant"
                    and getattr(message, "tool_calls", None)
                    else message
                    for message in event.messages
                ]
            }
        )

    def _not_held(self, event, turn):
        """Whether this event belongs to a call of a tool this step was not offered.

        On the model endpoint the query holds exactly the step's tools (see `run`). The model can
        still ask for one it does not hold: an app action it knows by name from the conversation, a
        tool an earlier step was offered, or one it guessed. Claude Code answers such a call itself,
        with "No such tool available", and the model carries on in the same query. Upstream streams
        the call as it starts, before Claude Code has looked at it, and the server ends a run that
        names a tool the step did not offer: FOUND IN DOGFOODING, a Bot asked to add HubSpot deals
        to a posted Slack update called `SLACK_UPDATES_A_SLACK_MESSAGE`, which it did not hold, and
        five minutes of work ended on an error. Nothing of such a call is passed on, so the server
        only ever hears of calls to tools it offered, and the person reads the model's answer.

        The same goes for a tool the query holds and this step did not offer (`_hold_step`), which
        the hook refuses, and for Claude Code's own tool search, which it answers itself.
        """
        if not self._model_only:
            return False
        if event.type == EventType.TOOL_CALL_START:
            if event.tool_call_name in turn.step_tools:
                return False
            turn.not_held.add(event.tool_call_id)
            if event.tool_call_name == TOOL_SEARCH:
                return True
            logger.warning(
                "Claude called a tool this step did not offer; Claude Code answers it: %s",
                event.tool_call_name,
            )
            return True
        return (
            event.type
            in (EventType.TOOL_CALL_ARGS, EventType.TOOL_CALL_END, EventType.TOOL_CALL_RESULT)
            and event.tool_call_id in turn.not_held
        )

    async def _pump_query(self, input_data, turn, fit_results=False):
        async for event in self._run_query(input_data, fit_results=fit_results):
            event = self._named_as_offered(event, turn)
            if self._not_held(event, turn):
                continue
            if event.type == EventType.RUN_ERROR and turn.authentication_failed:
                event = event.model_copy(
                    update={"code": "OPENBOT_MODEL_AUTH_REQUIRED"}
                )
            if (
                event.type == EventType.TOOL_CALL_START
                and event.tool_call_name in turn.tool_names
            ):
                turn.offered.add(event.tool_call_id)
                turn.result(event.tool_call_id)
            if (
                event.type == EventType.TOOL_CALL_END
                and event.tool_call_id in turn.offered
            ):
                turn.ended.add(event.tool_call_id)
            event = self._keep_failures(self._keep_saved_results(event, turn), turn)
            if event.type == EventType.MESSAGES_SNAPSHOT and turn.session_id:
                # What the turn added to the session it ended in goes out with its last messages,
                # with the thread this snapshot leaves, so whichever process takes the next turn
                # goes on in it (session.py).
                values, carried = self._sessions.ended(
                    input_data.thread_id,
                    turn.session_id,
                    turn.transcript,
                    event.messages,
                    self._model_only,
                    turn.reasoning,
                    turn.model,
                )
                turn.reasoning.update(values)
                if not carried:
                    await turn.queue.put(self._not_carried())
            await turn.queue.put(self._keep_reasoning(event, turn))

    async def run(self, input_data):
        # Instructions and data apart before anything reads the run. See `as_sent_to_model`.
        input_data = as_sent_to_model(input_data)
        thread_id = input_data.thread_id
        # A query this run carries on sends its calls with this run's token from now.
        refresh(thread_id)
        # The runs of one thread take turns. The lock is let go with the last run waiting on it:
        # kept, a harness held one for every conversation, subagent and routine run it had ever
        # answered. A query left waiting on the browser needs none; the run that answers it takes
        # a new one.
        lock = self._segment_locks.get(thread_id)
        if lock is None:
            lock = self._segment_locks[thread_id] = _ThreadLock()
        lock.runs += 1
        try:
            # Closed with this run, so a request that closes ends its query here and now (see the
            # end of `_run_segment`), not whenever the generator is collected.
            async with lock.lock, aclosing(self._run_segment(input_data)) as segment:
                async for event in segment:
                    yield event
        finally:
            lock.runs -= 1
            if not lock.runs and self._segment_locks.get(thread_id) is lock:
                del self._segment_locks[thread_id]

    async def _run_segment(self, input_data):
        thread_id, run_id = input_data.thread_id, input_data.run_id
        answer_only = (
            self._model_only
            and (input_data.forwarded_props or {}).get("openbotAnswerOnly") is True
        )
        turn = self._turns.get(thread_id)
        if turn is not None and turn.task.done():
            self._turns.pop(thread_id)
            turn = None
        if turn is not None and all(
            turn.result(tool_id).done() for tool_id in turn.delivered
        ):
            # Nothing it handed out is still waiting for a result, so this query can take no
            # more: it ran out of time while the browser or the person had the step, and is
            # still shutting down. A run only ever finds a live query between its client steps.
            await self.interrupt(thread_id)
            turn = None
        # A person who wrote after the pending call is answered by a fresh query from the whole
        # thread. The browser closes a call it will never finish (Stop, a reload, a tool it only
        # draws) with an "interrupted" result and sends the new message after it; resuming the
        # waiting query took only that result, so the Bot carried on as if nothing had been
        # said, and the turn's snapshot then dropped the person's words from the thread. A
        # continuation that carries only tool results resumes.
        # A note OpenBot added after the results (a reminder to say a line, a nudge to carry on) is
        # not the person speaking: the query resumes, and the note goes back beside the next
        # result, as Claude Code puts its own reminders beside a tool's result. Read as the person,
        # every reminder stopped the query and replayed the whole thread.
        # A note with no result for the query to take goes to a fresh query from the thread, as
        # before: there is nothing for it to go beside.
        trailing = _trailing_user_messages(input_data.messages or [])
        person_spoke = turn is not None and (
            any(is_person_message(message) for message in trailing)
            or (bool(trailing) and not self._pending_results(turn, input_data))
        )
        if person_spoke or (turn is not None and not await self._hold_step(turn, input_data)):
            await self.interrupt(thread_id)
            turn = None
        if turn is not None:
            turn.app_notes.extend(
                _app_note_words(message) for message in trailing if is_app_note(message)
            )
        if answer_only and turn is None:
            input_data = input_data.model_copy(update={"tools": []})

        yield RunStartedEvent(thread_id=thread_id, run_id=run_id)
        if turn is not None:
            incoming = self._pending_results(turn, input_data)
            if not incoming:
                yield RunErrorEvent(
                    message="This Claude query is waiting for its client tool result; no matching tool-use ID was supplied."
                )
                return
            await self._follow_model_choice(thread_id, turn, input_data)
            turn.latest = input_data
            for tool_id, content in incoming.items():
                turn.result(tool_id).set_result(content)
            # Parallel client tools may return in separate HTTP requests.
            if any(not turn.result(tool_id).done() for tool_id in turn.delivered):
                yield RunFinishedEvent(thread_id=thread_id, run_id=run_id)
                return
        else:
            # A tool result whose query is no longer running is answered by a fresh query that
            # replays the thread, the call and its result included, as a replaced model step is.
            # A query is bounded (`run_replayed_query`), and the person deciding a step OpenBot
            # asked them about routinely takes longer than that bound; a restart ends one too.
            # Refused, the run ended with an error nobody was shown and the Bot never answered
            # the person's decision.
            chosen = run_model(input_data.forwarded_props)
            turn = _Turn(
                tool_names={tool.name for tool in input_data.tools},
                tools={tool.name: tool for tool in input_data.tools},
                step_tools={tool.name for tool in input_data.tools},
                answer_only=answer_only,
                model=chosen[0] if chosen else None,
                latest=input_data,
            )
            self._turns[thread_id] = turn
            turn.task = asyncio.create_task(self._pump(input_data, turn))

        released = False
        try:
            while True:
                event = await turn.queue.get()
                if event is None:
                    raise RuntimeError(
                        "Claude query ended without a terminal event"
                    )
                if isinstance(event, _ClientBoundary):
                    turn.delivered.update(event.tool_ids)
                    released = True
                    yield RunFinishedEvent(thread_id=thread_id, run_id=run_id)
                    return
                if event.type == EventType.RUN_STARTED:
                    continue
                # The SDK query keeps its original run ID internally; each HTTP
                # continuation is nevertheless a new AG-UI run to its consumer.
                update = {"run_id": run_id, "thread_id": thread_id}
                yield event.model_copy(update=update)
                if event.type in (EventType.RUN_FINISHED, EventType.RUN_ERROR):
                    released = True
                    await turn.task
                    self._turns.pop(thread_id, None)
                    return
        finally:
            if not released:
                # A run whose request closed is cancelled here again at every await, which
                # stopped this at its first one and left the query running with nobody to
                # answer it. In a task of its own, the query is ended all the same.
                await finish_regardless(self.interrupt(thread_id))

    @staticmethod
    def _pending_results(turn, input_data):
        """The results this run brings for calls the query handed out and still waits on."""
        return {
            message.tool_call_id: message.content
            for message in input_data.messages
            if message.role == "tool"
            and message.tool_call_id in turn.delivered
            and not turn.result(message.tool_call_id).done()
        }

    async def _hold_step(self, turn, input_data):
        """Fit the running query to this step's tools, keeping it; False when it has to be replaced.

        The server decides each step's tools. A step after `search_tools` is sent what the search
        found, and on the model endpoint the last step is sent none (`openbotAnswerOnly`). An SDK
        query keeps the tools it started with, so every such step used to stop Claude Code and
        start a new one from the thread flattened into one message: a new process, and the whole
        conversation sent again with nothing of it cached.
        - A tool the query does not hold is added to it (`_add_tools`). Resumed without it, the
          query never held a found tool: FOUND ON WINDOWS, a Bot told it could call
          SLACK_SEND_MESSAGE from its next step got "No such tool available" and posted with
          another tool, or not at all; and on the model endpoint Claude called the name in the
          search's text, which is no tool it was given.
        - On the model endpoint a tool it holds and the step does not offer stays listed, so the
          conversation's prefix stays as it was, and a call to it is refused (`build_options`,
          `only_offered`) and never reaches the server (`_not_held`). On the last step that is
          every tool, and the model is told to answer.
        A full Bot keeps every tool it was given, as before.
        """
        answer_only = (
            self._model_only
            and (input_data.forwarded_props or {}).get("openbotAnswerOnly") is True
        )
        offered = {} if answer_only else {tool.name: tool for tool in input_data.tools}
        if not self._pending_results(turn, input_data):
            # Nothing here for the query to carry on with. Sent other tools, the step is answered
            # by a new query from the thread, as it always was; otherwise it is refused below.
            names = set(offered)
            return not (
                answer_only
                or (
                    names != turn.tool_names
                    if self._model_only
                    else bool(names - turn.tool_names)
                )
            )
        added = {name: tool for name, tool in offered.items() if name not in turn.tool_names}
        if added and not await self._add_tools(turn, input_data, added):
            return False
        if self._model_only:
            turn.step_tools = set(offered)
            turn.answer_only = answer_only
        else:
            turn.step_tools = set(turn.tool_names)
        return True

    async def _add_tools(self, turn, input_data, added):
        """Add tools to the `ag_ui` server a running query holds, and have Claude Code list them.

        Claude Code reads an MCP server's tools when it connects to it, and the SDK passes on no
        `tools/list_changed` from an in-process server (sdk_mcp_bridge.py in claude-agent-sdk
        0.2.182), nor can it reconnect one ("SDK servers should be handled in print.ts"). Turned
        off and on (`toggle_mcp_server`), Claude Code connects to it again and lists what it holds
        now, while the call that waits on this step keeps waiting. The server is the same object,
        built again for the larger set (`_results_kept_inline`), so a tool keeps its annotations
        and whether it loads upfront.

        Measured live on the API: the query called the added tool on its next request, and with
        the tool search on that request read the whole conversation before it from the cache.
        """
        thread_id = input_data.thread_id
        server = turn.server
        worker = (self._workers.get(thread_id) or {}).get("worker")
        client = getattr(worker, "_client", None)
        if server is None or client is None:
            return False
        tools = {**turn.tools, **added}
        grown = _results_kept_inline(
            input_data.model_copy(
                update={
                    "tools": list(tools.values()),
                    "state": None if self._model_only else input_data.state,
                }
            )
        )["instance"]
        try:
            for method in ("tools/list", "tools/call"):
                entry = grown.get_request_handler(method)
                server.add_request_handler(method, entry.params_type, entry.handler)
            await client.toggle_mcp_server("ag_ui", False)
            await client.toggle_mcp_server("ag_ui", True)
        except Exception as error:  # Replaced instead, as before: a new query from the thread.
            logger.warning(
                "Could not add tools to the running Claude query; starting a new one: %s",
                type(error).__name__,
            )
            return False
        turn.tools = tools
        turn.tool_names = set(tools)
        return True

    async def _follow_model_choice(self, thread_id, turn, input_data):
        """Move a running query to the model a tool result's run was sent with.

        A tool result continues the SDK query that asked for it, so its options are the ones that
        query started with. A person can pick another model while a call waits on them, and the
        rest of that turn should answer on it: the SDK changes a running query's model
        (`ClaudeSDKClient.set_model`). It has no such call for effort, so a changed effort applies
        from the next query, which `build_options` starts on it.
        """
        chosen = run_model(input_data.forwarded_props)
        if not chosen or chosen[0] == turn.model:
            return
        worker = (self._workers.get(thread_id) or {}).get("worker")
        client = getattr(worker, "_client", None)
        if client is None:
            return
        try:
            await client.set_model(chosen[0])
        except Exception as error:  # The turn finishes on the model it has rather than failing.
            logger.warning("The running Claude query kept its model: %s", type(error).__name__)
            return
        turn.model = chosen[0]

    async def interrupt(self, thread_id=None):
        threads = [thread_id] if thread_id else list(self._turns)
        for current in threads:
            turn = self._turns.get(current)
            if turn is None:
                continue
            turn.cancelled = True
            # Only this thread's own worker. Upstream interrupts every thread's worker when it is
            # given a thread it no longer holds, which a query that ended on its own no longer is.
            # Bounded: the SDK waits a minute for Claude Code to answer, and one blocked on a tool
            # call may never answer.
            if current in self._workers:
                with suppress(TimeoutError):
                    async with asyncio.timeout(INTERRUPT_SECONDS):
                        await super().interrupt(current)
            for result in turn.results.values():
                if not result.done():
                    result.cancel()
            turn.task.cancel()
            with suppress(asyncio.CancelledError):
                await turn.task
            with suppress(asyncio.CancelledError):
                await super().clear_session(current)
            self._turns.pop(current, None)

    async def shutdown(self):
        await self.interrupt()
        await super().shutdown()
        self._segment_locks.clear()
