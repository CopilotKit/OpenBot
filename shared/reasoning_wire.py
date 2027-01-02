"""Each step's reasoning carried for a Bot whose framework drops it, at the two places every
framework ends up: the AG-UI stream it answers and the HTTP request it sends the model.

WHY HERE. Google ADK, Agno and CrewAI each lose a step's reasoning somewhere of their own:
- ADK keeps Claude's signed thinking in its session (`google/adk/models/lite_llm.py` rebuilds
  `thinking_blocks`), but `ag_ui_adk` never reads a reasoning value back from the thread, so a fresh
  process (another replica, a restart) sends every earlier step without it; and it hands a
  Responses reasoning item back as its summary text only (`reasoning_content`).
- Agno's LiteLLM model keeps only `reasoning_content`, the words (`agno/models/litellm/chat.py`),
  never a signature or an encrypted item.
- CrewAI's Anthropic client sends a step's thinking back only on an answer in words and only the
  latest (`_previous_thinking_blocks`), never on a step that called a tool; its OpenAI client chains
  only the latest step's items, after the whole input (`auto_chain_reasoning`).
Patching each inside its own layers would be three mechanisms to keep up with three release
cadences. Every one of them answers AG-UI over HTTP and sends each model call through `httpx`, so
this module carries the reasoning there, once, as `run_model_key.py` puts a run's key in and
`gemini_signatures.py` signs Gemini's calls. Pydantic AI carries it itself and does not use this.

HOW (the format and the rules are `reasoning_carry.py`'s):
- `ReasoningCarry`, ASGI middleware, reads the run's thread: every assistant message whose
  `encryptedValue` is this format's, for the run's provider family (and, for Responses, model), is
  kept for the run in a ledger (a context variable every task and thread of the run inherits).
- At the HTTP request (`install`): an answer from Claude's Messages API or OpenAI's Responses API is
  read as it passes, and the step's reasoning is written into the ledger by the calls it made, or by
  its words when it made none. A request is sent with each earlier step's reasoning put back, in the
  provider's native form, on the step the request already holds (matched by its calls, else by its
  words), unless the framework already sent it: Claude's content as it answered (signed thinking
  first), or the Responses reasoning items right before the step's first item. A Responses call on a
  route that keeps nothing at the provider is sent `store: false` with the encrypted content asked.
- On the way out, the AG-UI stream: before the run ends, each new assistant message whose step the
  ledger holds gets a `REASONING_ENCRYPTED_VALUE` (`subtype: "message"`); a `MESSAGES_SNAPSHOT`
  restates every value its messages carry, since a snapshot replaces a message whole (AG-UI).

A LINE THE MODEL MARKS AS ABOUT ITS WORK IS A PROGRESS LINE, NEVER ITS ANSWER (`is_working_phase`,
shared/progress_update.py; `isWorkingPhase` in shared/progress-update.ts). OpenAI's Responses API marks
each assistant message `phase: "commentary"` (an update while it works, such as the preamble before a
call) or `"final_answer"` (developers.openai.com/api/docs/guides/reasoning, "phase parameter"). No
framework these Bots run on shows the mark: LiteLLM's Responses bridge drops it, and the rest stream
every message as the Bot's words. So every Bot that reads the Responses API, whether or not it carries
its reasoning here (`setup(..., carry_reasoning=False)`), takes the rule here, at the same two places:
- At the HTTP answer, a marked message is held back from the framework (its events, and its item in
  the finished response, with every later item's `output_index` closed up), and said as a progress
  line once the step goes on to a call or an answer of its own. A step that ends with its line alone
  (no call, no words) gives the framework the line as it came, so no turn ends silent.
- On the AG-UI stream, each line is said whole, before the event that follows it, as
  REASONING_START / REASONING_MESSAGE_* / REASONING_END, as the LangGraph engines and the server's
  built-in agent say it; a `MESSAGES_SNAPSHOT` keeps each line before its step's message, and the
  thread's earlier ones where they stood, so a reload shows them where they were shown live.
- The model's own history is never changed: the line goes back to it on every later step and turn,
  as it wrote it (`{type: "message", phase: "commentary", ...}`), right before its step, carried in
  the step's value like its reasoning (`reasoning_carry.responses_parts`).
"""

from __future__ import annotations

import json
import logging
import uuid
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, Callable, Iterator
from urllib.parse import urlsplit

import reasoning_carry as rc
from progress_update import is_progress_line, is_working_phase

logger = logging.getLogger(__name__)


@dataclass
class Step:
    """One step's reasoning: its value, the parts it carries back, and what it is known by."""

    value: str
    parts: list[dict[str, Any]]
    calls: list[str] = field(default_factory=list)
    text: str = ""


@dataclass
class Line:
    """A line the model marked as about its work, said as a progress line, and the step it came in."""

    id: str
    text: str
    calls: list[str] = field(default_factory=list)
    said: str = ""


