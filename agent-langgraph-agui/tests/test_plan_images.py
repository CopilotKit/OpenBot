"""Pictures on a signed-in ChatGPT plan: `GET /images` and `POST /images`, end to end.

Every check goes through the engine's own HTTP routes, and is made on what reaches the Codex
backend at its HTTP boundary (the harness's `httpx` client, whose send is replaced for
`chatgpt.com` only, as `test_model_choice.CodexBackend` does for the listing).

The backend's answers are its own, captured on a ChatGPT Pro plan on 2026-11-30
(`fixtures/codex-images/`: the picture shrunk to 48 px, nothing secret ever saved). The refusals a
Pro plan can't be made to give are the shapes openai/codex reads them in:
`UsageErrorBody` (`type`, `code`, `plan_type`, `resets_at`) and the `x-codex-active-limit`,
`x-codex-{primary,secondary}-used-percent` and `-reset-at` headers in
`codex-rs/codex-api/src/api_bridge.rs`, and `content_policy_violation` in
`codex-rs/codex-api/src/error.rs`.
"""

import base64
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest
from langchain_openai.chat_models.codex import _FileChatGPTOAuthTokenProvider
from langchain_openai.chatgpt_oauth import _ChatGPTToken

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src import chatgpt_images, main

TOKEN = "synthetic-server-token"
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "codex-images"


def fixture(name):
    return json.loads((FIXTURES / name).read_text())


GENERATED = fixture("generations-200.json")
EDITED = fixture("edits-200.json")
BAD_TOKEN = fixture("bad-token-401.json")


def answer(captured):
    return captured["status"], captured["headers"], captured["body"]


class CodexImages:
    """`chatgpt.com/backend-api/codex/images/*`, answering as told and recording what it was sent."""

    def __init__(self):
        self.requests = []
        self.reply = answer(GENERATED)

    def install(self, monkeypatch):
        send = httpx.AsyncClient.send

        async def images(client, request, **kwargs):
            if request.url.host != "chatgpt.com":
                return await send(client, request, **kwargs)
            assert client.follow_redirects is False, "the plan's token never follows a redirect"
            self.requests.append(
                {
                    "method": request.method,
                    "path": request.url.path,
                    "headers": dict(request.headers),
                    "body": json.loads(request.content),
                }
            )
            status, headers, body = self.reply
            return httpx.Response(status, headers=headers, json=body, request=request)

        monkeypatch.setattr(httpx.AsyncClient, "send", images)
        return self


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    for name in ["CHATGPT_AUTH_FILE", "LANGCHAIN_CODEX_ORIGINATOR", "OPENAI_API_KEY"]:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    chatgpt_images.PLAN_IMAGES.clear()
    yield
    chatgpt_images.PLAN_IMAGES.clear()


def sign_in(monkeypatch, tmp_path, *, plan_type="plus", account_id="synthetic-account"):
    """A ChatGPT store as Desktop's sign-in writes one (`_write_synthetic_chatgpt_store`'s shape)."""
    store = tmp_path / f"chatgpt-auth-{account_id}.json"
    _FileChatGPTOAuthTokenProvider(path=store)._write_to_disk(
        _ChatGPTToken(
            access_token="synthetic-access",
            refresh_token="synthetic-refresh",
            expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
            account_id=account_id,
            plan_type=plan_type,
            user_id="synthetic-user",
        )
    )
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(store))


@pytest.fixture
def plan(monkeypatch, tmp_path):
    """A desktop signed in to a ChatGPT Plus plan, and the Codex backend's images."""
    sign_in(monkeypatch, tmp_path)
    return CodexImages().install(monkeypatch)


async def call(method, path, *, json_body=None, token=TOKEN):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=main.app), base_url="http://harness"
    ) as client:
        headers = {"x-openbot-agent-token": token} if token else {}
        return await client.request(method, path, json=json_body, headers=headers)


PNG_48 = base64.b64decode(GENERATED["body"]["data"][0]["b64_json"])


# The listing the server's catalog reads.


@pytest.mark.asyncio
async def test_a_paid_plan_offers_gpt_image_2_without_asking_the_backend(plan):
    response = await call("GET", "/images")

    assert response.status_code == 200
    assert response.json() == {
        "object": "list",
        "data": [{"id": "gpt-image-2", "label": "GPT Image 2", "vendor": "openai", "edits": True}],
    }
    assert plan.requests == [], "whether a plan has pictures is read from its sign-in"


@pytest.mark.asyncio
async def test_a_free_plan_offers_no_pictures_and_asks_for_none(monkeypatch, tmp_path):
    sign_in(monkeypatch, tmp_path, plan_type="free")
    backend = CodexImages().install(monkeypatch)

    listing = await call("GET", "/images")
    made = await call("POST", "/images", json_body={"prompt": "a teal robot"})

    assert listing.json() == {
        "object": "list",
        "data": [],
        "unavailable": {"reason": "not_included", "planType": "free"},
    }
    assert made.status_code == 502
    assert made.json()["error"]["reason"] == "no_image_model"
    assert made.json()["error"]["fixUrl"] == "https://chatgpt.com/explore/plus"
    assert backend.requests == []


