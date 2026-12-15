"""The AG-UI capabilities this harness declares, as OpenBot reads them.

OpenBot asks `GET <endpoint>/capabilities` with the headers every run carries, and plans a Bot whose
harness searches its own tools (Claude Code's `ToolSearch`) by the `openbot.searchesOwnTools`
declaration there. Declared, a Bot on this harness is planned the same whoever runs it; behind the
token like any other route, so nobody without it learns what the harness is.
"""

import asyncio
import importlib
import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

TOKEN = "valid-test-token"


@pytest.fixture
def app(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "synthetic-test-key")
    monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
    monkeypatch.delenv("ANTHROPIC_MODEL", raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    from src import main

    return importlib.reload(main).app


def _get(app, path, headers):
    async def send():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://harness") as client:
            return await client.get(path, headers=headers)

    return asyncio.run(send())


def test_declares_what_it_does(app):
    response = _get(app, "/capabilities", {"x-openbot-agent-token": TOKEN})
    assert response.status_code == 200
    custom = response.json()["custom"]
    assert custom["openbot.searchesOwnTools"] == {"version": 1}
    assert custom["openbot.contextRoom"] == {"self": True}
    # Claude Code's default model, a native-1M model, when the deployment names none.
    assert custom["openbot.contextWindow"]["tokens"] >= 1_000_000


def test_the_declaration_is_behind_the_token(app):
    assert _get(app, "/capabilities", {}).status_code == 401
