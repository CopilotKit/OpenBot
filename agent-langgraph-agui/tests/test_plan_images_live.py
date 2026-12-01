"""A real picture, and a real edit of it, on a real ChatGPT plan, through the engine's own routes.

Run by hand, never in CI: it spends the plan's image allowance. Give it a Codex CLI sign-in
(`codex login` writes `~/.codex/auth.json`) and a folder for the pictures:

    OPENBOT_LIVE_CODEX_AUTH=~/.codex/auth.json OPENBOT_LIVE_OUT=/tmp/plan-images \
        python -m pytest agent-langgraph-agui/tests/test_plan_images_live.py -q

The sign-in is only read. Its token is never refreshed, which would rotate the refresh token and
sign the Codex CLI out, so an expired one skips the test instead. Nothing secret is printed.
"""

import base64
import json
import os
import sys
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src import chatgpt_images, main

AUTH = (os.environ.get("OPENBOT_LIVE_CODEX_AUTH") or "").strip()
OUT = (os.environ.get("OPENBOT_LIVE_OUT") or "").strip()
TOKEN = "live-proof-server-token"

pytestmark = [
    pytest.mark.live_chatgpt,
    pytest.mark.skipif(not AUTH or not OUT, reason="needs OPENBOT_LIVE_CODEX_AUTH and OPENBOT_LIVE_OUT"),
]


def _claims(jwt: str) -> dict:
    segment = jwt.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4)))


class ReadOnlySignIn:
    """The Codex CLI's sign-in as a token provider that hands it out and never refreshes it."""

    def __init__(self, path: Path):
        from langchain_openai.chatgpt_oauth import _ChatGPTToken

        tokens = json.loads(path.expanduser().read_text())["tokens"]
        claims = _claims(tokens["access_token"])
        expires = datetime.fromtimestamp(claims["exp"], UTC)
        if expires <= datetime.now(UTC):
            pytest.skip("the sign-in's access token has expired; sign in again with `codex login`")
        self.token = _ChatGPTToken(
            access_token=tokens["access_token"],
            refresh_token="never-used",
            expires_at=expires,
            account_id=tokens.get("account_id"),
            plan_type=claims.get("https://api.openai.com/auth", {}).get("chatgpt_plan_type"),
        )

    def get_token(self):
        return self.token

    async def aget_token(self):
        return self.token

    def get_access_token(self):
        return self.token.access_token

    async def aget_access_token(self):
        return self.token.access_token


@pytest.fixture
def signed_in(monkeypatch):
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    sign_in = ReadOnlySignIn(Path(AUTH))
    monkeypatch.setattr(main, "_plan_token_provider", lambda: (sign_in, None))
    chatgpt_images.PLAN_IMAGES.clear()
    return sign_in


async def call(method, path, body=None):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=main.app), base_url="http://harness", timeout=300
    ) as client:
        return await client.request(method, path, json=body, headers={"x-openbot-agent-token": TOKEN})


@pytest.mark.asyncio
async def test_a_plan_makes_a_landscape_picture_and_then_edits_it(signed_in):
    out = Path(OUT)
    out.mkdir(parents=True, exist_ok=True)
    report = {"planType": signed_in.token.plan_type}

    listing = await call("GET", "/images")
    report["listing"] = listing.json()
    assert listing.json()["data"][0]["id"] == "gpt-image-2"

    made = await call(
        "POST",
        "/images",
        {"prompt": "A small retro teal robot painting a sunset, flat vector illustration", "aspect": "landscape"},
    )
    assert made.status_code == 200, made.text
    image = made.json()["image"]
    picture = base64.b64decode(image["data"])
    (out / "live-landscape.png").write_bytes(picture)
    report["made"] = {k: v for k, v in image.items() if k != "data"} | {"bytes": len(picture)}
    assert image["mimeType"] == "image/png"
    assert image["width"] > image["height"], "the shape asked for in words came back"

    edited = await call(
        "POST",
        "/images",
        {
            "prompt": "Same picture, but the robot wears a red beret.",
            "aspect": "landscape",
            "inputImages": [{"data": image["data"], "mimeType": "image/png"}],
        },
    )
    assert edited.status_code == 200, edited.text
    changed = edited.json()["image"]
    (out / "live-edit.png").write_bytes(base64.b64decode(changed["data"]))
    report["edited"] = {k: v for k, v in changed.items() if k != "data"}
    (out / "live-report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))
