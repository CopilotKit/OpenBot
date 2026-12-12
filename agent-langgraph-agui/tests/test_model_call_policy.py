"""The model-call policy, read from Python the way the TypeScript engines and the gateway read it.

`shared/model-call-policy.json` is one table; `shared/model-call-policy.ts` and
`shared/model_call_policy.py` each read it. This test holds the Python reader to the same real calls
the TypeScript test holds its reader to (`shared/fixtures/model-call-routes.json`), so a Python Bot
and the gateway never pick different routes for one connection. A wrong file is loaded in a
subprocess against a copy in `tmp_path`, so a refusal cannot leave a half-loaded module behind, and
the words asserted are the words the TypeScript reader says for the same file.
"""

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SHARED = Path(__file__).resolve().parents[2] / "shared"

sys.path.insert(0, str(SHARED))
from model_call_policy import (
    CONTEXT_ROOM,
    MODEL_CALL_ROUTES,
    family_of,
    marks_apply,
    min_cacheable_tokens,
    model_family,
    price_cliff,
    refusal_in_answer,
    refusal_in_error,
    route_for,
    sampling_taken,
    sampling_to_drop,
)

REFUSALS = json.loads(
    (SHARED / "fixtures" / "model-refusals.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize(
    "case", REFUSALS["errors"], ids=[case["name"] for case in REFUSALS["errors"]]
)
def test_a_providers_refusal_as_an_error(case):
    found = refusal_in_error(case["status"], case["body"])
    assert (found or {}).get("category") == case["expect"]
    assert (found is not None) == (case["expect"] is not None)
    # OpenAI's flagged prompt is tried again as sent, then without carried reasoning; others stand.
    if case["expect"] == "usage_policy":
        assert found["retry"] == ["as_sent", "without_reasoning"]
    elif found is not None:
        assert "retry" not in found


@pytest.mark.parametrize(
    "case", REFUSALS["answers"], ids=[case["name"] for case in REFUSALS["answers"]]
)
def test_a_providers_refusal_in_its_answer(case):
    found = refusal_in_answer(case["answer"])
    refused = case.get("refused", case["expect"] is not None)
    assert (found is not None) == refused
    assert (found or {}).get("category") == case["expect"]
    if "explanation" in case:
        assert (found or {}).get("explanation") == case["explanation"]


_ROUTES_FIXTURE = json.loads(
    (SHARED / "fixtures" / "model-call-routes.json").read_text(encoding="utf-8")
)
CASES = _ROUTES_FIXTURE["cases"]
SAMPLING_CASES = _ROUTES_FIXTURE["sampling"]


@pytest.mark.parametrize("case", SAMPLING_CASES, ids=[case["name"] for case in SAMPLING_CASES])
def test_the_sampling_settings_a_model_takes(case):
    """The same calls the TypeScript reader is held to: Agno's temperature 0.7 to Claude Mythos 5.2
    went out because LiteLLM's model list did not know the model, and Anthropic refuses it."""
    taken = sampling_taken(case["model"], case.get("api_version"), case["sent"], case.get("route"))
    assert taken["takes"] == case["takes"]
    dropped = sampling_to_drop(case["model"], case["sent"], case.get("api_version"), case.get("route"))
    assert dropped == case["drop"]


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_the_route_a_real_call_takes(case):
    route = route_for(
        sign_in=case.get("sign_in"),
        base_url=case.get("base_url"),
        provider=case.get("provider"),
        model=case.get("model"),
    )
    assert route["id"] == case["route"]
    if "min_cacheable_tokens" in case:
        assert (
            min_cacheable_tokens(route, case.get("model"))
            == case["min_cacheable_tokens"]
        )
    if "price_cliff_tokens" in case:
        cliff = price_cliff(route, case.get("model"))
        assert (
            cliff is not None
            and cliff["above_input_tokens"] == case["price_cliff_tokens"]
        )
    if "marks_apply" in case:
        assert marks_apply(route, case.get("model")) is case["marks_apply"]
    if "family_cache" in case:
        family = model_family(route, case.get("model"))
        assert family is not None and family["cache"] == case["family_cache"]


def test_a_route_that_extends_another_keeps_what_it_does_not_say():
    plan = MODEL_CALL_ROUTES["chatgpt-plan"]
    api = MODEL_CALL_ROUTES["openai-api"]
    assert plan["wire"] == "openai.responses"
    assert plan["reasoning"] == api["reasoning"]
    assert plan["cache"]["session_headers"] == [
        "session-id",
        "thread-id",
        "x-client-request-id",
    ]
    assert plan["tools"]["defer_field"] is None
    assert plan["speed_tier"] is None


def test_a_step_with_tools_off_keeps_the_tool_list_on_every_route():
    """The same rule the TypeScript table gives (shared/tests/model-call-policy.test.ts)."""
    assert MODEL_CALL_ROUTES["openai-api"]["tools"]["off_step"] == "tool_choice_none"
    assert MODEL_CALL_ROUTES["chatgpt-plan"]["tools"]["off_step"] == "tool_choice_none"
    for route_id in (
        "anthropic-api",
        "claude-plan",
        "bedrock-claude",
        "bedrock-other",
        "gemini-api",
        "xai-api",
        "openai-compatible",
        "compat-claude",
        "compat-gemini",
    ):
        assert MODEL_CALL_ROUTES[route_id]["tools"]["off_step"] == "keep_and_refuse"


def test_claude_on_bedrock_is_the_anthropic_row_except_where_bedrock_differs():
    bedrock = MODEL_CALL_ROUTES["bedrock-claude"]
    anthropic = MODEL_CALL_ROUTES["anthropic-api"]
    assert bedrock["reasoning"] == anthropic["reasoning"]
    assert bedrock["wire"] == "bedrock.invoke_anthropic"
    # Live on 12 Dec 2026: Bedrock takes a request-wide mark and caches from it, as Anthropic does.
    assert bedrock["cache"]["marks"]["automatic_top_level"] is True
    assert bedrock["cache"]["marks"]["automatic_top_level_verified"] is True
    assert bedrock["betas_accepted_verified"] is True
    assert bedrock["betas_in"] == "body.anthropic_beta"
    assert (
        bedrock["betas_accepted"]["advanced-tool-use-2025-11-20"]
        == "tool-search-tool-2025-10-19"
    )
    # Probed live on 12 Dec 2026: taken, so sent as they came; an unprobed beta is dropped.
    assert (
        bedrock["betas_accepted"]["interleaved-thinking-2025-05-14"]
        == "interleaved-thinking-2025-05-14"
    )
    assert bedrock["betas_accepted"]["claude-code-20250219"] == "claude-code-20250219"
    assert "files-api-2025-04-14" not in bedrock["betas_accepted"]
    assert "betas_accepted" not in anthropic


def test_the_family_behind_an_address():
    assert family_of("anthropic/claude-sonnet-5.5") == "claude"
    assert family_of("global.anthropic.claude-opus-5-5-v1:0") == "claude"
    assert family_of("publishers/google/models/gemini-3.8-flash") == "gemini"
    assert family_of("llama3.3") is None
    assert family_of(None) is None


def test_the_context_room_is_the_same_for_every_engine():
    assert 3 <= CONTEXT_ROOM["keep_recent_results"] <= 5
    assert CONTEXT_ROOM["preview_chars"] == 200
    assert CONTEXT_ROOM["low_share"] == 0.6
    assert CONTEXT_ROOM["clear_at_least_tokens"] == 20000


def _load_with(tmp_path, change):
    shutil.copy(SHARED / "model_call_policy.py", tmp_path / "model_call_policy.py")
    policy = json.loads((SHARED / "model-call-policy.json").read_text(encoding="utf-8"))
    change(policy)
    (tmp_path / "model-call-policy.json").write_text(
        json.dumps(policy), encoding="utf-8"
    )
    return subprocess.run(
        [sys.executable, "-c", "import model_call_policy"],
        check=False,
        cwd=tmp_path,
        capture_output=True,
        text=True,
    )


def test_the_file_as_it_is_loads(tmp_path):
    assert _load_with(tmp_path, lambda policy: None).returncode == 0


@pytest.mark.parametrize(
    ("change", "said"),
    [
        (
            lambda p: p["routes"].update({"mystery": p["routes"]["openai-compatible"]}),
            "routes has a mystery row",
        ),
        (
            lambda p: p["routes"]["claude-plan"].update({"extends": "anthropic"}),
            "routes.claude-plan.extends names no route",
        ),
        (
            lambda p: p["routes"]["xai-api"].update({"wire": "grpc"}),
            "routes.xai-api.wire must be one of",
        ),
        (
            lambda p: p["routes"]["anthropic-api"]["cache"].update({"marks": None}),
            "routes.anthropic-api.cache.marks must say where the marks go",
        ),
        (
            lambda p: p["routes"]["openai-api"].update({"hosts": ["(api.openai.com"]}),
            "routes.openai-api.hosts[0] is not a regular expression",
        ),
        (
            lambda p: p["sampling"]["families"]["claude"].update({"sources": []}),
            "sampling.families.claude.sources must say where",
        ),
        (
            lambda p: p["sampling"]["families"].update(
                {"llama": p["sampling"]["families"]["claude"]}
            ),
            "sampling.families.llama names no family",
        ),
        (
            lambda p: p["sampling"]["families"]["claude"]["takes_none"].update(
                {"from_api_version": "October"}
            ),
            "sampling.families.claude.takes_none.from_api_version must be a date",
        ),
        (
            lambda p: p["sampling"]["routes"].update(
                {"chatgpt-pro": p["sampling"]["routes"]["chatgpt-plan"]}
            ),
            "sampling.routes.chatgpt-pro names no route",
        ),
    ],
    ids=[
        "unknown route",
        "broken extends",
        "unknown wire",
        "marks nowhere",
        "bad host pattern",
        "sampling cites nothing",
        "sampling for no family",
        "api version not a date",
        "sampling route unknown",
    ],
)
def test_a_wrong_file_stops_the_process_with_the_key_it_got_wrong(
    tmp_path, change, said
):
    result = _load_with(tmp_path, change)
    assert result.returncode != 0
    assert said in result.stderr