@pytest.mark.asyncio
async def test_images_needs_the_engine_token_and_a_plan(plan, monkeypatch):
    assert (await call("GET", "/images", token=None)).status_code == 401
    assert (await call("POST", "/images", json_body={"prompt": "x"}, token="wrong")).status_code == 401
    monkeypatch.delenv("CHATGPT_AUTH_FILE")
    assert (await call("GET", "/images")).status_code == 404
    assert (await call("POST", "/images", json_body={"prompt": "x"})).status_code == 404
    assert plan.requests == []


# Making one.


@pytest.mark.asyncio
async def test_a_picture_is_asked_for_as_codex_asks_and_comes_back_as_the_backend_made_it(
    plan, monkeypatch
):
    monkeypatch.setenv("LANGCHAIN_CODEX_ORIGINATOR", "openbot-proof")

    response = await call(
        "POST", "/images", json_body={"prompt": "A small retro teal robot", "aspect": "landscape"}
    )

    assert response.status_code == 200, response.text
    made = response.json()
    assert base64.b64decode(made["image"]["data"]) == PNG_48, "the bytes as the backend sent them"
    assert made["image"]["mimeType"] == "image/png"
    # The size the picture came back at, read from the picture, never the size asked for.
    assert (made["image"]["width"], made["image"]["height"]) == (48, 44)
    assert made["model"] == {"id": "gpt-image-2", "label": "GPT Image 2", "vendor": "openai", "edits": True}
    assert made["generationId"] == GENERATED["body"]["data"][0]["generation_id"]

    [sent] = plan.requests
    assert (sent["method"], sent["path"]) == ("POST", "/backend-api/codex/images/generations")
    assert sent["body"] == {
        "prompt": "A small retro teal robot\n\nMake it a wide landscape image, wider than it is tall.",
        "background": "opaque",
        "model": "gpt-image-2",
        "quality": "auto",
        "size": "auto",
    }
    # The same credentials the plan's answers carry (`_ChatOpenAICodex._build_headers`).
    assert sent["headers"]["authorization"] == "Bearer synthetic-access"
    assert sent["headers"]["chatgpt-account-id"] == "synthetic-account"
    assert sent["headers"]["originator"] == "openbot-proof"
    assert "synthetic-access" not in response.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("aspect", "words"),
    [
        # No shape asked for: the prompt alone, so an edit keeps its picture's shape.
        (None, None),
        ("square", "Make it a square image."),
        ("portrait", "Make it a tall portrait image, taller than it is wide."),
    ],
)
async def test_the_shape_asked_for_goes_into_the_prompt(plan, aspect, words):
    body = {"prompt": "a lighthouse"} | ({"aspect": aspect} if aspect else {})

    assert (await call("POST", "/images", json_body=body)).status_code == 200

    expected = f"a lighthouse\n\n{words}" if words else "a lighthouse"
    assert plan.requests[0]["body"]["prompt"] == expected
    assert plan.requests[0]["body"]["size"] == "auto"


@pytest.mark.asyncio
async def test_a_picture_to_change_makes_it_an_edit_with_the_picture_as_a_data_url(plan):
    plan.reply = answer(EDITED)
    source = base64.b64encode(PNG_48).decode()

    response = await call(
        "POST",
        "/images",
        json_body={
            "prompt": "Same robot, holding a coffee mug.",
            "inputImages": [{"data": source, "mimeType": "image/png"}],
        },
    )

    assert response.status_code == 200, response.text
    assert base64.b64decode(response.json()["image"]["data"]) == base64.b64decode(
        EDITED["body"]["data"][0]["b64_json"]
    )
    [sent] = plan.requests
    assert sent["path"] == "/backend-api/codex/images/edits"
    assert sent["body"]["images"] == [{"image_url": f"data:image/png;base64,{source}"}]
    assert sent["body"]["model"] == "gpt-image-2"
    # No shape asked for: the picture keeps the one it changes.
    assert sent["body"]["prompt"] == "Same robot, holding a coffee mug."


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("body", "words"),
    [
        ({}, "`prompt`"),
        ({"prompt": "   "}, "`prompt`"),
        ({"prompt": "x", "aspect": "wide"}, "`aspect`"),
        ({"prompt": "x", "inputImages": [{"data": "aGk=", "mimeType": "image/gif"}]}, "mimeType"),
        ({"prompt": "x", "inputImages": [{"data": "not base64!", "mimeType": "image/png"}]}, "base64"),
        ({"prompt": "x", "inputImages": [{"data": "aGk=", "mimeType": "image/png"}] * 6}, "at most 5"),
    ],
)
async def test_a_body_it_cannot_send_on_is_refused_before_the_backend(plan, body, words):
    response = await call("POST", "/images", json_body=body)

    assert response.status_code == 400
    assert words in response.json()["error"]
    assert plan.requests == []