class Ledger:
    """One run's steps, by the calls each made and the words each said; and the lines it said."""

    def __init__(self, family: str | None, model: str, reasoning: bool = True):
        self.family = family
        self.model = model
        # Whether the run's reasoning is carried here; otherwise only its working lines are.
        self.reasoning = reasoning
        self.by_call: dict[str, Step] = {}
        self.by_text: dict[str, Step] = {}
        # Values the thread came with, by message id, for a snapshot that restates the message.
        self.held: dict[str, str] = {}
        self.new: list[Step] = []
        # Lines to say on the AG-UI stream, and every line said in this run.
        self.queue: list[Line] = []
        self.lines: list[Line] = []
        # The thread's reasoning rows, by the id of the message each stood before (None: the end).
        self.rows: dict[str | None, list[dict[str, Any]]] = {}

    def _kept(self, parts: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """The parts carried here: all of them, or only the working lines where the framework
        carries the reasoning itself (or nothing does)."""
        if self.reasoning:
            return parts
        return [p for p in parts if rc.commentary_text(p)]

    def say(self, text: str) -> Line | None:
        """A working line, to be said as a progress line (or dropped, where it is not one)."""
        if not text.strip():
            return None
        if not is_progress_line(text):
            # Its size only, never its words.
            logger.warning(json.dumps({"type": "progress-update-dropped", "where": "engine", "chars": len(text)}))
            return None
        line = Line(id=str(uuid.uuid4()), text=text.strip())
        # How often a model marks its lines is read from this: its size only, never its words.
        logger.info(json.dumps({"type": "working-line-shown-as-progress", "chars": len(line.text)}))
        self.queue.append(line)
        self.lines.append(line)
        return line

    def remember_rows(self, messages: list[Any]) -> None:
        """The thread's reasoning rows, each by the message it stood before."""
        rows: list[dict[str, Any]] = []
        for message in messages or []:
            if not isinstance(message, dict):
                continue
            if message.get("role") == "reasoning":
                rows.append(message)
                continue
            if rows:
                self.rows.setdefault(message.get("id"), []).extend(rows)
                rows = []
        if rows:
            self.rows.setdefault(None, []).extend(rows)

    def _index(self, step: Step) -> None:
        for call in step.calls:
            self.by_call[call] = step
        if step.text:
            self.by_text.setdefault(step.text, step)

    def from_thread(self, messages: list[Any]) -> None:
        for message in messages or []:
            if not isinstance(message, dict) or message.get("role") != "assistant":
                continue
            value = message.get("encryptedValue") or message.get("encrypted_value")
            if not isinstance(value, str) or not value:
                continue
            if isinstance(message.get("id"), str):
                self.held[message["id"]] = value
            parts = self._kept(rc.carried(value, self.family, self.model) or [])
            if not parts:
                continue
            calls = [
                call.get("id")
                for call in message.get("toolCalls") or message.get("tool_calls") or []
                if isinstance(call, dict) and isinstance(call.get("id"), str)
            ]
            calls += [p["id"] for p in parts if p.get("type") == "tool_use" and isinstance(p.get("id"), str)]
            said = _said(message.get("content")) or "".join(
                p.get("text", "") for p in parts if p.get("type") == "text"
            )
            self._index(Step(value=value, parts=parts, calls=list(dict.fromkeys(calls)), text=said.strip()))

    def record(self, parts: list[dict[str, Any]], calls: list[str], text: str, model: str) -> None:
        value = rc.artefact(self.family, model or self.model, self._kept(parts))
        if value is None:
            return
        carried = rc.carried(value, self.family, self.model)
        if carried is None:
            return
        step = Step(value=value, parts=carried, calls=calls, text=text.strip())
        self._index(step)
        self.new.append(step)

    def step_for(self, calls: list[str], text: str) -> Step | None:
        for call in calls:
            if call in self.by_call:
                return self.by_call[call]
        return self.by_text.get(text.strip()) if text and text.strip() else None


_ledger: ContextVar[Ledger | None] = ContextVar("openbot_reasoning_ledger", default=None)


def _said(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(
            part.get("text", "")
            for part in content
            if isinstance(part, dict) and part.get("type") in ("text", "output_text", "input_text")
        )
    return ""


# --- The run's family -----------------------------------------------------------------------------

_family_of: Callable[[], tuple[str | None, str, bool]] = lambda: (None, "", False)  # noqa: E731
_stateless: Callable[[], tuple[bool, list[str]]] = lambda: (False, [])  # noqa: E731


def configure(provider: Callable[[], tuple[str, str]], carry_reasoning: bool = True) -> None:
    """Say how this process finds its Bot's provider and model (read on every run, so a test that
    changes the environment is read afresh), and whether its reasoning is carried here or only its
    working lines (`carry_reasoning=False`: the framework carries it, or nothing does)."""
    global _family_of, _stateless

    def family() -> tuple[str | None, str, bool]:
        """The wire the run's steps are kept for, its model, and whether its reasoning is."""
        name, model = provider()
        route = rc.bot_route(name, model)
        if name == "anthropic":
            kept = rc.family_for(route, "anthropic") if carry_reasoning else None
            return kept, model, kept is not None
        from model_providers import openai_api

        if name == "openai" and openai_api(model) == "responses":
            # Kept on every Responses route: the working lines go back whatever the route does with
            # reasoning.
            reasoning = carry_reasoning and rc.family_for(route, "responses") == "responses"
            return "responses", model, reasoning
        return None, model, False

    def stateless() -> tuple[bool, list[str]]:
        if not carry_reasoning:
            return False, []
        name, model = provider()
        route = rc.bot_route(name, model)
        return rc.responses_stateless(route), rc.responses_include(route)

    _family_of, _stateless = family, stateless


def setup(bot_id: str, carry_reasoning: bool = True) -> None:
    """A Bot's whole carry: its provider and model read from its settings on every run, each model
    call carrying the run's reasoning, and Claude's thinking bound where the route says
    (`reasoning_carry.install_thinking_binding`). With `carry_reasoning=False`, only its working
    lines: said as progress lines and carried back, the rest left to the framework. The app adds
    `ReasoningCarry` itself."""
    from model_providers import bot_settings

    def provider() -> tuple[str, str]:
        settings = bot_settings(bot_id)
        return settings.provider, settings.model

    def binds() -> bool:
        name, model = provider()
        return name == "anthropic" and rc.binds_thinking(rc.bot_route(name, model), model)

    configure(provider, carry_reasoning)
    install()
    if carry_reasoning:
        rc.install_thinking_binding(binds)


# --- At the HTTP request ---------------------------------------------------------------------------


def _wire(url: str) -> str | None:
    path = urlsplit(url).path.rstrip("/")
    if path.endswith("/v1/messages"):
        return "anthropic"
    if path.endswith("/responses"):
        return "responses"
    return None


def _anthropic_calls(content: Any) -> tuple[list[dict[str, Any]], str]:
    calls = [
        {"id": block["id"], "name": block.get("name"), "input": block.get("input", {})}
        for block in content
        if isinstance(block, dict) and block.get("type") == "tool_use" and isinstance(block.get("id"), str)
    ] if isinstance(content, list) else []
    return calls, _said(content)


def sent_anthropic(body: dict[str, Any], ledger: Ledger) -> bool:
    """Each earlier step's content as Claude answered it, where the run holds the step's reasoning.

    In place of whatever the framework rebuilt, thinking included: Anthropic refuses a thinking
    block that is not exactly as it was answered ("`thinking` or `redacted_thinking` blocks in the
    latest assistant message cannot be modified"), and Google ADK's own rebuild from its session
    changes a block whose text is not empty. A step the run holds no reasoning for is sent as the
    framework built it. Whether anything changed."""
    changed = False
    for message in body.get("messages") or []:
        if not isinstance(message, dict) or message.get("role") != "assistant":
            continue
        content = message.get("content")
        blocks = content if isinstance(content, list) else ([{"type": "text", "text": content}] if content else [])
        calls, said = _anthropic_calls(blocks)
        step = ledger.step_for([c["id"] for c in calls], said)
        if step is None:
            continue
        message["content"] = rc.anthropic_content(step.parts, calls)
        changed = True
    return changed


def sent_responses(body: dict[str, Any], ledger: Ledger) -> bool:
    """Each earlier step's reasoning items right before the step's first item, where the request
    holds the step without them. Whether anything changed."""
    items = body.get("input")
    if not isinstance(items, list):
        return False
    present = {
        item.get("encrypted_content")
        for item in items
        if isinstance(item, dict) and item.get("type") == "reasoning"
    }
    # The words of every assistant message the request already holds: a working line the framework
    # kept (one it was given as the step's words) goes once.
    said = {
        _said(item.get("content")).strip()
        for item in items
        if isinstance(item, dict) and item.get("role") == "assistant"
    }
    placed: set[int] = set()
    out: list[Any] = []
    changed = False
    for item in items:
        step = None
        if isinstance(item, dict):
            if item.get("type") == "function_call" and isinstance(item.get("call_id"), str):
                step = ledger.step_for([item["call_id"]], "")
            elif item.get("role") == "assistant":
                step = ledger.step_for([], _said(item.get("content")))
        if step is not None and id(step) not in placed:
            placed.add(id(step))
            reasoning = [
                p
                for p in step.parts
                if p.get("type") == "reasoning" and p.get("encrypted_content") not in present
            ]
            if reasoning and not (out and isinstance(out[-1], dict) and out[-1].get("type") == "reasoning"):
                # Without its id: OpenAI ties a reasoning item sent by id to the item that followed
                # it by id, and a framework may send the call under another (LiteLLM's bridge sends
                # none). Its encrypted content is all a stateless request reads.
                out.extend({k: v for k, v in p.items() if k != "id"} for p in reasoning)
                changed = True
            # Each line the step marked as about its work, as the model wrote it, after the step's
            # reasoning and before its call or answer, as it came. "If you replay assistant history
            # manually, preserve each original `phase` value"
            # (developers.openai.com/api/docs/guides/reasoning).
            lines = [p for p in step.parts if rc.commentary_text(p) and rc.commentary_text(p).strip() not in said]
            if lines:
                out.extend(dict(p) for p in lines)
                changed = True
        out.append(item)
    if changed:
        body["input"] = out
    return changed


def outbound(url: str, content: bytes | None) -> bytes | None:
    """A model request with the run's reasoning put back, or None to send it as built."""
    wire = _wire(url)
    if wire is None or not content:
        return None
    try:
        body = json.loads(content)
    except ValueError:
        return None
    if not isinstance(body, dict):
        return None
    changed = False
    ledger = _ledger.get()
    if wire == "responses" and (ledger is None or ledger.reasoning):
        stateless, include = _stateless()
        if stateless and body.get("store") is not False:
            body["store"] = False
            changed = True
        wanted = [i for i in include if i not in (body.get("include") or [])]
        if wanted:
            body["include"] = [*(body.get("include") or []), *wanted]
            changed = True
    if ledger is not None and ledger.family == wire:
        changed = (sent_anthropic(body, ledger) if wire == "anthropic" else sent_responses(body, ledger)) or changed
    return json.dumps(body).encode("utf-8") if changed else None


class _AnthropicStream:
    """Claude's streamed answer, gathered block by block."""

    def __init__(self) -> None:
        self.blocks: dict[int, dict[str, Any]] = {}
        self.json: dict[int, str] = {}
        self.done = False

    def event(self, data: dict[str, Any]) -> None:
        kind = data.get("type")
        index = data.get("index")
        if kind == "content_block_start" and isinstance(index, int):
            self.blocks[index] = dict(data.get("content_block") or {})
        elif kind == "content_block_delta" and index in self.blocks:
            delta = data.get("delta") or {}
            block = self.blocks[index]
            if delta.get("type") == "thinking_delta":
                block["thinking"] = (block.get("thinking") or "") + (delta.get("thinking") or "")
            elif delta.get("type") == "signature_delta":
                block["signature"] = (block.get("signature") or "") + (delta.get("signature") or "")
            elif delta.get("type") == "text_delta":
                block["text"] = (block.get("text") or "") + (delta.get("text") or "")
            elif delta.get("type") == "input_json_delta":
                self.json[index] = self.json.get(index, "") + (delta.get("partial_json") or "")
        elif kind == "message_stop":
            self.done = True

    def content(self) -> list[dict[str, Any]]:
        return [self.blocks[i] for i in sorted(self.blocks)]


def _record_anthropic(content: list[dict[str, Any]], model: str) -> None:
    ledger = _ledger.get()
    if ledger is None or ledger.family != "anthropic":
        return
    calls, said = _anthropic_calls(content)
    ledger.record(content, [c["id"] for c in calls], said, model)


def _calls_of(items: list[dict[str, Any]]) -> list[str]:
    """A step's calls by their `call_id` and by their item `id`: LiteLLM's bridge names the chat call
    after the item and sends it back under that."""
    return [
        name
        for i in items
        if i.get("type") in ("function_call", "custom_tool_call")
        for name in (i.get("call_id"), i.get("id"))
        if isinstance(name, str)
    ]


def _working(item: Any) -> bool:
    """Whether an output item is a message the model marked as about its work."""
    return isinstance(item, dict) and item.get("type") == "message" and is_working_phase(item.get("phase"))


def _words_of(items: list[dict[str, Any]], spoken: set[str] = frozenset()) -> str:
    """A step's words of its own: its messages, less the lines held back as about its work."""
    return "".join(
        _said(i.get("content"))
        for i in items
        if i.get("type") == "message" and (not _working(i) or i.get("id") in spoken)
    )


def _record_responses(output: list[Any], model: str, spoken: set[str] = frozenset()) -> None:
    """The step's reasoning items and working lines, in order, by its calls and its own words.
    `spoken`: the ids of working lines given to the framework as the step's words."""
    ledger = _ledger.get()
    if ledger is None or ledger.family != "responses":
        return
    items = [i for i in output if isinstance(i, dict)]
    parts = [i for i in items if i.get("type") == "reasoning" or (_working(i) and i.get("id") not in spoken)]
    ledger.record(parts, _calls_of(items), _words_of(items, spoken), model)


class _SseReader:
    """Server-sent events fed in as bytes, each `data:` line's JSON handed on as it completes."""

    def __init__(self, on_event: Callable[[dict[str, Any]], None]) -> None:
        self._pending = b""
        self._on_event = on_event

    def feed(self, chunk: bytes) -> None:
        *lines, self._pending = (self._pending + chunk).split(b"\n")
        for line in lines:
            line = line.strip()
            if line.startswith(b"data:") and line[5:].strip() not in (b"", b"[DONE]"):
                try:
                    data = json.loads(line[5:])
                except ValueError:
                    continue
                if isinstance(data, dict):
                    self._on_event(data)


def _watcher(model: str) -> Callable[[dict[str, Any]], None]:
    stream = _AnthropicStream()

    def on_anthropic(data: dict[str, Any]) -> None:
        stream.event(data)
        if stream.done:
            stream.done = False
            _record_anthropic(stream.content(), model)

    return on_anthropic


_FINISHED = ("response.completed", "response.incomplete")


def _event_block(block: bytes, data: dict[str, Any]) -> bytes:
    """An SSE event as it came (its `event:` line and any other), with `data` in place of its data."""
    lines = [line for line in block.split(b"\n") if line and not line.startswith(b"data:")]
    lines.append(b"data: " + json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    return b"\n".join(lines)


class _ResponsesAnswer:
    """One Responses answer on its way to the framework, less the lines the model marked as about its
    work, which are said as progress lines (see the module's docstring); and the step recorded."""

    def __init__(self, ledger: Ledger, model: str):
        self.ledger = ledger
        self.model = model
        self.pending = b""
        # Each working line held back: its item id -> its output index, its events, its words.
        self.held: dict[str, dict[str, Any]] = {}
        # The output indices held back from the framework, and the items it has been given.
        self.withheld: list[int] = []
        self.given = 0
        # The step went on to a call or an answer of its own.
        self.went_on = False
        self.said: list[Line] = []

    def feed(self, chunk: bytes) -> bytes:
        self.pending += chunk
        out = []
        while b"\n\n" in self.pending:
            block, self.pending = self.pending.split(b"\n\n", 1)
            passed = self._block(block)
            if passed:
                out.append(passed + b"\n\n")
        return b"".join(out)

    def tail(self) -> bytes:
        rest, self.pending = self.pending, b""
        return rest

    def _index(self, index: int) -> int:
        return index - sum(1 for held in self.withheld if held < index)

    def _renumbered(self, block: bytes, data: dict[str, Any]) -> bytes:
        index = data.get("output_index")
        if not isinstance(index, int) or self._index(index) == index:
            return block
        return _event_block(block, {**data, "output_index": self._index(index)})

    def _say_held(self) -> None:
        for item_id in list(self.held):
            line = self.ledger.say(self.held.pop(item_id)["text"])
            if line is not None:
                self.said.append(line)

    def _block(self, block: bytes) -> bytes:
        data_lines = [line[5:].strip() for line in block.split(b"\n") if line.startswith(b"data:")]
        try:
            data = json.loads(b"\n".join(data_lines)) if data_lines else None
        except ValueError:
            data = None
        if not isinstance(data, dict):
            return block
        kind = data.get("type")
        item = data.get("item") if isinstance(data.get("item"), dict) else {}
        item_id = data.get("item_id") or item.get("id")
        if kind == "response.output_item.added":
            if _working(item) and isinstance(item_id, str):
                self.held[item_id] = {"index": data.get("output_index"), "blocks": [(block, data)], "text": ""}
                if isinstance(data.get("output_index"), int):
                    self.withheld.append(data["output_index"])
                return b""
            if item.get("type") in ("function_call", "custom_tool_call", "message"):
                # The step goes on: each line held is a line about its work, said before what follows.
                self.went_on = True
                self._say_held()
            self.given += 1
            return self._renumbered(block, data)
        if isinstance(item_id, str) and item_id in self.held:
            held = self.held[item_id]
            held["blocks"].append((block, data))
            if kind == "response.output_text.delta" and isinstance(data.get("delta"), str):
                held["text"] += data["delta"]
            elif kind == "response.output_item.done" and _said(item.get("content")):
                held["text"] = _said(item.get("content"))
            return b""
        if kind in _FINISHED:
            return self._finished(block, data)
        return self._renumbered(block, data)

    def _finished(self, block: bytes, data: dict[str, Any]) -> bytes:
        response = data.get("response") if isinstance(data.get("response"), dict) else {}
        output = [i for i in response.get("output") or [] if isinstance(i, dict)]
        released = b""
        spoken: set[str] = set()
        if self.held and not self.went_on and not any(
            i.get("type") in ("function_call", "custom_tool_call") for i in output
        ):
            # The step ends on its line alone: the framework gets it as it came, as the step's words.
            for item_id, held in self.held.items():
                index = held["index"]
                if isinstance(index, int) and index in self.withheld:
                    self.withheld.remove(index)
                for raw, event in held["blocks"]:
                    released += _event_block(raw, {**event, "output_index": self.given}) + b"\n\n"
                self.given += 1
                spoken.add(item_id)
            self.held = {}
        self._say_held()
        _record_responses(output, response.get("model") or self.model, spoken)
        calls, words = _calls_of(output), _words_of(output, spoken)
        for line in self.said:
            line.calls, line.said = calls, words.strip()
        kept = [i for i in output if not (_working(i) and i.get("id") not in spoken)]
        if len(kept) == len(output):
            return released + self._renumbered(block, data)
        return released + _event_block(block, {**data, "response": {**response, "output": kept}})

    def whole(self, data: dict[str, Any]) -> dict[str, Any]:
        """A whole (unstreamed) answer: its lines said, or kept as its words where it has nothing else."""
        output = [i for i in data.get("output") or [] if isinstance(i, dict)]
        working = [i for i in output if _working(i)]
        went_on = any(i.get("type") in ("function_call", "custom_tool_call") or (
            i.get("type") == "message" and not _working(i)) for i in output)
        spoken = set() if went_on else {i.get("id") for i in working}
        if went_on:
            for item in working:
                line = self.ledger.say(_said(item.get("content")))
                if line is not None:
                    self.said.append(line)
        _record_responses(output, data.get("model") or self.model, spoken)
        calls, words = _calls_of(output), _words_of(output, spoken)
        for line in self.said:
            line.calls, line.said = calls, words.strip()
        if not went_on:
            return data
        return {**data, "output": [i for i in output if not _working(i)]}


def _observe(module, request, response, stream: bool):
    """Read the step's reasoning off an answer as it passes, and hold back each line the model marked
    as about its work; the rest goes on as it came."""
    wire = _wire(str(request.url))
    ledger = _ledger.get()
    if wire is None or ledger is None or ledger.family != wire or response.status_code >= 400:
        return response
    try:
        model = json.loads(request.content).get("model") or ""
    except Exception:  # A body that is not JSON: no model call.
        return response
    if not stream:
        try:
            data = response.json()
        except Exception:  # Not a JSON answer.
            return response
        if wire == "anthropic":
            _record_anthropic(data.get("content") or [], model)
            return response
        answered = _ResponsesAnswer(ledger, model).whole(data)
        if answered is data:
            return response
        headers = [
            (key, value)
            for key, value in response.headers.multi_items()
            if key.lower() not in ("content-length", "content-encoding", "transfer-encoding")
        ]
        return module.Response(
            response.status_code,
            headers=headers,
            content=json.dumps(answered).encode("utf-8"),
            request=request,
            extensions=response.extensions,
        )
    iter_bytes, aiter_bytes = response.iter_bytes, response.aiter_bytes
    if wire == "anthropic":
        reader = _SseReader(_watcher(model))

        def observed_iter_bytes(*args: Any, **kwargs: Any) -> Iterator[bytes]:
            for chunk in iter_bytes(*args, **kwargs):
                reader.feed(chunk)
                yield chunk

        async def observed_aiter_bytes(*args: Any, **kwargs: Any):
            async for chunk in aiter_bytes(*args, **kwargs):
                reader.feed(chunk)
                yield chunk

    else:
        answer = _ResponsesAnswer(ledger, model)

        def observed_iter_bytes(*args: Any, **kwargs: Any) -> Iterator[bytes]:
            for chunk in iter_bytes(*args, **kwargs):
                passed = answer.feed(chunk)
                if passed:
                    yield passed
            rest = answer.tail()
            if rest:
                yield rest

        async def observed_aiter_bytes(*args: Any, **kwargs: Any):
            async for chunk in aiter_bytes(*args, **kwargs):
                passed = answer.feed(chunk)
                if passed:
                    yield passed
            rest = answer.tail()
            if rest:
                yield rest

    response.iter_bytes = observed_iter_bytes
    response.aiter_bytes = observed_aiter_bytes
    return response


def _rebuilt(module, request):
    try:
        content = request.content
    except Exception:  # A streamed body, which no model call sends.
        return request
    body = outbound(str(request.url), content)
    if body is None:
        return request
    headers = [
        (key, value)
        for key, value in request.headers.multi_items()
        if key.lower() not in ("content-length", "transfer-encoding")
    ]
    return module.Request(request.method, request.url, headers=headers, content=body, extensions=request.extensions)


_installed = False


def install() -> None:
    """Every model call this process sends carries its run's reasoning back. Idempotent."""
    global _installed
    if _installed:
        return
    import importlib

    for name in ("httpx", "httpx2"):
        try:
            module = importlib.import_module(name)
        except ImportError:
            continue
        client, async_client = getattr(module, "Client", None), getattr(module, "AsyncClient", None)
        if client is None or async_client is None:
            continue  # A test's stand-in for httpx.
        sync_send, async_send = client.send, async_client.send

        def send(self, request, *args, _send=sync_send, _module=module, **kwargs):
            request = _rebuilt(_module, request)
            return _observe(_module, request, _send(self, request, *args, **kwargs), kwargs.get("stream", False))

        async def asend(self, request, *args, _send=async_send, _module=module, **kwargs):
            request = _rebuilt(_module, request)
            return _observe(
                _module, request, await _send(self, request, *args, **kwargs), kwargs.get("stream", False)
            )

        client.send = send
        async_client.send = asend
    _installed = True


# --- On the AG-UI stream ---------------------------------------------------------------------------


class _Stream:
    """What a run's AG-UI stream says of its assistant messages, and the values it owes them."""

    def __init__(self, ledger: Ledger, held_ids: set[str]):
        self.ledger = ledger
        self.held_ids = held_ids
        self.calls: dict[str, list[str]] = {}
        self.text: dict[str, str] = {}
        self.order: list[str] = []
        self.given: set[str] = set()

    def _owner(self, message_id: Any) -> None:
        if isinstance(message_id, str) and message_id not in self.order and message_id not in self.held_ids:
            self.order.append(message_id)

    def seen(self, event: dict[str, Any]) -> None:
        kind = event.get("type")
        if kind in ("TEXT_MESSAGE_START", "TEXT_MESSAGE_CHUNK"):
            if (event.get("role") or "assistant") == "assistant":
                self._owner(event.get("messageId"))
                if event.get("delta"):
                    self.text[event["messageId"]] = self.text.get(event["messageId"], "") + event["delta"]
        elif kind == "TEXT_MESSAGE_CONTENT":
            if event.get("messageId") in self.order:
                self.text[event["messageId"]] = self.text.get(event["messageId"], "") + (event.get("delta") or "")
        elif kind in ("TOOL_CALL_START", "TOOL_CALL_CHUNK") and event.get("toolCallId"):
            owner = event.get("parentMessageId") or event["toolCallId"]
            if kind == "TOOL_CALL_START" or event.get("toolCallName"):
                self._owner(owner)
                self.calls.setdefault(owner, []).append(event["toolCallId"])
        elif kind == "REASONING_ENCRYPTED_VALUE" and event.get("subtype") == "message":
            self.given.add(event.get("entityId"))

    def snapshot(self, event: dict[str, Any]) -> dict[str, Any]:
        """The snapshot, with every value its assistant messages carry restated, and every working
        line in its place: the thread's where they stood, this run's before their step's message."""
        messages = []
        for message in event.get("messages") or []:
            if isinstance(message, dict) and message.get("role") == "assistant" and not message.get("encryptedValue"):
                value = self.ledger.held.get(message.get("id"))
                if value is None and message.get("id") not in self.held_ids:
                    calls = [c.get("id") for c in message.get("toolCalls") or [] if isinstance(c, dict)]
                    step = self._new_step(calls, _said(message.get("content")))
                    value = step.value if step else None
                if value:
                    message = {**message, "encryptedValue": value}
                    self.given.add(message.get("id"))
            messages.append(message)
        return {**event, "messages": self._with_lines(messages)}

    def _with_lines(self, messages: list[Any]) -> list[Any]:
        """Each reasoning row the snapshot left out, back where it was shown: a row of the thread
        before the message it stood before, a line of this run before its step's message (the one
        holding its calls, else its words), else at the end."""
        ledger = self.ledger
        if not (ledger.lines or ledger.rows):
            return messages
        present = {m.get("id") for m in messages if isinstance(m, dict)}
        before: dict[Any, list[dict[str, Any]]] = {}
        at_end: list[dict[str, Any]] = []
        for anchor, rows in ledger.rows.items():
            (before.setdefault(anchor, []) if anchor in present else at_end).extend(rows)
        for line in ledger.lines:
            anchor = next(
                (
                    m.get("id")
                    for m in messages
                    if isinstance(m, dict)
                    and m.get("role") == "assistant"
                    and (
                        any(isinstance(c, dict) and c.get("id") in line.calls for c in m.get("toolCalls") or [])
                        or (line.said and _said(m.get("content")).strip() == line.said)
                    )
                ),
                None,
            )
            row = {"id": line.id, "role": "reasoning", "content": line.text}
            (before.setdefault(anchor, []) if anchor is not None else at_end).append(row)
        out: list[Any] = []

        def restate(rows: list[dict[str, Any]]) -> None:
            for row in rows:
                if row.get("id") not in present:
                    present.add(row.get("id"))
                    out.append(row)

        for message in messages:
            if isinstance(message, dict):
                restate(before.get(message.get("id"), []))
            out.append(message)
        restate(at_end)
        return out

    def said_lines(self) -> list[dict[str, Any]]:
        """Each working line waiting to be said, as AG-UI's reasoning events, whole."""
        events: list[dict[str, Any]] = []
        while self.ledger.queue:
            line = self.ledger.queue.pop(0)
            events += [
                {"type": "REASONING_START", "messageId": line.id},
                {"type": "REASONING_MESSAGE_START", "messageId": line.id, "role": "reasoning"},
                {"type": "REASONING_MESSAGE_CONTENT", "messageId": line.id, "delta": line.text},
                {"type": "REASONING_MESSAGE_END", "messageId": line.id},
                {"type": "REASONING_END", "messageId": line.id},
            ]
        return events

    def _new_step(self, calls: list[str], text: str) -> Step | None:
        step = self.ledger.step_for(calls, text)
        return step if step is not None and step in self.ledger.new else None

    def owed(self) -> list[dict[str, Any]]:
        """A value for each new assistant message whose step the ledger holds, one per step: on the
        message holding its calls, else the one holding its words."""
        events = []
        placed: set[int] = set()
        for message_id in sorted(self.order, key=lambda m: 0 if self.calls.get(m) else 1):
            if message_id in self.given:
                continue
            step = self._new_step(self.calls.get(message_id, []), self.text.get(message_id, ""))
            if step is None or id(step) in placed:
                continue
            placed.add(id(step))
            self.given.add(message_id)
            events.append(rc.encrypted_value_event(message_id, step.value))
        # A framework that names each call afresh on AG-UI (ag-ui-langroid gives every call a new id)
        # leaves steps with calls that no message holds: each goes, in order, to the next message
        # that made calls and holds no value, when they pair one for one. The next request sends the
        # call under the name the thread gave it, and the step is found by that name.
        steps = [s for s in self.ledger.new if s.calls and id(s) not in placed]
        owners = [m for m in self.order if self.calls.get(m) and m not in self.given]
        if steps and len(steps) == len(owners):
            for step, message_id in zip(steps, owners, strict=True):
                self.given.add(message_id)
                events.append(rc.encrypted_value_event(message_id, step.value))
        return events


def _sse(event: dict[str, Any]) -> bytes:
    return f"data: {json.dumps(event, ensure_ascii=False, separators=(',', ':'))}\n\n".encode("utf-8")


class ReasoningCarry:
    """ASGI middleware: the run's reasoning ledger from its thread, and each step's value on the
    AG-UI stream it answers. See the module's docstring."""

    def __init__(self, app):
        self.app = app
        install()

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or scope.get("method") != "POST":
            await self.app(scope, receive, send)
            return
        chunks = []
        while True:
            message = await receive()
            if message["type"] != "http.request":
                await self.app(scope, _replay(b"", receive), send)
                return
            chunks.append(message.get("body", b""))
            if not message.get("more_body", False):
                break
        body = b"".join(chunks)
        try:
            parsed = json.loads(body) if body else None
        except ValueError:
            parsed = None
        if not isinstance(parsed, dict) or not isinstance(parsed.get("messages"), list):
            await self.app(scope, _replay(body, receive), send)
            return
        family, model, reasoning = _family_of()
        ledger = Ledger(family, model, reasoning)
        ledger.from_thread(parsed["messages"])
        ledger.remember_rows(parsed["messages"])
        held_ids = {m.get("id") for m in parsed["messages"] if isinstance(m, dict) and isinstance(m.get("id"), str)}
        stream = _Stream(ledger, held_ids)
        pending = b""

        async def carried(message):
            nonlocal pending
            if message["type"] != "http.response.body":
                await send(message)
                return
            pending += message.get("body", b"")
            out = b""
            while b"\n\n" in pending:
                raw, pending = pending.split(b"\n\n", 1)
                out += _rewritten(raw, stream)
            if not message.get("more_body", False):
                out += pending
                pending = b""
            await send({**message, "body": out})

        reset = _ledger.set(ledger)
        try:
            await self.app(scope, _replay(body, receive), carried)
        finally:
            _ledger.reset(reset)


class ThreadForTheModel:
    """ASGI middleware, inside `ReasoningCarry`: the run's thread less its reasoning and activity rows,
    for a framework that has no role for them and fails a run whose thread holds one (CrewAI's state,
    Langroid's roles).

    Such a row is the person's view of the turn (a line the model wrote about its work, shown in the
    fold), not a message for the model: the model gets its own working lines back as it wrote them,
    at the HTTP request. `ReasoningCarry` reads the thread whole before this, so a snapshot still keeps
    every row where it stood."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or scope.get("method") != "POST":
            await self.app(scope, receive, send)
            return
        chunks = []
        while True:
            message = await receive()
            if message["type"] != "http.request":
                await self.app(scope, _replay(b"", receive), send)
                return
            chunks.append(message.get("body", b""))
            if not message.get("more_body", False):
                break
        body = b"".join(chunks)
        try:
            parsed = json.loads(body) if body else None
        except ValueError:
            parsed = None
        if isinstance(parsed, dict) and isinstance(parsed.get("messages"), list):
            kept = [
                m
                for m in parsed["messages"]
                if not (isinstance(m, dict) and m.get("role") in ("reasoning", "activity"))
            ]
            if len(kept) != len(parsed["messages"]):
                body = json.dumps({**parsed, "messages": kept}).encode("utf-8")
                scope = {
                    **scope,
                    "headers": [
                        (key, str(len(body)).encode("latin-1") if key.lower() == b"content-length" else value)
                        for key, value in scope.get("headers") or []
                    ],
                }
        await self.app(scope, _replay(body, receive), send)


def _rewritten(raw: bytes, stream: _Stream) -> bytes:
    """One SSE event of the run's stream, as it goes out: with any values owed before the run ends,
    and a snapshot restating every value."""
    # Each working line the model has finished, said before whatever follows it.
    said = b"".join(_sse(line) for line in stream.said_lines())
    text = raw.decode("utf-8", "replace")
    data_lines = [line[5:].strip() for line in text.split("\n") if line.startswith("data:")]
    try:
        event = json.loads("\n".join(data_lines)) if data_lines else None
    except ValueError:
        event = None
    if not isinstance(event, dict):
        return said + raw + b"\n\n"
    kind = event.get("type")
    if kind == "MESSAGES_SNAPSHOT":
        return said + _sse(stream.snapshot(event))
    if kind in ("RUN_FINISHED", "RUN_ERROR"):
        return said + b"".join(_sse(owed) for owed in stream.owed()) + raw + b"\n\n"
    stream.seen(event)
    return said + raw + b"\n\n"


def _replay(body: bytes, receive):
    sent = False

    async def replay():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        return await receive()

    return replay
