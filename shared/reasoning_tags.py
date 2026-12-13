"""A model's reasoning, written into its answer text as a tagged block, taken out of the answer.

The twin of `shared/reasoning-tags.ts`, for the Python engines. Both read the model families from
`reasoning-tags.json` beside them, and both are held to the same answers Google really sent
(`fixtures/reasoning-tags`): this one by `agent-langroid/tests/test_reasoning_tags.py`, that one by
`reasoning-tags.test.ts`. Why it is done this way, with the leaders' published behaviour it follows
(LiteLLM's `parse_content_for_reasoning`, the AI SDK's `extractReasoningMiddleware`), is written
once, in `reasoning-tags.ts`.

FOUND 10 DEC 2026. Google's hosted Gemma 4 models (`gemma-4-26b-a4b-it`, `gemma-4-31b-it`) on its
OpenAI-compatible Chat Completions endpoint start their answer with `<thought>…</thought>` in
`delta.content`, so a person read the model's thinking as the Bot's reply, and it was saved with it.

WHAT IT DOES, as the TypeScript twin: only a block at the very start of the answer is reasoning; a
tag split across chunks is held until it is whole; a block still open when the answer ends is
reasoning, never answer text. The block goes on as `reasoning_content`, which LiteLLM and OpenAI's
Agents SDK read as reasoning and every other client ignores. A request for a family with a
`reasoningEffort` (Gemma 4: `minimal`, which answers without the block) is sent with it where the
caller set no effort and no thinking config of its own.

AT THE HTTP REQUEST, as `run_model_key.py` and `gemini_signatures.py` work: every framework the
Python engines run (LiteLLM, the OpenAI SDK under AG2, Agno, Langroid, LlamaIndex, Pydantic AI and
the rest) sends its model calls through `httpx` or `httpx2`. `install()` wraps both libraries'
sends; a POST to a Chat Completions path whose JSON body names a model of a family is sent with the
family's effort, and its answer (server-sent events or JSON) is read by the framework with the block
taken out. Every other request is sent as it was built and its answer comes back as it came.

A wrong or missing file stops the process at import with its path, as `model_retry.py` does.
"""

from __future__ import annotations

import codecs
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, AsyncIterator, Iterator
from urllib.parse import urlsplit

_WHERE = "shared/reasoning-tags.json"


@dataclass(frozen=True)
class ReasoningTagFamily:
    family: str
    # Tag names, without angle brackets.
    tags: tuple[str, ...]
    # Sent as `reasoning_effort` where the caller sent none.
    reasoning_effort: str | None = None


def _load() -> list[tuple[re.Pattern[str], ReasoningTagFamily]]:
    path = Path(__file__).resolve().with_name("reasoning-tags.json")
    if not path.is_file():
        raise FileNotFoundError(
            f"{_WHERE} not found at {path}. The file sits beside this loader in shared/; copy it "
            "with reasoning_tags.py."
        )
    try:
        table = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise RuntimeError(f"{_WHERE} at {path} is not JSON: {error}") from error
    rows = table.get("families") if isinstance(table, dict) else None
    if not isinstance(rows, list):
        raise RuntimeError(f"{_WHERE} at {path}: families must be a list.")
    families = []
    for at, row in enumerate(rows):
        where = f"{_WHERE}: families[{at}]"
        if not isinstance(row, dict):
            raise RuntimeError(f"{where} must be an object.")
        name, match, tags = row.get("family"), row.get("match"), row.get("tags")
        if not isinstance(name, str) or not isinstance(match, str):
            raise RuntimeError(f"{where}: family and match must be strings.")
        if not isinstance(tags, list) or not tags or not all(isinstance(t, str) and t for t in tags):
            raise RuntimeError(f"{where}: tags must be a list of tag names.")
        effort = row.get("reasoningEffort")
        families.append(
            (
                re.compile(match, re.IGNORECASE),
                ReasoningTagFamily(
                    family=name,
                    tags=tuple(tags),
                    reasoning_effort=effort if isinstance(effort, str) else None,
                ),
            )
        )
    return families


_FAMILIES = _load()


def model_name(model: Any) -> str | None:
    """The model's own name, after any namespace a gateway or a host puts in front (`google/…`)."""
    if not isinstance(model, str):
        return None
    name = model.strip().split("/")[-1].strip()
    return name or None


def reasoning_tags_for(model: Any) -> ReasoningTagFamily | None:
    """The family a model writes tagged reasoning in, if it is one."""
    name = model_name(model)
    if not name:
        return None
    for pattern, family in _FAMILIES:
        if pattern.search(name):
            return family
    return None


@dataclass
class Split:
    reasoning: str = ""
    content: str = ""


