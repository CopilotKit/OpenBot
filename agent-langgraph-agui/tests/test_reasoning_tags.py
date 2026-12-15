"""Gemma 4's thinking kept out of the answer LangChain's `ChatOpenAI` reads, on OpenAI's SDK 3 (httpx2).

The rule itself (`shared/reasoning_tags.py`) is checked in `agent-langroid/tests/test_reasoning_tags.py`;
this is the engine whose OpenAI SDK sends through `httpx2`, driven the way the engine drives it
(`ChatOpenAI`, streamed and whole), against Google's recorded answers
(`shared/fixtures/reasoning-tags`). The hook is installed as every engine installs it, by
`run_model_key.install()`.

Before the hook: the model's answer is `<thought>…</thought>OK`.
"""

import asyncio
import json
import sys
from pathlib import Path

SHARED = Path(__file__).resolve().parents[2] / "shared"
sys.path.insert(0, str(SHARED))

import run_model_key  # noqa: E402

run_model_key.install()

import httpx2  # noqa: E402
from langchain_openai import ChatOpenAI  # noqa: E402

FIXTURES = SHARED / "fixtures" / "reasoning-tags"
GOOGLE = "https://generativelanguage.googleapis.com/v1beta/openai/"


class Google:
    """Google's endpoint, answering a recorded answer in network-sized pieces; keeps what it was asked."""

    def __init__(self, name: str):
        self.name = name
        self.asked: list[dict] = []

    def _answer(self, request):
        self.asked.append(json.loads(request.content))
        data = (FIXTURES / self.name).read_bytes()
        kind = "application/json" if self.name.endswith(".json") else "text/event-stream"
        return {"content-type": kind}, [data[at : at + 29] for at in range(0, len(data), 29)]

    def client(self):
        def handle(request):
            headers, pieces = self._answer(request)
            return httpx2.Response(200, headers=headers, content=iter(pieces))

        return httpx2.Client(transport=httpx2.MockTransport(handle))

    def async_client(self):
        async def handle(request):
            headers, pieces = self._answer(request)

            async def body():
                for piece in pieces:
                    yield piece

            return httpx2.Response(200, headers=headers, content=body())

        return httpx2.AsyncClient(transport=httpx2.MockTransport(handle))


def model(google: Google, **kwargs) -> ChatOpenAI:
    return ChatOpenAI(
        model="gemma-4-31b-it",
        base_url=GOOGLE,
        api_key="k",
        http_client=google.client(),
        http_async_client=google.async_client(),
        max_retries=0,
        **kwargs,
    )


def test_chat_openai_streams_ok_and_asks_for_minimal():
    google = Google("gemma-4-31b-it.stream.sse")
    said = "".join(chunk.content for chunk in model(google, streaming=True).stream("Reply with OK."))
    assert said == "OK"
    assert google.asked[0]["reasoning_effort"] == "minimal"

    google = Google("gemma-4-26b-a4b-it.stream.sse")

    async def astream():
        return "".join([chunk.content async for chunk in model(google).astream("Reply with OK.")])

    said = asyncio.run(astream())
    assert said.strip() and "<thought" not in said


def test_chat_openai_reads_a_whole_answer_ok():
    google = Google("gemma-4-31b-it.json")
    assert model(google).invoke("Reply with OK.").content == "OK"
    google = Google("gemma-4-31b-it.json")
    assert asyncio.run(model(google).ainvoke("Reply with OK.")).content == "OK"
