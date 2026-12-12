"""Which OpenAI-wire API a Python Bot calls a model on, held to the cases the TypeScript rule is.

`openai_api` in shared/model_providers.py decides it for every Python Bot (AG2, Pydantic AI,
Microsoft Agent Framework, Langroid): an OpenAI model that takes tools only on the Responses API,
and a provider whose own row in shared/model-call-policy.json moved to it (xAI, which lists Chat
Completions as deprecated). `shared/tests/openai-api.test.ts` holds `openAIApiOn` to the same file,
so an engine in either language picks the same API for one connection.
"""

import json
import sys
from pathlib import Path

import pytest

SHARED = Path(__file__).resolve().parents[2] / "shared"

sys.path.insert(0, str(SHARED))
from model_call_policy import route_for  # noqa: E402
from model_providers import openai_api, stateless_fields  # noqa: E402

CASES = json.loads((SHARED / "fixtures" / "openai-api-cases.json").read_text())["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["why"] for c in CASES])
def test_the_api_and_the_stateless_fields_are_the_typescript_rules(case):
    env = {"OPENAI_BASE_URL": case["base_url"]} if case["base_url"] else {}
    assert openai_api(case["model"], env) == case["api"]
    route = route_for(base_url=case["base_url"], provider="openai", model=case["model"])
    assert stateless_fields(route) == case["stateless"]


def test_an_operator_choice_still_wins_for_every_model():
    xai = {"OPENAI_BASE_URL": "https://api.x.ai/v1"}
    assert openai_api("grok-4.7", {**xai, "COPILOTKIT_OPENAI_API": "chat"}) == "chat"
    assert openai_api("gpt-4.1-mini", {"COPILOTKIT_OPENAI_API": "responses"}) == "responses"