class ThoughtSplitter:
    """One answer's text, told piece by piece: what is reasoning and what is answer.

    Only blocks at the start of the answer (whitespace around them allowed) are reasoning; once
    answer text has begun, everything after it is answer, tags and all.
    """

    def __init__(self, tags: tuple[str, ...] | list[str]):
        self._openers = [f"<{tag}>" for tag in tags]
        self._state = "lead"  # "lead" | "inside" | "answer"
        self._held = ""
        self._closing = ""
        self._after_block = False

    def push(self, text: str) -> Split:
        out = Split()
        self._held += text
        while True:
            if self._state == "answer":
                out.content += self._held
                self._held = ""
                return out
            if self._state == "inside":
                at = self._held.find(self._closing)
                if at >= 0:
                    out.reasoning += self._held[:at]
                    self._held = self._held[at + len(self._closing) :]
                    self._state = "lead"
                    self._after_block = True
                    continue
                keep = _partial_suffix(self._held, self._closing)
                out.reasoning += self._held[: len(self._held) - keep]
                self._held = self._held[len(self._held) - keep :]
                return out
            trimmed = self._held.lstrip()
            if not trimmed:
                return out
            opener = next((tag for tag in self._openers if trimmed.startswith(tag)), None)
            if opener:
                self._state = "inside"
                self._closing = f"</{opener[1:]}"
                self._held = trimmed[len(opener) :]
                continue
            if any(tag.startswith(trimmed) for tag in self._openers):
                return out
            self._state = "answer"
            if self._after_block:
                self._held = trimmed

    def end(self) -> Split:
        """The answer has ended: what was held is told, and an open block is reasoning."""
        held, self._held = self._held, ""
        if self._state == "inside":
            return Split(reasoning=held)
        if self._state == "lead":
            return Split(content=held.lstrip() if self._after_block else held)
        return Split(content=held)


def _partial_suffix(text: str, tag: str) -> int:
    """How long a tail of `text` could be the start of `tag`, to hold until the next piece."""
    for length in range(min(len(tag) - 1, len(text)), 0, -1):
        if tag.startswith(text[len(text) - length :]):
            return length
    return 0


def _dumps(value: Any) -> str:
    # As JSON.stringify writes it: compact, characters as they are.
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def _apply(target: dict, split: Split, whole: bool) -> None:
    """A delta or a message with its split applied: answer as `content`, reasoning added on."""
    if split.content:
        target["content"] = split.content
    elif whole:
        target["content"] = None if isinstance(target.get("tool_calls"), list) else ""
    else:
        target.pop("content", None)
    if split.reasoning:
        before = target.get("reasoning_content")
        target["reasoning_content"] = (before if isinstance(before, str) else "") + split.reasoning


