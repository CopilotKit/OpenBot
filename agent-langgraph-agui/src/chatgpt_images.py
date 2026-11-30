"""Pictures made on a signed-in ChatGPT plan, through the same Codex backend its answers come from.

A ChatGPT plan includes image generation on every paid plan (Plus, Pro, Business, Enterprise, Edu)
and not on Free ("Image generation isn't available on the Free plan", learn.chatgpt.com/docs/pricing).
The plan's token stays here, in this engine: OpenBot's server asks `GET /images` whether the plan
can make pictures and `POST /images` for one, with the engine's own access token, and gets bytes
back. The server never sees the plan's token.

THE CALL IS CODEX'S OWN. The Codex CLI makes a picture by posting to the Images API under its
backend address, `{CHATGPT_CODEX_BASE_URL}/images/generations`, or `/images/edits` with the input
images as data URLs (openai/codex `codex-rs/ext/image-generation/src/tool.rs` and
`codex-rs/codex-api/src/endpoint/images.rs`), with the same bearer, `ChatGPT-Account-Id` and
`originator` the plan's answers carry (`_ChatOpenAICodex._build_headers`). The body is the one the
CLI sends: `gpt-image-2`, an opaque background, `quality` and `size` left to the backend.

WHAT THE BACKEND DECIDES, MEASURED ON A PRO PLAN (2026-11-30). It chose the size, the quality and
the format itself whatever it was asked: `size: 1536x1024`, `quality: high` and `output_format:
webp` came back as a 1312x1199 low-quality PNG. So the shape a person asks for goes into the prompt,
and the size reported is the one the picture came back at. The answer does not name the model.

WHY A PLAN CAN'T MAKE ONE, as the backend says it (openai/codex `codex-rs/codex-api/src/api_bridge.rs`,
`UsageErrorBody`): a 429 whose `error.type` (or `code`) is `usage_not_included` is a plan that does
not include it; `usage_limit_reached`, with `x-codex-active-limit: image_gen` or `imagegen_premium`,
is a plan whose image allowance is used up until `error.resets_at`; a `content_policy_violation` is
a prompt the backend turned down; a 401 is a sign-in it no longer takes.
"""

from __future__ import annotations

import base64
import binascii
import logging
import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime

import httpx

logger = logging.getLogger(__name__)

# `CHATGPT_CODEX_BASE_URL` in langchain_openai/chat_models/codex.py, with the Images API paths the
# Codex CLI posts to. Spelled out for the reason `chatgpt_models.CODEX_MODELS_URL` is.
CODEX_IMAGES_URL = "https://chatgpt.com/backend-api/codex/images"

# The model Codex asks for (`IMAGE_MODEL` in codex-rs/ext/image-generation/src/tool.rs), and the
# name a person reads. The backend's answer names no model of its own.
IMAGE_MODEL = "gpt-image-2"
IMAGE_LABEL = "GPT Image 2"
IMAGE_VENDOR = "openai"

# Codex sends at most five pictures to edit (`MAX_EDIT_IMAGES`).
MAX_INPUT_IMAGES = 5
# OpenAI's Images API takes up to 50 MB per input picture; well under it, a picture a person
# attached or one made here (about 1.5 MB) passes.
MAX_INPUT_IMAGE_BYTES = 20 * 1024 * 1024
# gpt-image models take prompts up to 32,000 characters.
MAX_PROMPT_CHARS = 32_000
INPUT_MIME_TYPES = frozenset({"image/png", "image/jpeg", "image/webp"})

# A picture takes 12 to 20 seconds on a Pro plan; a slow one is waited for well past that.
REQUEST_TIMEOUT_SECONDS = 240

# A plan the backend said does not include pictures is not offered them again for this long, unless
# the plan or the account signed in changes first: the same six hours the model listing is trusted.
REFUSAL_SECONDS = 6 * 60 * 60

ASPECTS = {
    "square": "Make it a square image.",
    "portrait": "Make it a tall portrait image, taller than it is wide.",
    "landscape": "Make it a wide landscape image, wider than it is tall.",
}

