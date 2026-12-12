"""One log line for a model call that failed or was refused: the twin of `model-call-log.ts`.

Every place that sees a model call fail writes the same fields: where the failure was read (`at`:
the answer's status, an error event inside its stream, or no answer), the provider's status, its own
error type and code, its message, the request id it gave the call, and the refusal category where
the provider's refusal shapes say it declined (`model_call_policy.refusal_in_error`).
"""

from __future__ import annotations

import json
from typing import Any

MODEL_CALL_FAILED = "model-call-failed"
_MESSAGE_CHARS = 500


def _text(value: Any) -> str | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return value.strip() if isinstance(value, str) and value.strip() else None


def error_fields_of(body: Any) -> dict[str, str]:
    """The provider's own error type, code and message, in each provider's shape."""
    value = body
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            said = _text(value)
            return {"message": said[:_MESSAGE_CHARS]} if said else {}
    if isinstance(value, list):
        value = value[0] if value else None
    if not isinstance(value, dict):
        return {}
    response = value.get("response") if isinstance(value.get("response"), dict) else None
    if isinstance(value.get("error"), dict):
        error = value["error"]
    elif response and isinstance(response.get("error"), dict):
        error = response["error"]
    else:
        error = value
    error_type = _text(error.get("type")) or _text(error.get("status"))
    if not error_type and error is not value and value.get("type") != "error":
        error_type = _text(value.get("type"))
    found: dict[str, str] = {}
    if error_type:
        found["errorType"] = error_type
    code = _text(error.get("code"))
    if code:
        found["errorCode"] = code
    message = _text(error.get("message")) or _text(value.get("message"))
    if message:
        found["message"] = message[:_MESSAGE_CHARS]
    return found


def request_id_of(headers: Any) -> str | None:
    """The request id a provider's answer names, by the headers the providers send it in."""
    if headers is None:
        return None
    for name in ("x-request-id", "request-id", "x-amzn-requestid"):
        value = headers.get(name)
        if isinstance(value, str) and value.strip():
            return value.strip()[:200]
    return None


def model_call_failure_line(failure: dict[str, Any]) -> str:
    """The line, as JSON: the fields that were said, the message held to its length."""
    out: dict[str, Any] = {"type": MODEL_CALL_FAILED}
    for name, value in failure.items():
        if value is None or value == "":
            continue
        out[name] = value[:_MESSAGE_CHARS] if name == "message" and isinstance(value, str) else value
    return json.dumps(out, separators=(",", ":"))