def _index(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


class ChatCompletionsStream:
    """A streamed Chat Completions answer (server-sent events), fed in as bytes, with each choice's
    leading reasoning block moved from `delta.content` to `delta.reasoning_content`. Lines that
    aren't a chunk with content go through as they came, byte for byte.
    """

    def __init__(self, family: ReasoningTagFamily):
        self._family = family
        self._decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        self._splitters: dict[Any, ThoughtSplitter] = {}
        self._pending = ""
        self._last: dict | None = None

    def _splitter(self, index: Any) -> ThoughtSplitter:
        found = self._splitters.get(index)
        if found is None:
            found = self._splitters[index] = ThoughtSplitter(self._family.tags)
        return found

    def _flushed(self) -> str:
        """What every choice still holds, as one chunk, before the stream's end."""
        choices = []
        for index, open_splitter in self._splitters.items():
            split = open_splitter.end()
            if not split.content and not split.reasoning:
                continue
            delta: dict = {}
            _apply(delta, split, False)
            choices.append({"index": index, "delta": delta, "finish_reason": None})
        self._splitters.clear()
        if not choices:
            return ""
        last = self._last or {}
        chunk: dict = {}
        if "id" in last:
            chunk["id"] = last["id"]
        chunk["object"] = "chat.completion.chunk"
        if "created" in last:
            chunk["created"] = last["created"]
        if "model" in last:
            chunk["model"] = last["model"]
        chunk["choices"] = choices
        return f"data: {_dumps(chunk)}\n\n"

    def _line(self, text: str) -> str:
        ending = "\r" if text.endswith("\r") else ""
        body = text[:-1] if ending else text
        if not body.startswith("data:"):
            return text
        payload = body[5:].strip()
        if payload == "[DONE]":
            return self._flushed() + text
        try:
            chunk = json.loads(payload)
        except ValueError:
            return text
        if not isinstance(chunk, dict) or not isinstance(chunk.get("choices"), list):
            return text
        self._last = chunk
        changed = False
        for position, choice in enumerate(chunk["choices"]):
            if not isinstance(choice, dict):
                continue
            index = choice["index"] if _index(choice.get("index")) else position
            delta = choice.get("delta") if isinstance(choice.get("delta"), dict) else None
            content = delta.get("content") if delta is not None else None
            said = content if isinstance(content, str) else None
            split = self._splitter(index).push(said) if said is not None else Split()
            if choice.get("finish_reason") is not None and index in self._splitters:
                rest = self._splitters.pop(index).end()
                split.content += rest.content
                split.reasoning += rest.reasoning
            if (said or "") == split.content and not split.reasoning:
                continue
            target = delta if delta is not None else {}
            _apply(target, split, False)
            choice["delta"] = target
            changed = True
        return f"data: {_dumps(chunk)}{ending}" if changed else text

    def feed(self, piece: bytes) -> bytes:
        self._pending += self._decoder.decode(piece)
        *lines, self._pending = self._pending.split("\n")
        if not lines:
            return b""
        return ("\n".join(self._line(line) for line in lines) + "\n").encode("utf-8")

    def close(self) -> bytes:
        self._pending += self._decoder.decode(b"", final=True)
        tail = self._line(self._pending) if self._pending else ""
        self._pending = ""
        end = self._flushed()
        if not tail and not end:
            return b""
        return (f"{tail}\n\n{end}" if tail and end else tail + end).encode("utf-8")


def chat_completion_body(text: str | bytes, family: ReasoningTagFamily) -> str | None:
    """A whole Chat Completions answer (JSON) with each choice's leading reasoning block moved from
    `message.content` to `message.reasoning_content`. None: nothing to change.
    """
    try:
        body = json.loads(text)
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(body, dict) or not isinstance(body.get("choices"), list):
        return None
    changed = False
    for choice in body["choices"]:
        message = choice.get("message") if isinstance(choice, dict) else None
        if not isinstance(message, dict) or not isinstance(message.get("content"), str):
            continue
        splitter = ThoughtSplitter(family.tags)
        first = splitter.push(message["content"])
        rest = splitter.end()
        split = Split(
            reasoning=first.reasoning + rest.reasoning, content=first.content + rest.content
        )
        if split.content == message["content"] and not split.reasoning:
            continue
        _apply(message, split, True)
        changed = True
    return _dumps(body) if changed else None


def with_reasoning_defaults(body: Any) -> dict | None:
    """A Chat Completions request with the family's `reasoning_effort` where the caller asked for
    none and set no thinking of its own. None: nothing to change.
    """
    if not isinstance(body, dict):
        return None
    family = reasoning_tags_for(body.get("model"))
    effort = family.reasoning_effort if family else None
    if not effort:
        return None
    if "reasoning_effort" in body or "reasoning" in body:
        return None
    extra = body.get("extra_body") if isinstance(body.get("extra_body"), dict) else None
    if isinstance(body.get("google"), dict):
        google = body["google"]
    elif extra is not None and isinstance(extra.get("google"), dict):
        google = extra["google"]
    else:
        google = None
    if google is not None and "thinking_config" in google:
        return None
    return {**body, "reasoning_effort": effort}


def is_chat_completions(url: str) -> bool:
    """Whether a URL is a Chat Completions call."""
    return (urlsplit(url).path or "").rstrip("/").endswith("/chat/completions")


# --- At the HTTP request -------------------------------------------------------------------------


def _prepared(module, request) -> tuple[ReasoningTagFamily | None, Any]:
    """The family a request asks a model of, and the request to send (with its effort defaulted)."""
    if (request.method or "").upper() != "POST" or not is_chat_completions(str(request.url)):
        return None, request
    try:
        content = request.content
    except Exception:  # httpx's RequestNotRead: a streamed body, which no model call sends.
        return None, request
    try:
        asked = json.loads(content)
    except (ValueError, UnicodeDecodeError):
        return None, request
    family = reasoning_tags_for(asked.get("model")) if isinstance(asked, dict) else None
    if family is None:
        return None, request
    defaulted = with_reasoning_defaults(asked)
    if defaulted is None:
        return family, request
    headers = [
        (key, value)
        for key, value in request.headers.multi_items()
        if key.lower() not in ("content-length", "transfer-encoding")
    ]
    return family, module.Request(
        request.method,
        request.url,
        headers=headers,
        content=json.dumps(defaulted).encode("utf-8"),
        extensions=request.extensions,
    )


def _mode(response) -> str | None:
    """`stream` or `json`: how a successful answer is cleaned; None: it goes as it came."""
    if not 200 <= response.status_code < 300:
        return None
    kind = (response.headers.get("content-type") or "").lower()
    if "text/event-stream" in kind:
        return "stream"
    if "json" in kind:
        return "json"
    return None


def _clean(module, response, family: ReasoningTagFamily, asynchronous: bool) -> None:
    """`response`, unread, made to answer its cleaned bytes to whoever reads it.

    Its own byte stream is read through a twin response that keeps its headers, so the bytes are
    decoded (gzip and the rest) before they are cleaned; the response itself then carries no
    content encoding or length, as the TypeScript twin's new `Response` does.
    """
    mode = _mode(response)
    if mode is None:
        return
    raw = module.Response(
        response.status_code,
        headers=response.headers,
        stream=response.stream,
        request=response.request,
        extensions=response.extensions,
    )
    for name in ("content-encoding", "content-length"):
        if name in response.headers:
            del response.headers[name]
    if asynchronous:
        response.stream = _async_stream(module)(raw, family, mode)
    else:
        response.stream = _sync_stream(module)(raw, family, mode)


def _cleaned_pieces(mode: str, family: ReasoningTagFamily):
    """A function per piece and one at the end, each answering the cleaned bytes to hand on."""
    if mode == "stream":
        sse = ChatCompletionsStream(family)
        return sse.feed, sse.close
    held: list[bytes] = []

    def feed(piece: bytes) -> bytes:
        held.append(piece)
        return b""

    def close() -> bytes:
        whole = b"".join(held)
        cleaned = chat_completion_body(whole, family)
        return whole if cleaned is None else cleaned.encode("utf-8")

    return feed, close


_streams: dict[int, tuple[type, type]] = {}


def _stream_classes(module) -> tuple[type, type]:
    found = _streams.get(id(module))
    if found is not None:
        return found

    class CleanedStream(module.SyncByteStream):
        def __init__(self, raw, family: ReasoningTagFamily, mode: str):
            self._raw = raw
            self._feed, self._end = _cleaned_pieces(mode, family)

        def __iter__(self) -> Iterator[bytes]:
            for piece in self._raw.iter_bytes():
                out = self._feed(piece)
                if out:
                    yield out
            out = self._end()
            if out:
                yield out

        def close(self) -> None:
            self._raw.close()

    class AsyncCleanedStream(module.AsyncByteStream):
        def __init__(self, raw, family: ReasoningTagFamily, mode: str):
            self._raw = raw
            self._feed, self._end = _cleaned_pieces(mode, family)

        async def __aiter__(self) -> AsyncIterator[bytes]:
            async for piece in self._raw.aiter_bytes():
                out = self._feed(piece)
                if out:
                    yield out
            out = self._end()
            if out:
                yield out

        async def aclose(self) -> None:
            await self._raw.aclose()

    _streams[id(module)] = (CleanedStream, AsyncCleanedStream)
    return _streams[id(module)]


def _sync_stream(module) -> type:
    return _stream_classes(module)[0]


def _async_stream(module) -> type:
    return _stream_classes(module)[1]


_installed = False


def install() -> None:
    """Every Chat Completions call this process makes to a model of a family in
    `reasoning-tags.json` is sent with the family's effort and read without the tagged block.
    Idempotent.

    `httpx` and `httpx2`, the fork the OpenAI and Anthropic SDKs moved to; a framework that uses
    either sends through `Client.send` or `AsyncClient.send`, whatever it builds on top.
    """
    global _installed
    if _installed:
        return
    import importlib

    for name in ("httpx", "httpx2"):
        try:
            module = importlib.import_module(name)
        except ImportError:
            continue
        _patch(module)
    _installed = True


def _patch(module) -> None:
    client, async_client = module.Client, module.AsyncClient
    sync_send = client.send
    async_send = async_client.send

    # The answer is always asked for unread, so it is cleaned before anyone reads it, and read
    # here when the caller asked for it whole, as httpx's own `send` does.
    def send(self, request, *args, **kwargs):
        family, request = _prepared(module, request)
        if family is None:
            return sync_send(self, request, *args, **kwargs)
        stream = kwargs.pop("stream", False)
        response = sync_send(self, request, *args, stream=True, **kwargs)
        try:
            _clean(module, response, family, asynchronous=False)
            if not stream:
                response.read()
        except BaseException:
            response.close()
            raise
        return response

    async def asend(self, request, *args, **kwargs):
        family, request = _prepared(module, request)
        if family is None:
            return await async_send(self, request, *args, **kwargs)
        stream = kwargs.pop("stream", False)
        response = await async_send(self, request, *args, stream=True, **kwargs)
        try:
            _clean(module, response, family, asynchronous=True)
            if not stream:
                await response.aread()
        except BaseException:
            await response.aclose()
            raise
        return response

    client.send = send
    async_client.send = asend
