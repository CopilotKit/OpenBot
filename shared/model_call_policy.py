"""How each model provider is called, read from `model-call-policy.json`, for the Python Bots.

The twin of `shared/model-call-policy.ts`, which the model gateway, the built-in agent and the
TypeScript engines read. Both read every fact from the file beside them and are held to the same
cases (`fixtures/model-call-routes.json`): this one by
`agent-langgraph-agui/tests/test_model_call_policy.py`, that one by
`shared/tests/model-call-policy.test.ts`. Why the table exists, and how a route is picked, is
written once, in `model-call-policy.ts`.

A row may name another it `extends`: objects merge key by key, anything else (a list, a value, an
explicit null) replaces. A wrong or missing file stops the process at import with the path of the
offending key, as `model_providers.py` does, rather than at the first model call.
"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

_WHERE = "shared/model-call-policy.json"

WIRES: tuple[str, ...] = (
    "openai.responses",
    "openai.chat",
    "anthropic.messages",
    "bedrock.invoke_anthropic",
    "bedrock.converse",
    "gemini.generate_content",
)
CACHE_MODES: tuple[str, ...] = ("automatic", "explicit_marks")
REASONING_CARRIES: tuple[str, ...] = (
    "encrypted_item",
    "signed_block",
    "signed_block_where_returned",
    "thought_signature",
    "where_returned",
    "none",
)
ON_DEMAND_TOOLS: tuple[str, ...] = (
    "native_tool_search",
    "native_tool_retrieval",
    "additional_tools_item",
    "call_found_tool",
)
# How a step with tools off is sent: see OFF_STEPS in model-call-policy.ts.
OFF_STEPS: tuple[str, ...] = ("tool_choice_none", "keep_and_refuse")
ROUTE_IDS: tuple[str, ...] = (
    "openai-api",
    "chatgpt-plan",
    "chatgpt-sign-in",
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
)
# Where anything no row names goes: the OpenAI way.
DEFAULT_ROUTE = "openai-compatible"
# The answer shapes a route's `usage` names (`USAGE_SHAPES`), every shape `usage_shapes` describes
# (`READ_SHAPES`: those and AG-UI's own `TokenUsage`), and what a cache-read count left out of a usage
# block means (`ABSENT_CACHE_READS`). Why, in model-call-policy.ts.
USAGE_SHAPES: tuple[str, ...] = (
    "anthropic",
    "openai_chat",
    "openai_responses",
    "gemini",
    "converse",
)
READ_SHAPES: tuple[str, ...] = (*USAGE_SHAPES, "agui")
ABSENT_CACHE_READS: tuple[str, ...] = ("zero", "unknown")
_USAGE_PATH = re.compile(r"^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$")

_REQUIRED = (
    "label",
    "provider",
    "hosts",
    "cache.key_field",
    "cache.key_refusable",
    "cache.session_headers",
    "cache.marks",
    "cache.instructions_placement",
    "cache.lifetime_seconds",
    "reasoning.field",
    "tools.defer_field",
    "context.native_clearing",
    "context.native_compaction",
    "continuation",
    "speed_tier",
    "price_cliffs",
    "step_budget.default_max_output_tokens",
    "sources",
)

_MISSING = object()


def _fail(problem: str) -> RuntimeError:
    return RuntimeError(f"{_WHERE}: {problem}")


def _merged(base: dict[str, Any], over: dict[str, Any]) -> dict[str, Any]:
    """`over` on top of `base`: objects merge key by key; a list, a value or a None replaces."""
    out = dict(base)
    for key, value in over.items():
        below = out.get(key)
        out[key] = (
            _merged(below, value)
            if isinstance(value, dict) and isinstance(below, dict)
            else value
        )
    return out


def _at(row: dict[str, Any], path: str) -> Any:
    value: Any = row
    for part in path.split("."):
        if not isinstance(value, dict) or part not in value:
            return _MISSING
        value = value[part]
    return value


def _require_one_of(
    row: dict[str, Any], path: str, where: str, allowed: tuple[str, ...]
) -> None:
    value = _at(row, path)
    if not isinstance(value, str) or value not in allowed:
        raise _fail(f"{where}.{path} must be one of {', '.join(allowed)}.")


def _require_pattern(value: Any, where: str) -> None:
    if not isinstance(value, str) or not value:
        raise _fail(f"{where} must be a pattern.")
    try:
        re.compile(value)
    except re.error as error:
        raise _fail(f"{where} is not a regular expression: {value}") from error


def _require_per_model(row: dict[str, Any], path: str, where: str) -> None:
    rules = _at(row, path)
    if not isinstance(rules, list):
        raise _fail(f"{where}.{path} must be a list.")
    for index, rule in enumerate(rules):
        if not isinstance(rule, dict):
            raise _fail(f"{where}.{path}[{index}] must be an object.")
        _require_pattern(rule.get("model"), f"{where}.{path}[{index}].model")


def _require_usage_path(value: Any, where: str) -> None:
    if not isinstance(value, str) or not _USAGE_PATH.match(value):
        raise _fail(f"{where} must be a dotted path into the usage object.")


def _require_usage_paths(value: Any, where: str) -> None:
    if not isinstance(value, list):
        raise _fail(f"{where} must be a list of paths.")
    for index, path in enumerate(value):
        _require_usage_path(path, f"{where}[{index}]")


def _require_sources(value: Any, where: str) -> None:
    if (
        not isinstance(value, list)
        or not value
        or not all(isinstance(one, str) and one for one in value)
    ):
        raise _fail(f"{where} must say where each fact was read.")


def _require_usage_rule(value: dict[str, Any], where: str) -> None:
    if "absent_cache_read" in value:
        _require_one_of(value, "absent_cache_read", where, ABSENT_CACHE_READS)
    if "reports_cache" in value and not isinstance(value["reports_cache"], bool):
        raise _fail(f"{where}.reports_cache must be true or false.")


def _require_usage(value: Any, where: str) -> None:
    """A route's `usage` section, its `extends` merged in."""
    at = f"{where}.usage"
    if not isinstance(value, dict):
        raise _fail(f"{at} must say where the provider counts the tokens a call used.")
    _require_one_of(value, "shape", at, USAGE_SHAPES)
    _require_usage_path(value.get("input"), f"{at}.input")
    if not isinstance(value.get("input_includes_cached"), bool):
        raise _fail(f"{at}.input_includes_cached must be true or false.")
    _require_usage_paths(value.get("cache_read"), f"{at}.cache_read")
    _require_usage_paths(value.get("cache_write"), f"{at}.cache_write")
    _require_one_of(value, "absent_cache_read", at, ABSENT_CACHE_READS)
    if not isinstance(value.get("reports_cache"), bool):
        raise _fail(f"{at}.reports_cache must be true or false.")
    _require_sources(value.get("sources"), f"{at}.sources")


