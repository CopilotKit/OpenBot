"""A provider's refusal sent as an error is a refusal, and its failed call is logged in one shape.

FOUND ON STAGING, 12 Dec 2026 (PX-51): a ChatGPT plan answered HTTP 400 "Invalid prompt: your prompt
was flagged as potentially violating our usage policy". It was read as a request OpenBot couldn't
make, never tried again, and logged as its message alone: no type, no code, no request id. The error
here is the OpenAI SDK's own, built from the provider's real answer.
"""

import json

import httpx
import openai

from src.tool_runtime import model_call_failure, provider_declined

FLAGGED = (
    "Invalid prompt: your prompt was flagged as potentially violating our usage policy. "
    "Please try again with a different prompt: "
    "https://platform.openai.com/docs/guides/reasoning#advice-on-prompting"
)


def _openai_error(status: int, body: dict) -> openai.APIStatusError:
    request = httpx.Request("POST", "https://api.openai.com/v1/responses")
    response = httpx.Response(
        status,
        request=request,
        headers={"x-request-id": "req_px51"},
        content=json.dumps(body).encode(),
    )
    return openai.BadRequestError(
        f"Error code: {status} - {body}", response=response, body=body["error"]
    )


def test_openais_flagged_prompt_is_a_refusal_logged_with_its_type_code_and_request_id():
    error = _openai_error(
        400,
        {
            "error": {
                "message": FLAGGED,
                "type": "invalid_request_error",
                "param": None,
                "code": "invalid_prompt",
            }
        },
    )
    assert provider_declined(error) == "usage_policy"
    logged = model_call_failure(error)
    assert {
        key: logged.get(key)
        for key in ("at", "status", "errorType", "errorCode", "requestId", "refusal")
    } == {
        "at": "status",
        "status": 400,
        "errorType": "invalid_request_error",
        "errorCode": "invalid_prompt",
        "requestId": "req_px51",
        "refusal": "usage_policy",
    }


def test_a_request_too_long_is_not_a_refusal():
    error = _openai_error(
        400,
        {
            "error": {
                "message": "This model's maximum context length is 128000 tokens.",
                "type": "invalid_request_error",
                "param": None,
                "code": "context_length_exceeded",
            }
        },
    )
    assert provider_declined(error) is None
    assert model_call_failure(error)["refusal"] is None
