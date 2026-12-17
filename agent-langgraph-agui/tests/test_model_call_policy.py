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
    MODEL_WINDOWS,
    family_of,
    maker_of,
    marks_apply,
    max_cacheable_tokens,
    min_cacheable_tokens,
    model_family,
    price_cliff,
    refusal_in_answer,
    refusal_in_error,
    route_for,
    same_maker,
    table_window,
    sampling_taken,
    sampling_to_drop,
    usage_counts,
    usage_policy,
)

REFUSALS = json.loads(
    (SHARED / "fixtures" / "model-refusals.json").read_text(encoding="utf-8")
)
MAKERS = json.loads(
    (SHARED / "fixtures" / "model-makers.json").read_text(encoding="utf-8")
)


def test_each_model_id_however_served_names_its_maker():
    for model, maker in MAKERS["makers"].items():
        assert (model, maker_of(model)) == (model, maker)
    assert maker_of("") is None
    assert maker_of(None) is None


@pytest.mark.parametrize(
    "switch", MAKERS["switches"], ids=[switch["why"] for switch in MAKERS["switches"]]
)
def test_reasoning_across_a_model_switch(switch):
    """Never to another maker, always within one (shared/fixtures/model-makers.json)."""
    assert same_maker(switch["from"], switch["to"]) is switch["sent"]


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
USAGE_CASES = _ROUTES_FIXTURE["usage"]


@pytest.mark.parametrize("case", USAGE_CASES, ids=[case["name"] for case in USAGE_CASES])
def test_the_tokens_a_call_used_read_by_its_routes_own_rules(case):
    """The same usage objects the TypeScript reader is held to: Gemini's cached count left out on a
    miss is 0, not "not reported", so the cache share sees the miss."""
    read = usage_counts(
        MODEL_CALL_ROUTES[case["route"]],
        case["usage"],
        shape=case.get("shape"),
        model=case.get("model"),
    )
    assert read == case["expect"]


def test_every_route_says_what_a_missing_cache_read_means():
    unknown = [
        route_id
        for route_id, route in MODEL_CALL_ROUTES.items()
        if route["usage"]["absent_cache_read"] == "unknown"
    ]
    assert unknown == ["openai-compatible"]
    bedrock = MODEL_CALL_ROUTES["bedrock-other"]
    assert usage_policy(bedrock, "openai.gpt-6.1-sol")["absent_cache_read"] == "unknown"
    assert usage_policy(bedrock, "amazon.nova-pro-v1:0") is bedrock["usage"]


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
    if "max_cacheable_tokens" in case:
        assert max_cacheable_tokens(route, case.get("model")) == case["max_cacheable_tokens"]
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
    # OpenAI's hosted tool search runs on a ChatGPT plan as on the API, so the plan keeps the API's
    # deferral field (shared/model-call-policy.json, `tools.defer_field`).
    assert plan["tools"]["defer_field"] == "defer_loading"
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
        "azure-openai",
        "openrouter",
        "openrouter-claude",
        "openrouter-gemini",
        "deepseek",
        "groq",
    ):
        assert MODEL_CALL_ROUTES[route_id]["tools"]["off_step"] == "keep_and_refuse"


