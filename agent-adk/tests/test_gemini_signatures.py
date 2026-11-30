"""Which model requests `shared/gemini_signatures.py` changes, and which it sends as they were.

The module is shared by the Python engines; its rule is checked once, here, on the requests the
engines send. Each engine's `test_gemini_thought_signature.py` checks a run through it.
"""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from gemini_signatures import GEMINI_SKIP_SIGNATURE, checks_signatures, signed_body

GOOGLE = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
GATEWAY = "http://openbot:3010/api/model-provider/v1/chat/completions"


def chat(model="gemini-3.8-flash", calls=1, signature=None):
    tool_calls = [
        {"id": f"c{n}", "type": "function", "function": {"name": "f", "arguments": "{}"}}
        for n in range(calls)
    ]
    if signature:
        tool_calls[0]["extra_content"] = {"google": {"thought_signature": signature}}
    return json.dumps(
        {
            "model": model,
            "messages": [
                {"role": "user", "content": "hi"},
                {"role": "assistant", "content": None, "tool_calls": tool_calls},
                *({"role": "tool", "tool_call_id": f"c{n}", "content": "{}"} for n in range(calls)),
            ],
        }
    ).encode()


def signatures(body):
    return [
        ((call.get("extra_content") or {}).get("google") or {}).get("thought_signature")
        for message in json.loads(body)["messages"]
        for call in message.get("tool_calls") or []
    ]


@pytest.mark.parametrize(
    "model", ["gemini-3.8-flash", "gemini-4-hydrogen", "models/gemini-3.6-flash", "google/gemini-4-neon"]
)
def test_gemini_3_on_checks_signatures(model):
    assert checks_signatures(model)


@pytest.mark.parametrize(
    "model", ["gemini-2.5-flash", "gemini-1.5-pro", "gemma-4-31b-it", "gpt-5.5", "claude-sonnet-5-5", "", None]
)
def test_other_models_do_not(model):
    assert not checks_signatures(model)


@pytest.mark.parametrize("url", [GOOGLE, GATEWAY])
def test_the_first_call_of_an_unsigned_step_gets_the_placeholder(url):
    assert signatures(signed_body("POST", url, chat(calls=2))) == [GEMINI_SKIP_SIGNATURE, None]


def test_a_real_signature_is_sent_as_it_was():
    assert signed_body("POST", GOOGLE, chat(signature="real")) is None


@pytest.mark.parametrize(
    "url",
    [
        "https://api.openai.com/v1/chat/completions",
        "https://openrouter.ai/api/v1/chat/completions",
        "http://127.0.0.1:11434/v1/chat/completions",
    ],
)
def test_another_provider_is_sent_its_request_as_it_was(url):
    assert signed_body("POST", url, chat()) is None


def test_a_model_that_does_not_check_is_sent_its_request_as_it_was():
    assert signed_body("POST", GOOGLE, chat(model="gemini-2.5-flash")) is None
    assert signed_body("POST", GATEWAY, chat(model="gpt-5.5")) is None


def test_anything_but_a_chat_with_calls_is_sent_as_it_was():
    assert signed_body("GET", GOOGLE, chat()) is None
    assert signed_body("POST", GOOGLE.replace("chat/completions", "embeddings"), chat()) is None
    assert signed_body("POST", GOOGLE, b"not json") is None
    plain = json.dumps({"model": "gemini-3.8-flash", "messages": [{"role": "user", "content": "hi"}]})
    assert signed_body("POST", GOOGLE, plain.encode()) is None
