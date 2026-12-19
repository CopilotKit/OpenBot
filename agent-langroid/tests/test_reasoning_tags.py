"""Gemma 4's reasoning, as Google's OpenAI-compatible endpoint really sent it, out of the answer text.

`shared/reasoning_tags.py` is shared by the Python engines and installed for every one of them by
`run_model_key.install()` (each wraps its app in `RunModelKey`); its rule is checked once, here,
against the answers Google sent on 10 Dec 2026 (`shared/fixtures/reasoning-tags`), the same ones the
TypeScript twin is held to (`shared/reasoning-tags.test.ts`). Here because this engine ships both
`httpx` and `httpx2`, LiteLLM and the OpenAI SDK, so the hook is driven through each.

Before the hook: LiteLLM and the OpenAI SDK hand the engine `<thought>…</thought>OK` as the answer.
"""

import asyncio
import gzip
import importlib
import json
import re
import sys
from pathlib import Path

import pytest

SHARED = Path(__file__).resolve().parents[2] / "shared"
sys.path.insert(0, str(SHARED))

import run_model_key  # noqa: E402
from reasoning_tags import (  # noqa: E402
    ChatCompletionsStream,
    ThoughtSplitter,
    chat_completion_body,
    reasoning_tags_for,
    with_reasoning_defaults,
)

# The real install path every engine takes.
run_model_key.install()

FIXTURES = SHARED / "fixtures" / "reasoning-tags"
GOOGLE = "https://generativelanguage.googleapis.com/v1beta/openai/"
GATEWAY = "http://openbot:3010/api/model-provider/v1/"
GEMMA = reasoning_tags_for("gemma-4-31b-it")

THOUGHTFUL = [
    "gemma-4-31b-it.stream.sse",
    "gemma-4-26b-a4b-it.stream.sse",
    "gemma-4-31b-it.tool-call.stream.sse",
    "gemma-4-26b-a4b-it.tool-result.stream.sse",
]
MINIMAL = [
    "gemma-4-31b-it.minimal.stream.sse",
    "gemma-4-31b-it.minimal.tool-call.stream.sse",
    "gemma-4-31b-it.minimal.tool-result.stream.sse",
]