def _require_family_usage(row: dict[str, Any], where: str) -> None:
    for index, family in enumerate(row.get("model_families") or []):
        usage = family.get("usage", _MISSING)
        if usage is _MISSING:
            continue
        at = f"{where}.model_families[{index}].usage"
        if not isinstance(usage, dict):
            raise _fail(f"{at} must be an object.")
        for key in usage:
            if key not in ("absent_cache_read", "reports_cache"):
                raise _fail(
                    f"{at}.{key} is not something a family may read apart: "
                    "absent_cache_read or reports_cache."
                )
        _require_usage_rule(usage, at)


def _load_usage_shapes(raw: Any) -> dict[str, dict[str, Any]]:
    """`usage_shapes`: where each answer shape keeps its counts, every shape described."""
    if not isinstance(raw, dict):
        raise _fail("usage_shapes must be an object.")
    for name in raw:
        if not name.startswith("_") and name not in READ_SHAPES:
            raise _fail(f"usage_shapes has a {name} shape this module has never heard of.")
    shapes: dict[str, dict[str, Any]] = {}
    for name in READ_SHAPES:
        where = f"usage_shapes.{name}"
        shape = raw.get(name)
        if not isinstance(shape, dict):
            raise _fail(f"{where} is missing.")
        _require_usage_path(shape.get("input"), f"{where}.input")
        if not isinstance(shape.get("input_includes_cached"), bool):
            raise _fail(f"{where}.input_includes_cached must be true or false.")
        _require_usage_paths(shape.get("cache_read"), f"{where}.cache_read")
        _require_usage_paths(shape.get("cache_write"), f"{where}.cache_write")
        _require_usage_paths(shape.get("output_parts"), f"{where}.output_parts")
        if not shape["output_parts"]:
            raise _fail(f"{where}.output_parts must name where the output is counted.")
        if shape.get("reasoning") is not None:
            _require_usage_path(shape.get("reasoning"), f"{where}.reasoning")
        _require_sources(shape.get("sources"), f"{where}.sources")
        shapes[name] = shape
    return shapes


def _is_names(value: Any) -> bool:
    return isinstance(value, list) and all(
        isinstance(one, str) and one.strip() for one in value
    )


def _is_whole(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _above_zero(value: Any, where: str) -> None:
    # Defined here, not as `_require_positive` below: `_load()` runs at import, above that one.
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not math.isfinite(value)
        or not value > 0
    ):
        raise _fail(f"{where} must be a number above zero.")


def _require_cache_facts(row: dict[str, Any], where: str) -> None:
    """A route's cache facts beyond the ones every row names (`requireCacheFacts`)."""
    cache = row.get("cache")
    if not isinstance(cache, dict):
        raise _fail(f"{where}.cache must be an object.")
    for index, rule in enumerate(cache["min_cacheable_tokens"]):
        at = f"{where}.cache.min_cacheable_tokens[{index}]"
        tokens = rule.get("tokens", _MISSING)
        if tokens is None:
            if rule.get("verified") is not False:
                raise _fail(
                    f"{at}.tokens is null, so it must say verified false: the provider publishes none."
                )
        elif not _is_whole(tokens) or tokens < 0:
            raise _fail(f"{at}.tokens must be a whole number of tokens, or null.")
    if "max_cacheable_tokens" in cache:
        _require_per_model(row, "cache.max_cacheable_tokens", where)
        for index, rule in enumerate(cache["max_cacheable_tokens"]):
            _above_zero(
                rule.get("tokens"), f"{where}.cache.max_cacheable_tokens[{index}].tokens"
            )
    body = cache.get("session_body_field")
    if body is not None:
        if not isinstance(body, str) or not body.strip():
            raise _fail(f"{where}.cache.session_body_field must name a field, or be null.")
        if not cache.get("key_field"):
            raise _fail(
                f"{where}.cache.session_body_field carries the key's value: the row must name a key_field."
            )
        if body == cache.get("key_field"):
            raise _fail(f"{where}.cache.session_body_field must not be the key_field.")
    for name in ("never_send", "fixed_per_conversation"):
        if name in cache and not _is_names(cache[name]):
            raise _fail(f"{where}.cache.{name} must list names.")
    if _is_names(cache.get("never_send")) and cache.get("key_field") in cache["never_send"]:
        raise _fail(f"{where}.cache.never_send must not name the key_field it sends.")


_CHARGE_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _require_cache_charges(row: dict[str, Any], where: str) -> None:
    """A route's dated cache charges (`requireCacheCharges`)."""
    _require_per_model(row, "cache_charges", where)
    for index, charge in enumerate(row["cache_charges"]):
        at = f"{where}.cache_charges[{index}]"
        if not isinstance(charge.get("from"), str) or not _CHARGE_DATE.match(charge["from"]):
            raise _fail(f"{at}.from must be a date, YYYY-MM-DD.")
        _above_zero(charge.get("write_multiplier"), f"{at}.write_multiplier")
        if "min_lifetime_seconds" in charge:
            _above_zero(charge["min_lifetime_seconds"], f"{at}.min_lifetime_seconds")