def test_each_providers_own_row_by_its_own_published_rules():
    """The same facts the TypeScript reader is held to (shared/tests/model-call-policy.test.ts)."""
    for route_id in ("openrouter", "openrouter-claude", "openrouter-gemini"):
        cache = MODEL_CALL_ROUTES[route_id]["cache"]
        assert cache["session_body_field"] == "session_id", route_id
        assert cache["session_headers"] == ["x-session-id"], route_id
        assert cache["key_field"] == "prompt_cache_key", route_id
    claude = MODEL_CALL_ROUTES["openrouter-claude"]["cache"]["marks"]
    assert claude["places"] == ["tools", "system", "previous_step", "moving_end"]
    assert {**claude, "automatic_top_level": False} == MODEL_CALL_ROUTES["compat-claude"]["cache"]["marks"]
    for route_id in ("openrouter-gemini", "compat-gemini"):
        cache = MODEL_CALL_ROUTES[route_id]["cache"]
        assert (cache["mode"], cache["marks"]) == ("automatic", None), route_id
    azure = MODEL_CALL_ROUTES["azure-openai"]["cache"]
    assert azure["never_send"] == ["prompt_cache_options", "prompt_cache_breakpoint"]
    assert azure["marks"] is None
    for route_id in ("deepseek", "groq"):
        assert MODEL_CALL_ROUTES[route_id]["cache"]["key_field"] is None
        assert MODEL_CALL_ROUTES[route_id]["cache"]["session_headers"] == []
    for route_id in ("xai-api", "deepseek", "groq", "openrouter"):
        assert MODEL_CALL_ROUTES[route_id]["cache"]["min_cacheable_tokens"] == [
            {"model": ".*", "tokens": None, "verified": False}
        ]
        assert min_cacheable_tokens(MODEL_CALL_ROUTES[route_id], "any") == 0
    assert "tools" not in MODEL_CALL_ROUTES["bedrock-other"]["cache"]["marks"]["places"]
    assert max_cacheable_tokens(MODEL_CALL_ROUTES["bedrock-other"], "amazon.nova-pro-v1:0") == 20000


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
            lambda p: p["windows"]["models"][0].update({"tokens": 922.5}),
            "windows.models[0].tokens must be a whole number of tokens",
        ),
        (
            lambda p: p["windows"]["models"][0].pop("source"),
            "windows.models[0].source must be said",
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
        (
            lambda p: p["routes"]["gemini-api"].pop("usage"),
            "routes.gemini-api.usage must say where the provider counts",
        ),
        (
            lambda p: p["routes"]["compat-gemini"]["usage"].update(
                {"absent_cache_read": "maybe"}
            ),
            "routes.compat-gemini.usage.absent_cache_read must be one of zero, unknown",
        ),
        (
            lambda p: p["routes"]["openai-compatible"]["usage"].update(
                {"cache_read": ["prompt_tokens_details[0]"]}
            ),
            "routes.openai-compatible.usage.cache_read[0] must be a dotted path",
        ),
        (
            lambda p: p["routes"]["bedrock-other"]["model_families"][0].update(
                {"usage": {"shape": "gemini"}}
            ),
            "routes.bedrock-other.model_families[0].usage.shape is not something a family may read apart",
        ),
        (
            lambda p: p["routes"]["xai-api"]["cache"].update(
                {"min_cacheable_tokens": [{"model": ".*", "tokens": None}]}
            ),
            "routes.xai-api.cache.min_cacheable_tokens[0].tokens is null, so it must say verified false",
        ),
        (
            lambda p: p["routes"]["deepseek"]["cache"].update({"session_body_field": "session_id"}),
            "routes.deepseek.cache.session_body_field carries the key's value",
        ),
        (
            lambda p: p["routes"]["openrouter"].update({"shared_address": "yes"}),
            "routes.openrouter.shared_address must be true or false",
        ),
        (
            lambda p: p["routes"]["gemini-api"]["cache_charges"][0].update({"from": "January"}),
            "routes.gemini-api.cache_charges[0].from must be a date",
        ),
    ],
    ids=[
        "unknown route",
        "broken extends",
        "unknown wire",
        "marks nowhere",
        "bad host pattern",
        "a window that is no number of tokens",
        "a window with no source",
        "sampling cites nothing",
        "sampling for no family",
        "api version not a date",
        "sampling route unknown",
        "usage missing",
        "usage rule unknown",
        "usage path not a path",
        "family reads a shape apart",
        "a minimum left unknown without saying so",
        "a body session field with no key",
        "a shared address that is no boolean",
        "a cache charge with no date",
    ],
)
def test_a_wrong_file_stops_the_process_with_the_key_it_got_wrong(
    tmp_path, change, said
):
    result = _load_with(tmp_path, change)
    assert result.returncode != 0
    assert said in result.stderr


# EVERY MODEL'S WINDOW, WHERE ITS LISTING NAMES NONE: the same real ids the TypeScript reader is held
# to (fixtures/model-windows.json, shared/tests/model-windows.test.ts), so a Python Bot and the
# server never clear the same model at different points.
WINDOWS = json.loads((SHARED / "fixtures" / "model-windows.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", WINDOWS["cases"], ids=[case["name"] for case in WINDOWS["cases"]])
def test_a_models_window_read_from_its_listing_else_the_shared_table(case):
    from context_window import MOST_TRIGGER_TOKENS, clear_trigger_for, context_window_for

    window = context_window_for(case["model"], case.get("listed"))
    assert window == case["window"]
    expected = MOST_TRIGGER_TOKENS if case["trigger"] == "most" else case["trigger"]
    assert clear_trigger_for(window) == expected


def test_every_family_has_a_verified_window():
    verified = {entry["family"] for entry in MODEL_WINDOWS if entry.get("verified") is not False}
    named = {entry["family"] for entry in MODEL_WINDOWS}
    policy = json.loads((SHARED / "model-call-policy.json").read_text(encoding="utf-8"))
    for family in (name for name in policy["families"] if not name.startswith("_")):
        assert family in verified, family
    for row in MODEL_CALL_ROUTES.values():
        if row.get("family"):
            assert row["family"] in verified, row["id"]
    for family in MODEL_CALL_ROUTES["bedrock-other"]["model_families"]:
        assert family["family"] in named, family["family"]
    assert table_window("google/gemini-3.6-flash") is None, "an entry not verified is unknown"