# The plan types the backend has no pictures for. Codex keeps the tool from a Free plan itself
# (`image_generation_available` in codex-rs/core/src/tools/spec_plan.rs, `PlanType::Free`).
NOT_INCLUDED_PLANS = frozenset({"free"})

# Where a plan without pictures is upgraded: the address Codex names for `usage_not_included`
# (codex-rs/protocol/src/error.rs).
UPGRADE_URL = "https://chatgpt.com/explore/plus"

_IMAGE_LIMITS = frozenset({"image_gen", "imagegen_premium"})
_REFUSAL_CODES = frozenset(
    {"content_policy_violation", "moderation_blocked", "cyber_policy", "bio_policy"}
)


class ImageRequestError(ValueError):
    """The request to this engine was not one it can send on. Its message says what was wrong."""


@dataclass(frozen=True)
class InputImage:
    data: bytes
    mime_type: str


@dataclass(frozen=True)
class ImageRequest:
    prompt: str
    # None: no shape asked for. An edit then keeps the shape of the picture it changes.
    aspect: str | None = None
    input_images: tuple[InputImage, ...] = ()


@dataclass(frozen=True)
class MadeImage:
    data: bytes
    mime_type: str
    width: int | None
    height: int | None
    generation_id: str | None

    def as_entry(self) -> dict:
        image: dict = {"data": base64.b64encode(self.data).decode(), "mimeType": self.mime_type}
        if self.width and self.height:
            image["width"] = self.width
            image["height"] = self.height
        entry: dict = {"image": image, "model": model_entry()}
        if self.generation_id:
            entry["generationId"] = self.generation_id
        return entry


class ImageFailure(Exception):
    """Why the plan made no picture.

    `reason` is one of:
    - `no_image_model`: the plan does not include pictures.
    - `limit_reached`: the plan's image allowance is used up; `resets_at` says until when, if known.
    - `refused`: the backend turned the prompt down.
    - `auth_required`: the plan's sign-in has to be done again.
    - `failed`: anything else.

    `message` is the backend's own words where it gave any, never a token.
    """

    def __init__(
        self,
        reason: str,
        message: str | None = None,
        resets_at: str | None = None,
        status: int | None = None,
    ):
        super().__init__(reason)
        self.reason = reason
        self.message = message
        self.resets_at = resets_at
        self.status = status

    def as_entry(self) -> dict:
        error: dict = {"reason": self.reason}
        if self.message:
            error["message"] = self.message
        if self.resets_at:
            error["resetsAt"] = self.resets_at
        if self.reason == "no_image_model":
            error["fixUrl"] = UPGRADE_URL
        if self.status is not None:
            error["status"] = self.status
        return {"error": error}


def model_entry() -> dict:
    return {"id": IMAGE_MODEL, "label": IMAGE_LABEL, "vendor": IMAGE_VENDOR, "edits": True}


def parse_request(body) -> ImageRequest:
    """`POST /images`'s body: `{prompt, aspect?, inputImages?: [{data, mimeType}]}`."""
    if not isinstance(body, dict):
        raise ImageRequestError("The body must be a JSON object.")
    prompt = body.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise ImageRequestError("`prompt` must be a non-empty string.")
    if len(prompt) > MAX_PROMPT_CHARS:
        raise ImageRequestError(f"`prompt` must be at most {MAX_PROMPT_CHARS} characters.")
    aspect = body.get("aspect")
    if aspect is not None and aspect not in ASPECTS:
        raise ImageRequestError("`aspect` must be square, portrait or landscape.")
    raw_images = body.get("inputImages") or []
    if not isinstance(raw_images, list):
        raise ImageRequestError("`inputImages` must be a list.")
    if len(raw_images) > MAX_INPUT_IMAGES:
        raise ImageRequestError(f"`inputImages` takes at most {MAX_INPUT_IMAGES} pictures.")
    images = []
    for index, raw in enumerate(raw_images):
        if not isinstance(raw, dict):
            raise ImageRequestError(f"`inputImages[{index}]` must be an object.")
        mime_type = raw.get("mimeType")
        if mime_type not in INPUT_MIME_TYPES:
            raise ImageRequestError(
                f"`inputImages[{index}].mimeType` must be image/png, image/jpeg or image/webp."
            )
        data = raw.get("data")
        if not isinstance(data, str):
            raise ImageRequestError(f"`inputImages[{index}].data` must be base64.")
        try:
            decoded = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError) as error:
            raise ImageRequestError(f"`inputImages[{index}].data` must be base64.") from error
        if not decoded or len(decoded) > MAX_INPUT_IMAGE_BYTES:
            raise ImageRequestError(
                f"`inputImages[{index}]` must be a picture of at most 20 MB."
            )
        images.append(InputImage(data=decoded, mime_type=mime_type))
    return ImageRequest(prompt=prompt.strip(), aspect=aspect, input_images=tuple(images))


