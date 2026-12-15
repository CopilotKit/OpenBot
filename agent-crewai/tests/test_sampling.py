"""No sampling setting a Claude model refuses ever leaves this Bot, on the wire.

Claude 4.7 and later refuse `temperature`, `top_p` and `top_k` with a 400, and a framework can send
one on its own. This Bot sets none, and CrewAI's Anthropic client sends none it isn't given; this
holds that, with a whole run against aimock started strict (shared/strict_aimock.py), which refuses
as Anthropic does, judged by the shared model-call table (`sampling_to_drop`).
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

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


# One run in a process of its own: this Bot wraps httpx's send when it is imported, so it is
# imported once per process, with the model the environment names, as the image starts it.
ONE_RUN = """
import json, sys
from fastapi.testclient import TestClient
from src import main
response = TestClient(main.app).post("/", json=json.loads(sys.argv[1]), headers={main.TOKEN_HEADER: sys.argv[2]})
print(json.dumps({"status": response.status_code, "text": response.text}))
"""


@pytest.mark.parametrize("model", ["claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-6"])
def test_a_claude_run_sends_no_sampling_its_model_refuses(tmp_path, provider, model):
    environment = {
        name: os.environ[name]
        for name in ("HOME", "PATH", "LANG", "SYSTEMROOT", "TMPDIR")
        if name in os.environ
    }
    environment.update(
        MANAGED_AGENT_TOKEN=TOKEN,
        OTEL_SDK_DISABLED="true",
        CREWAI_DISABLE_TELEMETRY="true",
        CREWAI_DISABLE_TRACKING="true",
        CREWAI_TELEMETRY_DISABLED="true",
        CREWAI_STORAGE_DIR=str(tmp_path / "crewai"),
        LITELLM_LOCAL_MODEL_COST_MAP="True",
        BOT_PROVIDER="anthropic",
        BOT_MODEL=model,
        ANTHROPIC_API_KEY="test-key",
        ANTHROPIC_BASE_URL=provider.url,
    )
    finished = subprocess.run(
        [sys.executable, "-c", ONE_RUN, json.dumps(RUN), TOKEN],
        cwd=Path(__file__).resolve().parents[1],
        env=environment,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert finished.returncode == 0, finished.stderr[-2000:]
    response = json.loads(finished.stdout.strip().splitlines()[-1])

    assert response["status"] == 200
    assert '"RUN_ERROR"' not in response["text"]
    assert '"RUN_FINISHED"' in response["text"]
    calls = messages_calls(provider)
    assert calls
    assert [call["response"]["status"] for call in calls] == [200] * len(calls)
    assert refused_sampling_sent(provider) == []
