"""No sampling setting a Claude model refuses ever leaves this Bot, on the wire.

Claude 4.7 and later refuse `temperature`, `top_p` and `top_k` with a 400, and a framework can send
one on its own. This Bot sets none, and ADK sends none through LiteLLM unless its agent is given a
`generate_content_config`; this holds that, with a whole run against aimock started strict
(shared/strict_aimock.py), which refuses as Anthropic does, judged by the shared model-call table
(`sampling_to_drop`).
"""

import importlib
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

# LiteLLM's model list as it ships in the locked release, never fetched: no test reads the network.
os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from strict_aimock import messages_calls, refused_sampling_sent, strict_aimock  # noqa: E402

TOKEN = "test-token"
PROMPT = "Say hello"
RUN = {
    "threadId": "thread-1",
    "runId": "run-1",
    "state": {},
    "messages": [{"id": "m1", "role": "user", "content": PROMPT}],
    "tools": [],
    "context": [],
    "forwardedProps": {},
}


@pytest.fixture
def provider():
    with strict_aimock([{"match": {"userMessage": PROMPT}, "response": {"content": "hello"}}]) as server:
        yield server


@pytest.mark.parametrize("model", ["claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-6"])
def test_a_claude_run_sends_no_sampling_its_model_refuses(monkeypatch, provider, model):
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    for key, value in {
        "MANAGED_AGENT_TOKEN": TOKEN,
        "OTEL_SDK_DISABLED": "true",
        "BOT_PROVIDER": "anthropic",
        "BOT_MODEL": model,
        "ANTHROPIC_API_KEY": "test-key",
        "ANTHROPIC_BASE_URL": provider.url,
        "OPENAI_API_KEY": "",
        "OPENAI_BASE_URL": "",
    }.items():
        monkeypatch.setenv(key, value)
    from src import main

    main = importlib.reload(main)
    response = TestClient(main.app).post("/", json=RUN, headers={"x-openbot-agent-token": TOKEN})

    assert response.status_code == 200
    assert '"RUN_ERROR"' not in response.text
    assert '"RUN_FINISHED"' in response.text
    calls = messages_calls(provider)
    assert calls
    assert [call["response"]["status"] for call in calls] == [200] * len(calls)
    assert refused_sampling_sent(provider) == []