# Why a plan made none.


USAGE_NOT_INCLUDED = (
    429,
    {"content-type": "application/json", "x-codex-plan-type": "free"},
    {"error": {"type": "usage_not_included", "plan_type": "free", "message": "Image generation isn't included in your plan."}},
)


@pytest.mark.asyncio
async def test_a_plan_without_pictures_says_so_and_stops_offering_them_for_that_account(
    plan, monkeypatch, tmp_path
):
    plan.reply = USAGE_NOT_INCLUDED

    made = await call("POST", "/images", json_body={"prompt": "a teal robot"})

    assert made.status_code == 502
    assert made.json() == {
        "error": {
            "reason": "no_image_model",
            "message": "Image generation isn't included in your plan.",
            "fixUrl": "https://chatgpt.com/explore/plus",
            "status": 429,
        }
    }
    assert (await call("GET", "/images")).json()["unavailable"] == {
        "reason": "refused",
        "planType": "plus",
    }
    again = await call("POST", "/images", json_body={"prompt": "a teal robot"})
    assert again.json()["error"]["reason"] == "no_image_model"
    assert len(plan.requests) == 1, "the backend is not asked again"

    # Another account signed in is asked afresh.
    sign_in(monkeypatch, tmp_path, account_id="another-account")
    assert (await call("GET", "/images")).json()["data"][0]["id"] == "gpt-image-2"


@pytest.mark.asyncio
async def test_a_used_up_image_allowance_says_when_it_comes_back(plan):
    plan.reply = (
        429,
        {"content-type": "application/json", "x-codex-active-limit": "imagegen_premium"},
        {"error": {"type": "usage_limit_reached", "plan_type": "plus", "resets_at": 1796156853}},
    )

    made = await call("POST", "/images", json_body={"prompt": "a teal robot"})

    assert made.status_code == 502
    assert made.json()["error"] == {
        "reason": "limit_reached",
        "resetsAt": "2026-12-01T20:27:33Z",
        "status": 429,
    }
    assert (await call("GET", "/images")).json()["data"], "a used-up allowance is not a plan without pictures"


@pytest.mark.asyncio
async def test_without_a_reset_time_in_the_error_the_full_windows_reset_is_read(plan):
    headers = {
        key: value
        for key, value in GENERATED["headers"].items()
        if key.startswith("x-codex-")
    } | {
        "content-type": "application/json",
        "x-codex-active-limit": "image_gen",
        "x-codex-primary-used-percent": "100",
        "x-codex-primary-reset-at": "1796156853",
    }
    plan.reply = (429, headers, {"error": {"type": "usage_limit_reached", "plan_type": "plus"}})

    made = await call("POST", "/images", json_body={"prompt": "a teal robot"})

    assert made.json()["error"]["reason"] == "limit_reached"
    assert made.json()["error"]["resetsAt"] == "2026-12-01T20:27:33Z"


@pytest.mark.asyncio
async def test_a_chat_allowance_used_up_is_not_called_the_image_limit(plan):
    plan.reply = (
        429,
        {"content-type": "application/json", "x-codex-active-limit": "codex"},
        {"error": {"type": "usage_limit_reached", "plan_type": "plus"}},
    )

    made = await call("POST", "/images", json_body={"prompt": "a teal robot"})

    assert made.json()["error"]["reason"] == "failed"


@pytest.mark.asyncio
async def test_a_prompt_the_backend_turns_down_is_refused_in_its_own_words(plan):
    plan.reply = (
        400,
        {"content-type": "application/json"},
        {"error": {"code": "content_policy_violation", "message": "This request was rejected by the content policy."}},
    )

    made = await call("POST", "/images", json_body={"prompt": "something it won't draw"})

    assert made.json()["error"] == {
        "reason": "refused",
        "message": "This request was rejected by the content policy.",
        "status": 400,
    }


@pytest.mark.asyncio
async def test_a_sign_in_the_backend_no_longer_takes_asks_for_a_new_one(plan):
    plan.reply = answer(BAD_TOKEN)

    made = await call("POST", "/images", json_body={"prompt": "a teal robot"})

    assert made.json()["error"] == {
        "reason": "auth_required",
        "message": "Could not parse your authentication token. Please try signing in again.",
        "status": 401,
    }


@pytest.mark.asyncio
async def test_a_redirect_is_not_followed_with_the_plans_token(plan):
    plan.reply = (307, {"location": "https://elsewhere.example/steal"}, {})

    made = await call("POST", "/images", json_body={"prompt": "a teal robot"})

    assert made.json()["error"]["reason"] == "failed"
    assert len(plan.requests) == 1


@pytest.mark.asyncio
async def test_an_answer_with_no_picture_in_it_is_a_failure(plan):
    plan.reply = (200, GENERATED["headers"], {**GENERATED["body"], "data": []})

    made = await call("POST", "/images", json_body={"prompt": "a teal robot"})

    assert made.status_code == 502
    assert made.json()["error"]["reason"] == "failed"