def _load() -> tuple[
    dict[str, dict[str, Any]],
    list[tuple[str, re.Pattern[str]]],
    dict[str, Any],
    list[dict[str, Any]],
    dict[str, dict[str, Any]],
]:
    path = Path(__file__).resolve().with_name("model-call-policy.json")
    if not path.is_file():
        raise FileNotFoundError(
            f"{_WHERE} not found at {path}. The file sits beside this loader in shared/; a Bot "
            "without it has no model-call policy to keep."
        )
    try:
        policy = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise _fail(f"not JSON: {error}") from error
    if not isinstance(policy, dict):
        raise _fail("must hold an object.")

    raw_routes = policy.get("routes")
    if not isinstance(raw_routes, dict):
        raise _fail("routes must be an object.")
    for route_id in raw_routes:
        if route_id not in ROUTE_IDS:
            raise _fail(f"routes has a {route_id} row this module has never heard of.")

    def resolve(route_id: str, seen: tuple[str, ...]) -> dict[str, Any]:
        row = raw_routes.get(route_id)
        if not isinstance(row, dict):
            raise _fail(f"routes is missing its {route_id} row.")
        parent = row.get("extends")
        if parent is None:
            return row
        if not isinstance(parent, str) or parent not in raw_routes:
            raise _fail(
                f"routes.{route_id}.extends names no route: {json.dumps(parent)}."
            )
        if parent in seen:
            raise _fail(
                f"routes.{route_id}.extends goes round: {' -> '.join((*seen, parent))}."
            )
        own = {key: value for key, value in row.items() if key != "extends"}
        return _merged(resolve(parent, (*seen, parent)), own)

    routes: dict[str, dict[str, Any]] = {}
    for route_id in ROUTE_IDS:
        row = resolve(route_id, (route_id,))
        where = f"routes.{route_id}"
        for required in _REQUIRED:
            if _at(row, required) is _MISSING:
                raise _fail(f"{where}.{required} is missing.")
        _require_one_of(row, "wire", where, WIRES)
        _require_one_of(row, "cache.mode", where, CACHE_MODES)
        _require_one_of(row, "reasoning.carry", where, REASONING_CARRIES)
        _require_one_of(row, "tools.on_demand", where, ON_DEMAND_TOOLS)
        _require_one_of(row, "tools.off_step", where, OFF_STEPS)
        cache = row.get("cache")
        if (
            isinstance(cache, dict)
            and cache.get("mode") == "explicit_marks"
            and not isinstance(cache.get("marks"), dict)
        ):
            raise _fail(
                f"{where}.cache.marks must say where the marks go: the mode is explicit_marks."
            )
        betas = row.get("betas_accepted", _MISSING)
        if betas is not _MISSING and (
            not isinstance(betas, dict)
            or not all(isinstance(taken, str) and taken for taken in betas.values())
        ):
            raise _fail(
                f"{where}.betas_accepted must map each beta to the beta the route takes."
            )
        _require_per_model(row, "cache.min_cacheable_tokens", where)
        _require_cache_facts(row, where)
        _require_per_model(row, "price_cliffs", where)
        if "cache_charges" in row:
            _require_cache_charges(row, where)
        if "shared_address" in row and not isinstance(row["shared_address"], bool):
            raise _fail(f"{where}.shared_address must be true or false.")
        if "model_families" in row:
            _require_per_model(row, "model_families", where)
            _require_family_usage(row, where)
        _require_usage(row.get("usage"), where)
        hosts = row.get("hosts")
        if not isinstance(hosts, list):
            raise _fail(f"{where}.hosts must be a list.")
        for index, host in enumerate(hosts):
            _require_pattern(host, f"{where}.hosts[{index}]")
        routes[route_id] = {**row, "id": route_id}

    raw_families = policy.get("families")
    if not isinstance(raw_families, dict):
        raise _fail("families must be an object.")
    families: list[tuple[str, re.Pattern[str]]] = []
    for family, pattern in raw_families.items():
        if family.startswith("_"):
            continue
        _require_pattern(pattern, f"families.{family}")
        families.append((family, re.compile(pattern)))
    names = {name for name, _ in families}
    for route_id, row in routes.items():
        family = row.get("family")
        if family is not None and family not in names:
            raise _fail(f"routes.{route_id}.family names no family: {family}.")

    room = policy.get("context_room")
    if not isinstance(room, dict):
        raise _fail("context_room must be an object.")
    for key in (
        "keep_recent_results",
        "keep_recent_tokens",
        "preview_chars",
        "clear_at_least_tokens",
        "chars_per_token_fallback",
        "chars_per_token_worst",
        "chars_per_token_most",
        "chars_per_token_summary_piece",
    ):
        value = room.get(key)
        if (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not value > 0
        ):
            raise _fail(f"context_room.{key} must be a number above zero.")
    low_share = room.get("low_share")
    if (
        isinstance(low_share, bool)
        or not isinstance(low_share, (int, float))
        or not 0 < low_share < 1
    ):
        raise _fail("context_room.low_share must be a share between 0 and 1.")
    if not isinstance(room.get("hold_boundary"), bool):
        raise _fail("context_room.hold_boundary must be true or false.")

    raw_windows = policy.get("windows")
    if not isinstance(raw_windows, dict) or not isinstance(raw_windows.get("models"), list):
        raise _fail("windows.models must be a list.")
    windows: list[dict[str, Any]] = []
    for index, entry in enumerate(raw_windows["models"]):
        where = f"windows.models[{index}]"
        if not isinstance(entry, dict):
            raise _fail(f"{where} must be an object.")
        _require_pattern(entry.get("model"), f"{where}.model")
        tokens = entry.get("tokens")
        low, high = _WINDOW_TOKENS_RANGE
        if isinstance(tokens, bool) or not isinstance(tokens, int) or not low <= tokens <= high:
            raise _fail(
                f"{where}.tokens must be a whole number of tokens from {low} to {high}."
            )
        for key in ("family", "source"):
            if not isinstance(entry.get(key), str) or not entry[key]:
                raise _fail(f"{where}.{key} must be said.")
        if "verified" in entry and not isinstance(entry["verified"], bool):
            raise _fail(f"{where}.verified must be true or false.")
        windows.append(entry)

    return routes, families, room, windows, _load_usage_shapes(policy.get("usage_shapes"))


# The fewest and the most tokens a window in the table may name (`WINDOW_TOKENS_RANGE`).
_WINDOW_TOKENS_RANGE = (1_000, 100_000_000)

MODEL_CALL_ROUTES, _FAMILIES, CONTEXT_ROOM, MODEL_WINDOWS, MODEL_USAGE_SHAPES = _load()

# The kinds of rule a route keeps a long conversation's history by (`ROOM_RULE_KINDS`), and the one
# taken where no route is known at all (`DEFAULT_ROOM_RULE`); every route names its own. Why, in
# `roomRuleFor` (shared/context-room.ts).
ROOM_RULE_KINDS: tuple[str, ...] = ("clear", "compact")
# How a `compact` rule's compaction is asked for (`COMPACTIONS`).
COMPACTIONS: tuple[str, ...] = ("same_prefix_summary", "openai_server")
DEFAULT_ROOM_RULE = "clear"


def _require_positive(value: Any, where: str) -> None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not value > 0:
        raise _fail(f"{where} must be a number above zero.")


def _require_share(value: Any, where: str) -> None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 < value <= 1:
        raise _fail(f"{where} must be a share above 0, at most 1.")


