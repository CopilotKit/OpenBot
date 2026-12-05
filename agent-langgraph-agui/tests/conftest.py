"""Make harness imports independent of pytest's working directory and test order."""

import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def pytest_configure(config):
    config.addinivalue_line(
        "markers",
        "live_chatgpt: reaches the real chatgpt.com on a plan someone signed in to; "
        "skipped unless that sign-in is given",
    )


@pytest.fixture(autouse=True)
def _short_retry_waits():
    """A step asked again after a passing failure waits milliseconds, not Claude Code's 500 ms
    doubling to 32 s, so a test whose provider keeps failing does not wait minutes. A wait the
    provider asks for (`retry-after-ms`) is still kept to exactly (model_retries.py)."""
    try:
        from src import model_retries
    except ImportError:
        yield
        return
    restore = model_retries.use_retry_timing(first_wait_ms=1, longest_wait_ms=4)
    yield
    restore()


@pytest.fixture(autouse=True)
def _no_real_chatgpt_backend(monkeypatch, request):
    """No test reaches chatgpt.com, and no test sees another's ChatGPT plan listing.

    A test with a ChatGPT store reads the plan's model listing before it answers. One that serves
    a fake Codex backend (`test_model_choice.CodexBackend`) answers it; any other is refused here,
    which the harness treats as a listing it cannot read. A `live_chatgpt` test, run by hand with a
    real sign-in, is the one exception.
    """
    from src import chatgpt_models

    chatgpt_models.PLAN_MODELS.clear()
    if request.node.get_closest_marker("live_chatgpt"):
        yield
        chatgpt_models.PLAN_MODELS.clear()
        return
    send = httpx.AsyncClient.send

    async def refuse_chatgpt(self, request, **kwargs):
        if request.url.host == "chatgpt.com":
            raise httpx.ConnectError("chatgpt.com is not reachable from tests", request=request)
        return await send(self, request, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "send", refuse_chatgpt)
    yield
    chatgpt_models.PLAN_MODELS.clear()