def recorded(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def read(sse: str) -> dict:
    """What a client reads from a stream: its answer text, its reasoning, its tool calls."""
    out = {"content": "", "reasoning": "", "calls": 0, "finished": False}
    for line in sse.split("\n"):
        if not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if payload == "[DONE]":
            continue
        for choice in json.loads(payload).get("choices") or []:
            delta = choice.get("delta") or {}
            out["content"] += delta.get("content") or ""
            out["reasoning"] += delta.get("reasoning_content") or ""
            out["calls"] += len(delta.get("tool_calls") or [])
            if choice.get("finish_reason"):
                out["finished"] = True
    return out


def filtered(sse: str, size: int = 0) -> str:
    """The stream through the filter, handed over in pieces of `size` bytes (0: whole)."""
    data = sse.encode("utf-8")
    pieces = [data] if not size else [data[at : at + size] for at in range(0, len(data), size)]
    stream = ChatCompletionsStream(GEMMA)
    out = b"".join(stream.feed(piece) for piece in pieces) + stream.close()
    return out.decode("utf-8")


def character_by_character(sse: str) -> str:
    """The recorded stream with every content delta cut into one-character deltas."""
    out = []
    for line in sse.split("\n"):
        payload = line[5:].strip() if line.startswith("data:") else ""
        if not payload or payload == "[DONE]":
            out.append(line)
            continue
        chunk = json.loads(payload)
        content = ((chunk.get("choices") or [{}])[0].get("delta") or {}).get("content")
        if not content:
            out.append(line)
            continue
        for at, character in enumerate(content):
            piece = json.loads(payload)
            piece["choices"][0]["delta"]["content"] = character
            if at < len(content) - 1:
                piece["choices"][0]["delta"].pop("tool_calls", None)
            out += [f"data: {json.dumps(piece)}", ""]
    return "\n".join(out)


def expected(sse: str) -> dict:
    """What the model thought and what it answered, read off the raw recording."""
    content = read(sse)["content"]
    match = re.match(r"^\s*<thought>([\s\S]*?)</thought>\s*([\s\S]*)$", content)
    assert match, "the recording has no thought block"
    return {"reasoning": match[1], "content": match[2], "raw": content}


# --- The rule, on what Google sent ----------------------------------------------------------------


@pytest.mark.parametrize("name", THOUGHTFUL)
def test_the_raw_answer_starts_with_its_thinking(name):
    assert expected(recorded(name))["raw"].startswith("<thought>")


@pytest.mark.parametrize("size", [0, 1, 3, 17, 64])
@pytest.mark.parametrize("name", THOUGHTFUL)
def test_answer_and_reasoning_apart_in_any_pieces(name, size):
    sse = recorded(name)
    want = expected(sse)
    got = read(filtered(sse, size))
    assert got["content"] == want["content"]
    assert "<thought" not in got["content"]
    assert got["reasoning"] == want["reasoning"]
    assert got["calls"] == read(sse)["calls"]
    assert got["finished"]


@pytest.mark.parametrize("name", THOUGHTFUL)
def test_a_tag_split_across_chunks(name):
    sse = recorded(name)
    want = expected(sse)
    got = read(filtered(character_by_character(sse)))
    assert got["content"] == want["content"]
    assert got["reasoning"] == want["reasoning"]


@pytest.mark.parametrize("name", THOUGHTFUL)
def test_a_block_still_open_when_the_stream_ends_is_reasoning(name):
    # The answer cut off at its closing tag: the chunk that closed it keeps only its thinking.
    sse = recorded(name)
    want = expected(sse)
    lines = sse.split("\n")
    closing = next(at for at, line in enumerate(lines) if "</thought>" in line)
    chunk = json.loads(lines[closing][5:])
    delta = chunk["choices"][0]["delta"]
    delta["content"] = delta["content"][: delta["content"].index("</thought>")]
    delta.pop("tool_calls", None)
    cut = "\n".join([*lines[:closing], f"data: {json.dumps(chunk)}", "", "data: [DONE]", ""])
    for ending in (cut, cut.replace("data: [DONE]", "")):
        for size in (0, 1, 7):
            got = read(filtered(character_by_character(ending), size))
            assert got["content"] == ""
            assert got["reasoning"] == want["reasoning"]


@pytest.mark.parametrize("ending", ["\r", "\r\n"])
def test_stream_keeps_line_endings_and_separates_reasoning(ending):
    sse = recorded("gemma-4-31b-it.tool-call.stream.sse")
    clean = filtered(sse)
    assert filtered(sse.replace("\n", ending), 1) == clean.replace("\n", ending)


@pytest.mark.parametrize("name", MINIMAL)
def test_an_answer_with_no_thinking_goes_through_byte_for_byte(name):
    sse = recorded(name)
    for size in (0, 1, 5, 64):
        assert filtered(sse, size) == sse


def test_a_whole_unstreamed_answer():
    body = json.loads(chat_completion_body(recorded("gemma-4-31b-it.json"), GEMMA))
    assert body["choices"][0]["message"]["content"] == "OK"
    assert '"OK"' in body["choices"][0]["message"]["reasoning_content"]


def test_tags_inside_the_answer_stay_answer():
    splitter = ThoughtSplitter(["thought"])
    first, rest = splitter.push("Use <thought> to mark it."), splitter.end()
    assert first.content + rest.content == "Use <thought> to mark it."
    assert first.reasoning + rest.reasoning == ""


def test_a_partial_opener_that_never_completes_is_answer():
    splitter = ThoughtSplitter(["thought"])
    assert splitter.push("<tho").content == ""
    assert splitter.end().content == "<tho"


def test_an_empty_think_block_leaves_the_answer():
    family = reasoning_tags_for("Qwen/Qwen3-32B")
    assert family.tags == ("think",)
    splitter = ThoughtSplitter(family.tags)
    assert splitter.push("<think>\n\n</think>\n\nHello").content + splitter.end().content == "Hello"


def test_families_by_the_models_own_name():
    assert reasoning_tags_for("google/gemma-4-26b-a4b-it").family == "gemma-4"
    assert reasoning_tags_for("deepseek-ai/DeepSeek-R1-Distill-Qwen-32B").family == "deepseek-r1"
    for other in ("gemini-3.6-flash", "gpt-5.6-terra", "gemma-3-27b-it", "", None):
        assert reasoning_tags_for(other) is None


def test_gemma_4s_reasoning_effort():
    assert with_reasoning_defaults({"model": "gemma-4-31b-it"})["reasoning_effort"] == "minimal"
    assert with_reasoning_defaults({"model": "gemma-4-31b-it", "reasoning_effort": "high"}) is None
    thinking = {"google": {"thinking_config": {"include_thoughts": True}}}
    assert with_reasoning_defaults({"model": "gemma-4-31b-it", "extra_body": thinking}) is None
    assert with_reasoning_defaults({"model": "gemma-4-31b-it", **thinking}) is None
    assert with_reasoning_defaults({"model": "gemini-3.6-flash"}) is None
    assert with_reasoning_defaults({"model": "qwen3-32b"}) is None


# --- At the HTTP request, as every engine's model calls pass ------------------------------------

HTTPX_MODULES = [
    name for name in ("httpx", "httpx2") if importlib.util.find_spec(name) is not None
]


class Google:
    """Google's endpoint, answering the recorded bytes as it sent them, in network-sized pieces.

    `gzip`: compressed, as a server may send them to a client that asks for it. Keeps every request
    body it was sent.
    """

    def __init__(self, module, name: str, gzipped: bool = False):
        self.module = module
        self.name = name
        self.gzipped = gzipped
        self.asked: list[dict] = []

    def _answer(self, request):
        self.asked.append(json.loads(request.content))
        data = (FIXTURES / self.name).read_bytes()
        headers = {
            "content-type": "application/json"
            if self.name.endswith(".json")
            else "text/event-stream",
        }
        if self.gzipped:
            data = gzip.compress(data)
            headers["content-encoding"] = "gzip"
        headers["content-length"] = str(len(data))
        return headers, [data[at : at + 37] for at in range(0, len(data), 37)]

    def transport(self):
        def handle(request):
            headers, pieces = self._answer(request)
            return self.module.Response(200, headers=headers, content=iter(pieces))

        return self.module.MockTransport(handle)

    def async_transport(self):
        async def handle(request):
            headers, pieces = self._answer(request)

            async def body():
                for piece in pieces:
                    yield piece

            return self.module.Response(200, headers=headers, content=body())

        return self.module.MockTransport(handle)


def ask(model="gemma-4-31b-it", stream=True, **extra):
    return json.dumps(
        {"model": model, "stream": stream, "messages": [{"role": "user", "content": "OK?"}], **extra}
    ).encode()


@pytest.mark.parametrize("gzipped", [False, True])
@pytest.mark.parametrize("module_name", HTTPX_MODULES)
def test_httpx_sends_minimal_and_reads_a_clean_stream(module_name, gzipped):
    module = importlib.import_module(module_name)
    google = Google(module, "gemma-4-31b-it.stream.sse", gzipped)
    with module.Client(transport=google.transport()) as client:
        # Streamed, as the SDKs ask for a streamed answer.
        request = client.build_request("POST", GATEWAY + "chat/completions", content=ask())
        response = client.send(request, stream=True)
        got = read(b"".join(response.iter_bytes()).decode())
        response.close()
        assert got["content"] == "OK" and got["reasoning"]
        assert "content-length" not in response.headers
        # And whole, as a plain `post` reads it.
        response = client.post(GOOGLE + "chat/completions", content=ask())
        assert read(response.text)["content"] == "OK"
    assert [asked["reasoning_effort"] for asked in google.asked] == ["minimal", "minimal"]


@pytest.mark.parametrize("module_name", HTTPX_MODULES)
def test_httpx_async_reads_a_clean_stream_and_a_clean_body(module_name):
    module = importlib.import_module(module_name)

    async def run():
        streamed = Google(module, "gemma-4-26b-a4b-it.stream.sse", gzipped=True)
        async with module.AsyncClient(transport=streamed.async_transport()) as client:
            async with client.stream("POST", GOOGLE + "chat/completions", content=ask()) as answer:
                text = b"".join([piece async for piece in answer.aiter_bytes()]).decode()
        whole = Google(module, "gemma-4-31b-it.json")
        async with module.AsyncClient(transport=whole.async_transport()) as client:
            body = (await client.post(GOOGLE + "chat/completions", content=ask(stream=False))).json()
        return text, body

    text, body = asyncio.run(run())
    assert read(text)["content"] == expected(recorded("gemma-4-26b-a4b-it.stream.sse"))["content"]
    assert "<thought" not in read(text)["content"]
    assert body["choices"][0]["message"]["content"] == "OK"


@pytest.mark.parametrize("module_name", HTTPX_MODULES)
def test_any_other_call_goes_as_it_came(module_name):
    module = importlib.import_module(module_name)
    raw = recorded("gemma-4-31b-it.stream.sse")
    google = Google(module, "gemma-4-31b-it.stream.sse")
    with module.Client(transport=google.transport()) as client:
        # Another model, or the caller's own effort, or not Chat Completions.
        assert client.post(GOOGLE + "chat/completions", content=ask("gemini-3.6-flash")).text == raw
        assert client.post(GOOGLE + "embeddings", content=ask()).text == raw
        mine = ask(reasoning_effort="high")
        client.post(GOOGLE + "chat/completions", content=mine)
    assert "reasoning_effort" not in google.asked[0]
    assert google.asked[2]["reasoning_effort"] == "high"


# --- Through the frameworks the engines run -----------------------------------------------------


def test_the_openai_sdk_reads_ok_streamed_and_whole():
    import httpx
    from openai import AsyncOpenAI, OpenAI

    streamed = Google(httpx, "gemma-4-31b-it.stream.sse", gzipped=True)
    sdk = OpenAI(api_key="k", base_url=GOOGLE, http_client=httpx.Client(transport=streamed.transport()))
    messages = [{"role": "user", "content": "Reply with OK."}]
    said = "".join(
        chunk.choices[0].delta.content or ""
        for chunk in sdk.chat.completions.create(model="gemma-4-31b-it", messages=messages, stream=True)
        if chunk.choices
    )
    assert said == "OK"
    assert streamed.asked[0]["reasoning_effort"] == "minimal"

    whole = Google(httpx, "gemma-4-31b-it.json")
    sdk = AsyncOpenAI(api_key="k", base_url=GOOGLE, http_client=httpx.AsyncClient(transport=whole.async_transport()))
    answer = asyncio.run(sdk.chat.completions.create(model="gemma-4-31b-it", messages=messages))
    assert answer.choices[0].message.content == "OK"


def test_litellm_reads_ok_with_the_thinking_as_reasoning():
    import httpx
    import litellm
    from openai import OpenAI

    messages = [{"role": "user", "content": "Reply with OK."}]
    for name in ("gemma-4-31b-it.stream.sse", "gemma-4-31b-it.tool-call.stream.sse"):
        google = Google(httpx, name, gzipped=True)
        client = OpenAI(api_key="k", base_url=GOOGLE, http_client=httpx.Client(transport=google.transport()))
        chunks = list(
            litellm.completion(
                model="openai/gemma-4-31b-it",
                api_base=GOOGLE,
                api_key="k",
                client=client,
                messages=messages,
                stream=True,
            )
        )
        message = litellm.stream_chunk_builder(chunks, messages=messages).choices[0].message
        assert "<thought" not in (message.content or "")
        assert message.content == (expected(recorded(name))["content"] or None)
        assert message.reasoning_content == expected(recorded(name))["reasoning"]

    google = Google(httpx, "gemma-4-31b-it.json")
    client = OpenAI(api_key="k", base_url=GOOGLE, http_client=httpx.Client(transport=google.transport()))
    answer = litellm.completion(
        model="openai/gemma-4-31b-it", api_base=GOOGLE, api_key="k", client=client, messages=messages
    )
    assert answer.choices[0].message.content == "OK"
    assert google.asked[0]["reasoning_effort"] == "minimal"


class _Server:
    """A real HTTP server on this machine answering one recorded answer, flushed in pieces."""

    def __init__(self, name: str):
        import http.server
        import threading

        asked = self.asked = []
        data = (FIXTURES / name).read_bytes()
        kind = "application/json" if name.endswith(".json") else "text/event-stream"

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                asked.append(json.loads(self.rfile.read(int(self.headers["content-length"]))))
                self.send_response(200)
                self.send_header("content-type", kind)
                self.send_header("connection", "close")
                self.end_headers()
                for at in range(0, len(data), 41):
                    self.wfile.write(data[at : at + 41])
                    self.wfile.flush()

            def log_message(self, *args):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/v1beta/openai"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def test_litellm_on_its_own_clients_reads_ok_over_a_real_socket():
    """LiteLLM as an engine runs it: its own clients (async: its aiohttp transport), no client given."""
    import litellm

    messages = [{"role": "user", "content": "Reply with OK."}]

    async def streamed(url):
        answer = await litellm.acompletion(
            model="openai/gemma-4-31b-it", api_base=url, api_key="k", messages=messages, stream=True
        )
        return "".join([chunk.choices[0].delta.content or "" async for chunk in answer])

    server = _Server("gemma-4-31b-it.stream.sse")
    try:
        assert asyncio.run(streamed(server.url)) == "OK"
        assert server.asked[0]["reasoning_effort"] == "minimal"
    finally:
        server.close()

    server = _Server("gemma-4-31b-it.json")
    try:
        answer = litellm.completion(
            model="openai/gemma-4-31b-it", api_base=server.url, api_key="k", messages=messages
        )
        assert answer.choices[0].message.content == "OK"
    finally:
        server.close()