def prompt_for(request: ImageRequest) -> str:
    """The prompt as the backend is sent it. It picks the size itself, so the shape goes in words.

    With no shape asked for, the prompt alone: an edit keeps the picture's own shape.
    """
    if request.aspect is None:
        return request.prompt
    return f"{request.prompt}\n\n{ASPECTS[request.aspect]}"


def body_for(request: ImageRequest) -> tuple[str, dict]:
    """The path and body Codex sends for this request (`request_for_call_args`)."""
    body: dict = {
        "prompt": prompt_for(request),
        "background": "opaque",
        "model": IMAGE_MODEL,
        "quality": "auto",
        "size": "auto",
    }
    if not request.input_images:
        return "generations", body
    images = [
        {"image_url": f"data:{image.mime_type};base64,{base64.b64encode(image.data).decode()}"}
        for image in request.input_images
    ]
    return "edits", {"images": images, **body}


def mime_type_of(data: bytes) -> str | None:
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def png_size(data: bytes) -> tuple[int | None, int | None]:
    """A PNG's width and height, from its header chunk. The backend sends PNG."""
    if data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR" and len(data) >= 24:
        return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    return None, None


def _error_object(response: httpx.Response) -> dict:
    try:
        body = response.json()
    except ValueError:
        return {}
    if not isinstance(body, dict):
        return {}
    error = body.get("error")
    if isinstance(error, dict):
        return error
    # The backend's own refusals of a sign-in answer `{"detail": "..."}`.
    detail = body.get("detail")
    return {"message": detail} if isinstance(detail, str) else {}


def _iso(seconds) -> str | None:
    if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or seconds <= 0:
        return None
    try:
        return datetime.fromtimestamp(seconds, UTC).isoformat().replace("+00:00", "Z")
    except (OverflowError, OSError, ValueError):
        return None


def _resets_at(error: dict, headers: httpx.Headers) -> str | None:
    """When the image allowance comes back: the error's `resets_at`, else the window that is full.

    The same order Codex reads it in (`usage_limit_failure` in ext/image-generation/src/tool.rs).
    """
    at = _iso(error.get("resets_at"))
    if at:
        return at
    full = []
    for window in ("primary", "secondary"):
        try:
            used = float(headers.get(f"x-codex-{window}-used-percent") or "")
            reset = int(headers.get(f"x-codex-{window}-reset-at") or "")
        except ValueError:
            continue
        if used >= 100:
            full.append(reset)
    return _iso(max(full)) if full else None


def failure_of(response: httpx.Response) -> ImageFailure:
    """Why the backend made no picture, read from its answer."""
    error = _error_object(response)
    kinds = {value for value in (error.get("type"), error.get("code")) if isinstance(value, str)}
    message = error.get("message") if isinstance(error.get("message"), str) else None
    status = response.status_code
    if "usage_not_included" in kinds:
        return ImageFailure("no_image_model", message, status=status)
    if "usage_limit_reached" in kinds:
        limit = response.headers.get("x-codex-active-limit")
        if limit is None or limit in _IMAGE_LIMITS:
            return ImageFailure(
                "limit_reached", message, _resets_at(error, response.headers), status
            )
        return ImageFailure("failed", message, status=status)
    if kinds & _REFUSAL_CODES:
        return ImageFailure("refused", message, status=status)
    if status == 401:
        return ImageFailure("auth_required", message, status=status)
    return ImageFailure("failed", message, status=status)


