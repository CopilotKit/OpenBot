"""A LONG JOB SENDS ITS EARLIER STEPS TO THE MODEL AS REAL TOOL CALLS AND RESULTS.

Every step of a job is a run of its own, so every run hands the model the whole thread back. The
LlamaIndex AG-UI package (`llama-index-protocols-ag-ui`, 0.7.0 and every release before it) turns
each earlier tool call into `<tool_call><name>...</name></tool_call>` text in an assistant message,
and each result into a plain user message. Live, Claude Sonnet 5.5 on a 30-step job read two or
three steps of that, then stopped calling tools and never answered. Upstream: run-llama/llama_index
issue 23500, fix in pull request 23501, not released.

Driven as the server drives a job, with real LiteLLM and a scripted provider, and read where it
matters: what each request to the provider carries, and the thread the person sees.
"""

import json

import pytest

from long_job import run_job
from harness_contract import anthropic_environment, openai_environment
from progress_reminder_contract import ANSWER, TOOL, call_id, result_of

STEPS = 8


def _anthropic_history(body):
    """Each earlier step as the request carries it: (call id, name, input) and (result id, text)."""
    calls, results = [], []
    for message in body["messages"]:
        content = message["content"]
        if isinstance(content, str):
            continue
        for block in content:
            if block.get("type") == "tool_use":
                assert message["role"] == "assistant", message
                calls.append((block["id"], block["name"], block["input"]))
            elif block.get("type") == "tool_result":
                assert message["role"] == "user", message
                text = block["content"]
                if not isinstance(text, str):
                    text = "".join(part.get("text", "") for part in text)
                results.append((block["tool_use_id"], text))
    return calls, results


def _openai_history(body):
    calls, results = [], []
    for message in body["messages"]:
        for call in message.get("tool_calls") or []:
            assert message["role"] == "assistant", message
            calls.append(
                (call["id"], call["function"]["name"], json.loads(call["function"]["arguments"]))
            )
        if message["role"] == "tool":
            results.append((message["tool_call_id"], message["content"]))
    return calls, results


@pytest.mark.parametrize(
    "environment,model,history",
    [
        (anthropic_environment, "claude-sonnet-5-5", _anthropic_history),
        (openai_environment, "gpt-5.5", _openai_history),
    ],
)
def test_every_earlier_step_reaches_the_model_as_a_tool_call_and_its_result(
    monkeypatch, environment, model, history
):
    bodies, streamed, thread = run_job(monkeypatch, environment, model, STEPS)

    for index, body in enumerate(bodies):
        sent = json.dumps(body["messages"])
        assert "<tool_call>" not in sent, f"request {index} carries a call as text"
        # A step that only called a tool is sent as just that call, never with words the model
        # did not say (LiteLLM writes an empty turn to Claude as "[System: Empty message ...]").
        assert "sanitised" not in sent, f"request {index} puts words in the model's mouth"
        for message in body["messages"]:
            if message["role"] == "assistant":
                content = message.get("content")
                assert not content or all(
                    block.get("type") != "text" for block in content if isinstance(block, dict)
                ), f"request {index}: {message}"
        calls, results = history(body)
        # Request N is sent after steps 1 to N: each as the model's own call, then its answer.
        assert calls == [
            (call_id(step), TOOL["name"], {"id": f"R{step}"}) for step in range(1, index + 1)
        ], f"request {index}"
        assert results == [(call_id(step), result_of(step)) for step in range(1, index + 1)], (
            f"request {index}"
        )

    # The job ends with the answer, and the person's thread keeps each call as it was made.
    assert ANSWER in streamed[-1]
    assert thread[-1]["role"] == "assistant" and thread[-1]["content"] == ANSWER
    made = [
        (call["id"], call["function"]["name"], json.loads(call["function"]["arguments"]))
        for message in thread
        if message["role"] == "assistant"
        for call in message.get("toolCalls") or []
    ]
    assert made == [(call_id(step), TOOL["name"], {"id": f"R{step}"}) for step in range(1, STEPS + 1)]
    assert "<tool_call>" not in json.dumps(thread)