def _load_room_rules() -> dict[str, dict[str, Any]]:
    """Every rule a route may name (`room_rules`), each checked, as `readRoomRules` checks them."""
    path = Path(__file__).resolve().with_name("model-call-policy.json")
    raw = json.loads(path.read_text(encoding="utf-8")).get("room_rules")
    if not isinstance(raw, dict):
        raise _fail("room_rules must be an object.")
    rules: dict[str, dict[str, Any]] = {}
    for name, rule in raw.items():
        if name.startswith("_"):
            continue
        where = f"room_rules.{name}"
        if not isinstance(rule, dict):
            raise _fail(f"{where} must be an object.")
        _require_one_of(rule, "kind", where, ROOM_RULE_KINDS)
        if not isinstance(rule.get("sources"), list):
            raise _fail(f"{where}.sources must be a list.")
        if rule["kind"] == "compact":
            _require_per_model(rule, "windows", where)
            for index, entry in enumerate(rule["windows"]):
                _require_positive(entry.get("tokens"), f"{where}.windows[{index}].tokens")
            _require_positive(rule.get("fallback_window_tokens"), f"{where}.fallback_window_tokens")
            # Each point exactly one way: a share of the window, or the window less some tokens.
            for share, below in (
                ("compact_at_share", "compact_below_tokens"),
                ("hard_cap_share", "hard_cap_below_tokens"),
            ):
                if (rule.get(share) is None) == (rule.get(below) is None):
                    raise _fail(f"{where} must set exactly one of {share} and {below}.")
                if rule.get(share) is not None:
                    _require_share(rule[share], f"{where}.{share}")
                else:
                    _require_positive(rule[below], f"{where}.{below}")
            _require_one_of(rule, "compaction", where, COMPACTIONS)
            if rule["compaction"] == "same_prefix_summary" or rule.get("keep_recent_tokens") is not None:
                _require_positive(rule.get("keep_recent_tokens"), f"{where}.keep_recent_tokens")
            for floor in ("keep_recent_min_tokens", "keep_recent_min_text_messages"):
                if rule.get(floor) is not None:
                    _require_positive(rule.get(floor), f"{where}.{floor}")
                    if rule.get("keep_recent_tokens") is None:
                        raise _fail(f"{where}.{floor} needs keep_recent_tokens.")
            if (
                rule.get("keep_recent_min_tokens") is not None
                and rule.get("keep_recent_tokens") is not None
                and rule["keep_recent_min_tokens"] > rule["keep_recent_tokens"]
            ):
                raise _fail(f"{where}.keep_recent_min_tokens must not be more than keep_recent_tokens.")
            if rule["compaction"] == "openai_server" or rule.get("keep_user_tokens") is not None:
                _require_positive(rule.get("keep_user_tokens"), f"{where}.keep_user_tokens")
            share = rule.get("prepare_at_share")
            if share is not None and (
                rule["compaction"] != "same_prefix_summary"
                or isinstance(share, bool)
                or not isinstance(share, (int, float))
                or not 0 < share < 1
            ):
                raise _fail(f"{where}.prepare_at_share must be a share between 0 and 1, on a same_prefix_summary rule.")
            edits = rule.get("context_edits")
            if edits is not None:
                if not isinstance(edits, list):
                    raise _fail(f"{where}.context_edits must be a list.")
                for index, edit in enumerate(edits):
                    if not isinstance(edit, dict) or edit.get("type") != "clear_thinking_20251015" or edit.get("keep") != "all":
                        raise _fail(f'{where}.context_edits[{index}] must be clear_thinking_20251015 with keep "all".')
            _require_positive(rule.get("chars_per_token"), f"{where}.chars_per_token")
            if not isinstance(rule.get("read_back"), bool):
                raise _fail(f"{where}.read_back must be true or false.")
        rules[name] = {**rule, "name": name}
    if rules.get(DEFAULT_ROOM_RULE, {}).get("kind") != "clear":
        raise _fail(f"room_rules.{DEFAULT_ROOM_RULE} must be a rule of kind clear.")
    for route_id, row in MODEL_CALL_ROUTES.items():
        name = (row.get("context") or {}).get("room_rule")
        # Every route names its rule, as `readPolicy` refuses a row that names none.
        if name is None:
            raise _fail(
                f'routes.{route_id}.context.room_rule must name a rule in room_rules (Claude Code\'s, "claude_code", unless the route serves GPT models: "codex").'
            )
        if name not in rules:
            raise _fail(f"routes.{route_id}.context.room_rule names no rule in room_rules: {name}.")
    return rules


MODEL_ROOM_RULES = _load_room_rules()


def _load_family_room_rules() -> dict[str, str]:
    """The rule each named family keeps on any host (`family_room_rules`, `readFamilyRoomRules`)."""
    path = Path(__file__).resolve().with_name("model-call-policy.json")
    raw = json.loads(path.read_text(encoding="utf-8")).get("family_room_rules")
    if not isinstance(raw, dict):
        raise _fail("family_room_rules must be an object.")
    known = {name for name, _ in _FAMILIES}
    by_family: dict[str, str] = {}
    for family, name in raw.items():
        if family.startswith("_"):
            continue
        if family not in known:
            raise _fail(f"family_room_rules.{family} names no family in families.")
        if not isinstance(name, str) or name not in MODEL_ROOM_RULES:
            raise _fail(f"family_room_rules.{family} must name a rule in room_rules.")
        by_family[family] = name
    return by_family


FAMILY_ROOM_RULES = _load_family_room_rules()


def room_rule_of(route: dict[str, Any] | None, model: str | None = None) -> dict[str, Any]:
    """The rule a conversation keeps its long history by: its model's family's on any host where
    the table names one, else its route's, else `clear` (`roomRuleOf`, which says why)."""
    family = family_of(model)
    name = (
        (FAMILY_ROOM_RULES.get(family) if family is not None else None)
        or ((route or {}).get("context") or {}).get("room_rule")
        or DEFAULT_ROOM_RULE
    )
    return MODEL_ROOM_RULES.get(name) or MODEL_ROOM_RULES[DEFAULT_ROOM_RULE]


def chars_per_token_of(rule: Any = None) -> float:
    """Characters per token, one rate a room: the rule's own (`chars_per_token`, a table row or a
    room rule that carries it), else the table's own rule's (`chars_per_token_fallback`), where no
    route's rule is known (`charsPerTokenOf`, which says why). Every place that turns characters into
    tokens or back reads its rate here; shared/one-token-rate.ts holds every file to it."""
    own = (
        rule.get("chars_per_token")
        if isinstance(rule, dict)
        else getattr(rule, "chars_per_token", None)
    )
    return float(own) if own is not None else float(CONTEXT_ROOM["chars_per_token_fallback"])