class PlanImageAccess:
    """Whether this plan makes pictures: not on a Free plan, nor after the backend said it doesn't.

    The backend's word is remembered for the plan and account it was said about, so signing in to
    another account, or the plan changing, asks again at once.
    """

    def __init__(self):
        self.clear()

    def clear(self):
        self._refused: tuple[str | None, str | None, float] | None = None

    def refused(self, token) -> None:
        self._refused = (token.account_id, token.plan_type, time.monotonic())

    def unavailable(self, token) -> str | None:
        """Why this plan makes no pictures now, or None when it does."""
        if (token.plan_type or "").lower() in NOT_INCLUDED_PLANS:
            return "not_included"
        if self._refused:
            account, plan, at = self._refused
            if (
                (account, plan) == (token.account_id, token.plan_type)
                and time.monotonic() - at < REFUSAL_SECONDS
            ):
                return "refused"
            self._refused = None
        return None


PLAN_IMAGES = PlanImageAccess()


def _http_client() -> httpx.AsyncClient:
    # Redirects must never carry the plan's token anywhere else.
    return httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS, follow_redirects=False)


async def _headers(token) -> dict[str, str]:
    from langchain_openai.chat_models.codex import (
        ACCOUNT_ID_HEADER,
        ORIGINATOR_HEADER,
        _default_originator,
    )

    headers = {"Authorization": f"Bearer {token.access_token}", "Accept": "application/json"}
    if token.account_id:
        headers[ACCOUNT_ID_HEADER] = token.account_id
    originator = _default_originator()
    if originator:
        headers[ORIGINATOR_HEADER] = originator
    return headers


async def availability(token_provider) -> dict:
    """`GET /images`: the plan's image model, or none and why."""
    token = await token_provider.aget_token()
    why = PLAN_IMAGES.unavailable(token)
    if why:
        entry: dict = {"object": "list", "data": [], "unavailable": {"reason": why}}
        if token.plan_type:
            entry["unavailable"]["planType"] = token.plan_type
        return entry
    return {"object": "list", "data": [model_entry()]}


async def make_image(token_provider, request: ImageRequest) -> MadeImage:
    """One picture on the plan, or an `ImageFailure` saying why not."""
    from langchain_openai.chatgpt_oauth import _ChatGPTOAuthRefreshError

    try:
        token = await token_provider.aget_token()
    except _ChatGPTOAuthRefreshError:
        raise ImageFailure("auth_required") from None
    why = PLAN_IMAGES.unavailable(token)
    if why:
        raise ImageFailure("no_image_model")
    path, body = body_for(request)
    try:
        async with _http_client() as client:
            response = await client.post(
                f"{CODEX_IMAGES_URL}/{path}", json=body, headers=await _headers(token)
            )
    except httpx.HTTPError as error:
        # The type only: an HTTP error's text names the URL.
        logger.warning("The ChatGPT plan's image request failed (%s).", type(error).__name__)
        raise ImageFailure("failed") from None
    if response.status_code != 200:
        failure = failure_of(response)
        if failure.reason == "no_image_model":
            PLAN_IMAGES.refused(token)
        logger.warning(
            "The ChatGPT plan made no picture: HTTP %s, %s.", response.status_code, failure.reason
        )
        raise failure
    try:
        payload = response.json()
        item = payload["data"][0]
        data = base64.b64decode(item["b64_json"], validate=True)
    except (ValueError, KeyError, IndexError, TypeError, binascii.Error):
        raise ImageFailure("failed", "The image came back empty.") from None
    mime_type = mime_type_of(data)
    if not mime_type:
        raise ImageFailure("failed", "The image came back in a format OpenBot can't show.")
    width, height = png_size(data)
    if width is None:
        width, height = _size_field(payload.get("size"))
    generation_id = item.get("generation_id")
    return MadeImage(
        data=data,
        mime_type=mime_type,
        width=width,
        height=height,
        generation_id=generation_id if isinstance(generation_id, str) else None,
    )


def _size_field(size) -> tuple[int | None, int | None]:
    match = re.fullmatch(r"(\d+)x(\d+)", size) if isinstance(size, str) else None
    return (int(match[1]), int(match[2])) if match else (None, None)