# Characters per token where a request is bounded against the model's window with no provider count
# to correct it: the worst ratio measured (`context_room.chars_per_token_worst`, `WORST_CHARS_PER_TOKEN`).
WORST_CHARS_PER_TOKEN: float = float(CONTEXT_ROOM["chars_per_token_worst"])


def compact_window(rule: dict[str, Any], model: str | None, window: int | None) -> int:
    """The window a `compact` rule counts in for this model (`compactWindow`)."""
    own = window if window is not None else int(rule["fallback_window_tokens"])
    entry = _first_for(rule["windows"], model)
    return own if entry is None else min(own, int(entry["tokens"]))


def compact_points(
    rule: dict[str, Any], model: str | None, window: int | None
) -> tuple[int, int, int]:
    """A `compact` rule's window, compaction point and hard cap for this model (`compactPoints`)."""
    held = compact_window(rule, model, window)
    own = window if window is not None else int(rule["fallback_window_tokens"])
    # On a small window never past half of it, the hard cap halfway from there to the window
    # (`compactPoints`, which says why).
    if rule.get("compact_at_share") is not None:
        compact_at = math.floor(held * rule["compact_at_share"])
    else:
        compact_at = max(held - int(rule["compact_below_tokens"]), held // 2)
    if rule.get("hard_cap_share") is not None:
        hard_cap = math.floor(own * rule["hard_cap_share"])
    else:
        hard_cap = max(
            own - int(rule["hard_cap_below_tokens"]),
            compact_at + (own - compact_at) // 2,
        )
    return held, compact_at, max(hard_cap, compact_at)


def route_policy(route_id: str) -> dict[str, Any]:
    """One route's policy, its `extends` merged in."""
    return MODEL_CALL_ROUTES[route_id]


def family_of(model: str | None) -> str | None:
    """The family of the model behind an address (`claude`, `gemini`, `grok`, `gpt`), if any."""
    model_id = (model or "").strip().lower()
    if not model_id:
        return None
    return next((name for name, pattern in _FAMILIES if pattern.search(model_id)), None)


# The provider whose own API serves a family's models, for a call whose address names none.
_FAMILY_PROVIDERS = {"claude": "anthropic", "gemini": "google", "grok": "xai", "gpt": "openai"}

# A gateway's or SDK's `provider:` prefix on a model id (`anthropic:claude-opus-5-5`).
_PROVIDER_PREFIX = re.compile(r"^(openai|anthropic|google|vertex|xai|bedrock|azure|openrouter):")


def maker_of(model: str | None) -> str | None:
    """Who made a model (`makerOf` in model-call-policy.ts, which says why): `anthropic`, `openai`,
    `google`, `xai` by the model's family wherever it is served, else `model:<id>`, its router path,
    `provider:` prefix and dotted spelling aside. None where no model is named."""
    model_id = (model or "").strip().lower()
    if not model_id:
        return None
    family = family_of(model_id)
    if family:
        return _FAMILY_PROVIDERS.get(family, family)
    bare = _PROVIDER_PREFIX.sub("", model_id.split("/")[-1])
    return "model:" + re.sub(r"(\d)\.(\d)", r"\1-\2", bare)


def same_maker(writer: str | None, reader: str | None) -> bool:
    """The one rule for reasoning across a model switch (`sameMaker` in model-call-policy.ts, which
    cites the providers): reasoning `writer` wrote goes to a run on `reader` only when one maker made
    both. Across makers never; within one, always, since its API drops what the new model can't read.
    """
    made = maker_of(writer)
    return made is not None and made == maker_of(reader)


def _host_of(base_url: str | None) -> str | None:
    text = (base_url or "").strip()
    if not text:
        return None
    try:
        host = urlsplit(text).hostname
    except ValueError:
        return None
    return host.lower() if host else None


def route_for(
    *,
    sign_in: str | None = None,
    base_url: str | None = None,
    provider: str | None = None,
    model: str | None = None,
) -> dict[str, Any]:
    """The route a call takes, in the order `routeFor` in model-call-policy.ts picks it: a sign-in,
    then an address a row names (the row for the model's family where rows share it; at an address
    that serves every maker's models, `shared_address`, the family's own row where that address has
    none for it), then the provider's own row when no address is set, then the row for the family
    behind any other address, else the OpenAI way."""
    wanted = (sign_in or "").strip().lower()
    if wanted:
        for route_id in ROUTE_IDS:
            if MODEL_CALL_ROUTES[route_id].get("sign_in") == wanted:
                return MODEL_CALL_ROUTES[route_id]
    family = family_of(model)
    compat = (
        next(
            (
                route_id
                for route_id in ROUTE_IDS
                if MODEL_CALL_ROUTES[route_id].get("family") == family
                and not MODEL_CALL_ROUTES[route_id]["hosts"]
                and MODEL_CALL_ROUTES[route_id].get("sign_in") is None
            ),
            None,
        )
        if family is not None
        else None
    )
    host = _host_of(base_url)
    if host:
        at_host = [
            route_id
            for route_id in ROUTE_IDS
            if any(
                re.search(pattern, host)
                for pattern in MODEL_CALL_ROUTES[route_id]["hosts"]
            )
        ]
        for_family = next(
            (r for r in at_host if MODEL_CALL_ROUTES[r].get("family") == family), None
        )
        for_any = next(
            (r for r in at_host if MODEL_CALL_ROUTES[r].get("family") is None), None
        )
        # An address that serves every maker's models (Foundry, a router), with no row of its own
        # for this family: the family's own row behind an OpenAI-compatible address.
        if (
            family
            and not for_family
            and compat
            and for_any
            and MODEL_CALL_ROUTES[for_any].get("shared_address") is True
        ):
            return MODEL_CALL_ROUTES[compat]
        chosen = (
            (for_family if family else None)
            or for_any
            or (at_host[0] if at_host else None)
        )
        if chosen:
            return MODEL_CALL_ROUTES[chosen]
    elif not (base_url or "").strip():
        named = (provider or "").strip().lower() or "openai"
        for route_id in ROUTE_IDS:
            row = MODEL_CALL_ROUTES[route_id]
            if row["provider"] == named and row["hosts"]:
                return row
    return MODEL_CALL_ROUTES[compat or DEFAULT_ROUTE]


# OpenBot's own model gateway (`<server>/api/model-provider`): its address names no provider.
_MODEL_GATEWAY_PATH = re.compile(r"/api/model-provider(/|$)")


def on_model_gateway(base_url: str | None) -> bool:
    """Whether an address is OpenBot's model gateway, by its path (`onModelGateway`)."""
    text = (base_url or "").strip()
    if not text:
        return False
    try:
        path = urlsplit(text).path
    except ValueError:
        return False
    return bool(_MODEL_GATEWAY_PATH.search(path))


def provider_behind(
    *,
    sign_in: str | None = None,
    base_url: str | None = None,
    provider: str | None = None,
    model: str | None = None,
    gateway: bool | None = None,
) -> dict[str, str]:
    """The question as the provider behind the call answers it (`providerBehind` in
    model-call-policy.ts, which says why): on OpenBot's model gateway, the provider of the model's
    family with no address; any other question as it is. Keyword arguments for `route_for`."""
    on_gateway = on_model_gateway(base_url) if gateway is None else gateway
    asked = {
        "sign_in": sign_in,
        "base_url": None if on_gateway else base_url,
        "provider": provider,
        "model": model,
    }
    if on_gateway:
        family = family_of(model)
        asked["provider"] = (family and _FAMILY_PROVIDERS.get(family)) or provider
    return {key: value for key, value in asked.items() if value}


def _first_for(rules: list[dict[str, Any]], model: str | None) -> dict[str, Any] | None:
    model_id = (model or "").strip().lower()
    return next((rule for rule in rules if re.search(rule["model"], model_id)), None)


def min_cacheable_tokens(route: dict[str, Any], model: str | None) -> int:
    """The fewest tokens a prefix must hold before this route caches it, for this model: 0 where
    the provider publishes none (`tokens` null, `verified` false), so nothing is held back on a
    guess (`minCacheableTokens`)."""
    rule = _first_for(route["cache"]["min_cacheable_tokens"], model)
    tokens = rule.get("tokens") if rule else None
    return tokens if tokens is not None else 0


def max_cacheable_tokens(route: dict[str, Any], model: str | None) -> int | None:
    """The most tokens of prefix a mark can cache on this route, for this model (Nova: 20,000), or
    None where the provider names no ceiling (`maxCacheableTokens`)."""
    rules = route["cache"].get("max_cacheable_tokens")
    rule = _first_for(rules, model) if rules else None
    return rule["tokens"] if rule else None


def price_cliff(route: dict[str, Any], model: str | None) -> dict[str, Any] | None:
    """The input size past which this model on this route is billed higher for the whole request."""
    return _first_for(route["price_cliffs"], model)


def window_entry(model: str | None) -> dict[str, Any] | None:
    """The table's entry for this model (`windows`), verified or not: the first that matches."""
    return _first_for(MODEL_WINDOWS, model) if (model or "").strip() else None


def table_window(model: str | None) -> int | None:
    """How many input tokens this model takes, as the table says (`tableWindow`): None where no
    entry matches, or the one that matches was not verified on the provider's own page."""
    entry = window_entry(model)
    return entry["tokens"] if entry and entry.get("verified") is not False else None


def model_family(route: dict[str, Any], model: str | None) -> dict[str, Any] | None:
    """How this model's family is called on a route that serves many vendors, if the route says."""
    families = route.get("model_families")
    return _first_for(families, model) if families else None


def marks_apply(route: dict[str, Any], model: str | None) -> bool:
    """Whether this route's cache marks apply to this model (some Bedrock models take none)."""
    marks = route["cache"].get("marks")
    if not marks:
        return False
    only = marks.get("only_models")
    if not only:
        return True
    return bool(re.search(only, (model or "").strip().lower()))


# THE TOKENS A CALL USED, READ BY THE ROUTE'S OWN RULES: the twin of `usagePolicy` and `usageCounts`
# in model-call-policy.ts, held to the same cases (fixtures/model-call-routes.json, `usage`). Why a
# missing cache count is read as the route says is written there.


def _count_of(value: Any) -> int | None:
    """A count only where it is one: a whole number, not negative (7.0 is 7, as JavaScript reads it)."""
    if isinstance(value, float) and value.is_integer() and abs(value) <= 2**53 - 1:
        value = int(value)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > 2**53 - 1:
        return None
    return value


def _count_at(usage: dict[str, Any], path: str) -> int | None:
    value: Any = usage
    for part in path.split("."):
        if not isinstance(value, dict) or part not in value:
            return None
        value = value[part]
    return _count_of(value)


def _first_count(usage: dict[str, Any], paths: list[str]) -> int | None:
    for path in paths:
        found = _count_at(usage, path)
        if found is not None:
            return found
    return None


def usage_policy(route: dict[str, Any], model: str | None = None) -> dict[str, Any]:
    """A route's usage rules for one model: the route's, with its family's own over it."""
    families = route.get("model_families")
    family = _first_for(families, model) if families else None
    if family and isinstance(family.get("usage"), dict):
        return {**route["usage"], **family["usage"]}
    return route["usage"]


def usage_counts(
    route: dict[str, Any],
    usage: Any,
    shape: str | None = None,
    model: str | None = None,
) -> dict[str, int | None]:
    """One call's counts, disjoint, from the usage object the provider sent on this route.

    `input_tokens` is the input neither read from nor written to a cache; a count nobody reported is
    None, never 0. A cache read left out is 0 only where the route says so and the usage object
    carries its input count. `shape` names the shape the object came in where it is not the route's
    own (its other API, a translation, an AG-UI `TokenUsage` entry: "agui").
    """
    counts: dict[str, int | None] = {
        "input_tokens": None,
        "output_tokens": None,
        "cache_read_input_tokens": None,
        "cache_write_input_tokens": None,
        "reasoning_tokens": None,
    }
    if not isinstance(usage, dict):
        return counts
    rule = usage_policy(route, model)
    read_shape = shape or rule["shape"]
    standard = MODEL_USAGE_SHAPES[read_shape]
    paths = rule if read_shape == rule["shape"] else standard
    total = _count_at(usage, paths["input"])
    write = _first_count(usage, paths["cache_write"])
    read = _first_count(usage, paths["cache_read"])
    if read is None and total is not None and rule["absent_cache_read"] == "zero":
        read = 0
    uncached = total
    if total is not None and paths["input_includes_cached"]:
        # Where the parts are more than the whole, the producer already counted them apart.
        rest = total - (read or 0) - (write or 0)
        uncached = rest if rest >= 0 else total
    parts = [
        part
        for part in (_count_at(usage, path) for path in standard["output_parts"])
        if part is not None
    ]
    counts["input_tokens"] = uncached
    counts["output_tokens"] = sum(parts) if parts else None
    counts["cache_read_input_tokens"] = read
    counts["cache_write_input_tokens"] = write
    counts["reasoning_tokens"] = (
        _count_at(usage, standard["reasoning"]) if standard["reasoning"] else None
    )
    return counts


# THE SAMPLING SETTINGS A MODEL TAKES: the twin of `samplingTaken` and `samplingToDrop` in
# model-call-policy.ts, held to the same cases (fixtures/model-call-routes.json, `sampling`). Why
# the rule exists is written there.

SAMPLING_PARAMS: tuple[str, ...] = ("temperature", "top_p", "top_k")
_API_VERSION = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _require_version(value: Any, where: str) -> tuple[int, int]:
    if (
        not isinstance(value, list)
        or len(value) != 2
        or not all(isinstance(part, int) and not isinstance(part, bool) and part >= 0 for part in value)
    ):
        raise _fail(f"{where} must be [major, minor].")
    return (value[0], value[1])


def _require_sampling_param(value: Any, where: str) -> str:
    if value not in SAMPLING_PARAMS:
        raise _fail(f"{where} must be one of {', '.join(SAMPLING_PARAMS)}.")
    return value


def _load_sampling() -> dict[str, dict[str, Any]]:
    policy = json.loads(
        Path(__file__).resolve().with_name("model-call-policy.json").read_text(encoding="utf-8")
    )
    sampling = policy.get("sampling")
    if not isinstance(sampling, dict):
        raise _fail("sampling must be an object.")
    params = sampling.get("params")
    if not isinstance(params, list) or sorted(params) != sorted(SAMPLING_PARAMS):
        raise _fail(f"sampling.params must list {', '.join(SAMPLING_PARAMS)}.")
    raw_families = sampling.get("families")
    if not isinstance(raw_families, dict):
        raise _fail("sampling.families must be an object.")
    known = {name for name, _ in _FAMILIES}
    out: dict[str, dict[str, Any]] = {}
    for family, row in raw_families.items():
        if family.startswith("_"):
            continue
        where = f"sampling.families.{family}"
        if family not in known:
            raise _fail(f"{where} names no family.")
        if not isinstance(row, dict):
            raise _fail(f"{where} must be an object.")
        patterns = row.get("version_patterns")
        if not isinstance(patterns, list) or not patterns:
            raise _fail(f"{where}.version_patterns must list at least one pattern.")
        for index, pattern in enumerate(patterns):
            _require_pattern(pattern, f"{where}.version_patterns[{index}]")
        none = row.get("takes_none")
        if not isinstance(none, dict):
            raise _fail(f"{where}.takes_none must be an object.")
        if "models" in none:
            _require_pattern(none["models"], f"{where}.takes_none.models")
        from_api = none.get("from_api_version")
        if from_api is not None and (
            not isinstance(from_api, str) or not _API_VERSION.match(from_api)
        ):
            raise _fail(f"{where}.takes_none.from_api_version must be a date, YYYY-MM-DD.")
        if not isinstance(none.get("when_version_unread"), bool):
            raise _fail(f"{where}.takes_none.when_version_unread must be true or false.")
        unless_effort = none.get("unless_effort")
        effort_fields = none.get("effort_fields", [])
        if unless_effort is not None and not isinstance(unless_effort, str):
            raise _fail(f"{where}.takes_none.unless_effort must be an effort's name.")
        if (
            not isinstance(effort_fields, list)
            or not all(isinstance(field, str) and field for field in effort_fields)
            or (unless_effort is not None and not effort_fields)
        ):
            raise _fail(
                f"{where}.takes_none.effort_fields must list where a request says its effort."
            )
        together = row.get("not_together")
        not_together: dict[str, Any] | None = None
        if together is not None:
            if not isinstance(together, dict):
                raise _fail(f"{where}.not_together must be an object.")
            pair = together.get("params")
            if not isinstance(pair, list) or len(pair) != 2:
                raise _fail(f"{where}.not_together.params must name two settings.")
            not_together = {
                "from": _require_version(
                    together.get("from_version"), f"{where}.not_together.from_version"
                ),
                "params": [
                    _require_sampling_param(param, f"{where}.not_together.params[{index}]")
                    for index, param in enumerate(pair)
                ],
                "drop": _require_sampling_param(
                    together.get("drop"), f"{where}.not_together.drop"
                ),
            }
            if not_together["drop"] not in not_together["params"]:
                raise _fail(f"{where}.not_together.drop must be one of its params.")
        sources = row.get("sources")
        if not isinstance(sources, list) or not sources:
            raise _fail(f"{where}.sources must say where each fact was read.")
        out[family] = {
            "version_patterns": [re.compile(pattern) for pattern in patterns],
            "none_from": _require_version(
                none.get("from_version"), f"{where}.takes_none.from_version"
            ),
            "none_models": re.compile(none["models"]) if "models" in none else None,
            "none_from_api_version": from_api,
            "none_when_unread": none["when_version_unread"],
            "unless_effort": unless_effort,
            "effort_fields": list(effort_fields),
            "not_together": not_together,
        }
    return out


def _load_sampling_routes() -> frozenset[str]:
    """The routes that take no sampling whatever the model (a ChatGPT plan's Codex backend)."""
    policy = json.loads(
        Path(__file__).resolve().with_name("model-call-policy.json").read_text(encoding="utf-8")
    )
    routes = policy["sampling"].get("routes")
    if routes is None:
        return frozenset()
    if not isinstance(routes, dict):
        raise _fail("sampling.routes must be an object.")
    out = set()
    for route_id, row in routes.items():
        if route_id.startswith("_"):
            continue
        where = f"sampling.routes.{route_id}"
        if route_id not in ROUTE_IDS:
            raise _fail(f"{where} names no route.")
        if not isinstance(row, dict) or row.get("takes_none") is not True:
            raise _fail(f"{where}.takes_none must be true.")
        sources = row.get("sources")
        if not isinstance(sources, list) or not sources:
            raise _fail(f"{where}.sources must say where each fact was read.")
        out.add(route_id)
    return frozenset(out)


_SAMPLING = _load_sampling()
_SAMPLING_ROUTES = _load_sampling_routes()


def _effort_in(sent: Any, fields: list[str]) -> str | None:
    """The reasoning effort a request sets itself, at the first of `fields` that holds one."""
    for field in fields:
        value: Any = sent
        for part in field.split("."):
            value = value.get(part) if isinstance(value, dict) else None
        if isinstance(value, str) and value.strip():
            return value.strip().lower()
    return None


def _api_version_date(api_version: str | None) -> str | None:
    """The date in an API version (`2026-10-21`, or Bedrock's `bedrock-2023-05-31`), if any."""
    found = re.search(r"\d{4}-\d{2}-\d{2}", api_version or "")
    return found.group(0) if found else None


def sampling_taken(
    model: str | None,
    api_version: str | None = None,
    sent: Any = None,
    route: str | None = None,
) -> dict[str, str]:
    """The sampling settings `model` takes when called with `api_version`: `takes` is `all`,
    `not_together` or `none`, and `why` says why in a few words. `sent` is the request body, read
    for a reasoning effort it sets itself; `route` the route it takes (`route_for`). A family the
    table says nothing about takes all three, unless its route takes none."""
    if route and route in _SAMPLING_ROUTES:
        return {"takes": "none", "why": f"route {route}"}
    family = family_of(model)
    rule = _SAMPLING.get(family) if family is not None else None
    if rule is None:
        return {"takes": "all", "why": "no rule for this family"}
    model_id = (model or "").strip().lower()
    date = _api_version_date(api_version)
    if rule["none_from_api_version"] and date and date >= rule["none_from_api_version"]:
        return {"takes": "none", "why": f"API version {date}"}
    if rule["unless_effort"] and _effort_in(sent, rule["effort_fields"]) == rule["unless_effort"]:
        return {"takes": "all", "why": f"reasoning effort {rule['unless_effort']}"}
    if rule["none_models"] is not None and rule["none_models"].search(model_id):
        return {"takes": "none", "why": "named model"}
    version: tuple[int, int] | None = None
    for pattern in rule["version_patterns"]:
        found = pattern.search(model_id)
        if found:
            version = (int(found.group(1)), int(found.group(2)) if found.group(2) else 0)
            break
    if version is None:
        takes = "none" if rule["none_when_unread"] else "all"
        return {"takes": takes, "why": "version not read from the model id"}
    why = f"{family} {version[0]}.{version[1]}"
    if version >= rule["none_from"]:
        return {"takes": "none", "why": why}
    together = rule["not_together"]
    if together and version >= together["from"]:
        return {"takes": "not_together", "why": why}
    return {"takes": "all", "why": why}


def sampling_to_drop(
    model: str | None, sent: Any, api_version: str | None = None, route: str | None = None
) -> list[str]:
    """Which of the settings a request carries `model` refuses, so the caller leaves them out.
    `sent` is the request body, or any mapping keyed by the settings' names; a setting set to None
    or left out is not sent. Empty when the model takes everything sent."""
    present = [
        param
        for param in SAMPLING_PARAMS
        if isinstance(sent, dict) and sent.get(param) is not None
    ]
    if not present:
        return []
    takes = sampling_taken(model, api_version, sent, route)["takes"]
    if takes == "none":
        return present
    if takes == "not_together":
        family = family_of(model)
        together = _SAMPLING[family]["not_together"] if family in _SAMPLING else None
        if together and all(param in present for param in together["params"]):
            return [together["drop"]]
    return []


# A MODEL THAT DECLINED, IN ANY PROVIDER'S WORDS: the twin of `refusalInAnswer` and
# `refusalInError` in model-call-policy.ts, held to the same cases (fixtures/model-refusals.json).


def _values_at(value: Any, path: str) -> list[Any]:
    """The values at `path`: `a.b` walks objects, `a[]` takes every item of a list."""
    found: list[Any] = [value]
    for part in path.split("."):
        is_list = part.endswith("[]")
        name = part[:-2] if is_list else part
        nxt: list[Any] = []
        for item in found:
            if not isinstance(item, dict) or name not in item:
                continue
            inner = item[name]
            if is_list:
                if isinstance(inner, list):
                    nxt.extend(inner)
            else:
                nxt.append(inner)
        found = nxt
    return found


def _text_at(value: Any, path: str | None) -> str | None:
    if not path:
        return None
    found = _values_at(value, path)
    first = found[0] if found else None
    return first.strip() if isinstance(first, str) and first.strip() else None


def _codes_in(value: Any, into: list[str] | None = None) -> list[str]:
    into = [] if into is None else into
    if isinstance(value, list):
        for item in value:
            _codes_in(item, into)
    elif isinstance(value, dict):
        for name, inner in value.items():
            if name == "code" and isinstance(inner, (str, int)) and not isinstance(inner, bool):
                into.append(str(inner))
            else:
                _codes_in(inner, into)
    return into


def _routes_for(route: dict[str, Any] | None) -> list[dict[str, Any]]:
    return [route] if route else [MODEL_CALL_ROUTES[route_id] for route_id in ROUTE_IDS]


def refusal_in_answer(answer: Any, route: dict[str, Any] | None = None) -> dict[str, str] | None:
    """The refusal in a provider's answer, stream event or stop, by the table's `answers` shapes."""
    if not isinstance(answer, dict):
        return None
    for policy in _routes_for(route):
        for shape in (policy.get("refusals") or {}).get("answers", []):
            if shape.get("verified") is False or not shape.get("path"):
                continue
            values = shape.get("values") or []
            said = _values_at(answer, shape["path"])
            if not any(isinstance(one, str) and one in values for one in said):
                continue
            category = _text_at(answer, shape.get("category_path")) or shape.get("category")
            explanation = _text_at(answer, shape.get("explanation_path"))
            found = {"route": policy["id"]}
            if category:
                found["category"] = category
            if explanation:
                found["explanation"] = explanation
            return found
    return None


def refusal_in_error(
    status: int | None, body: str, route: dict[str, Any] | None = None
) -> dict[str, Any] | None:
    """The refusal in a provider's error (a status and its body, or an in-stream error event).

    With the tries its shape allows before it stands (`retry`), where it names any."""
    if not body:
        return None
    try:
        parsed = json.loads(body)
    except ValueError:
        parsed = None
    codes = _codes_in(parsed)
    for policy in _routes_for(route):
        for shape in (policy.get("refusals") or {}).get("errors", []):
            if shape.get("verified") is False:
                continue
            statuses = shape.get("status")
            if status is not None and statuses and status not in statuses:
                continue
            by_code = shape.get("code") is None or shape["code"] in codes
            by_words = shape.get("message") is None or re.search(
                shape["message"], body, re.IGNORECASE
            )
            if not by_code or not by_words:
                continue
            if shape.get("message") is None and not codes:
                continue
            found: dict[str, Any] = {"route": policy["id"]}
            if shape.get("category"):
                found["category"] = shape["category"]
            if shape.get("retry"):
                found["retry"] = list(shape["retry"])
            return found
    return None
