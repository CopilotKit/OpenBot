"""When a long run clears its old tool results, for the Python Bots.

The twin of `shared/context-window.ts`, which says why: 150,000 input tokens, Anthropic's default
compaction trigger, whatever the window; near the limit of a window too small for that, never past
half of it; and 100,000 where nobody says the window; and always a step below the price cliff of
the model on its route (`price_cliffs` in model-call-policy.json). Both are held to the same cases
(`fixtures/context-room-cases.json`, `triggers`).
"""

from __future__ import annotations

import logging
import math
import os
from collections.abc import Mapping
from typing import Any

from model_call_policy import price_cliff, provider_behind, route_for, table_window

logger = logging.getLogger(__name__)

UNKNOWN_WINDOW_TRIGGER_TOKENS = 100_000
# Held at 100,000 for now; 150,000 is the one-line change (see context-window.ts).
MOST_TRIGGER_TOKENS = 100_000
AUTO_WINDOW_TOKENS = 400_000
WINDOW_RESERVE_TOKENS = 33_000
_LARGEST_WINDOW_TOKENS = 100_000_000

# How the server says the window of the model it chose for the run, beside `openbotModel`.
CONTEXT_WINDOW_PROP = "openbotContextWindow"
CONTEXT_WINDOW_CAPABILITY = "openbot.contextWindow"


def context_window_of(value: Any) -> int | None:
    """A context window in tokens, or None for anything that is not one."""
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        try:
            value = float(value)
        except ValueError:
            return None
    if (
        isinstance(value, (int, float))
        and math.isfinite(value)
        and 1_000 <= value <= _LARGEST_WINDOW_TOKENS
    ):
        return math.floor(value)
    return None


# The models already said to have no known window, so each is said once per process.
_SAID_UNKNOWN: set[str] = set()


def context_window_for(model: str | None, listed: Any = None) -> int | None:
    """How many input tokens this model takes: the window its provider's listing gave (`listed`,
    litellm's `max_input_tokens` for the Python Bots), else the shared table's for its family
    (`windows` in model-call-policy.json), else None. `contextWindowFor` in context-window.ts says
    why. A model neither names is said once per model per process."""
    from_listing = context_window_of(listed)
    if from_listing is not None:
        return from_listing
    from_table = table_window(model)
    if from_table is not None:
        return from_table
    named = (model or "").strip()
    if named and named.lower() not in _SAID_UNKNOWN:
        _SAID_UNKNOWN.add(named.lower())
        logger.warning(
            "No context window is known for the model %s: its listing names none and "
            "shared/model-call-policy.json has no verified window for it, so its long runs are counted "
            "in its route's fallback window (%s input tokens where no route is known).",
            named,
            UNKNOWN_WINDOW_TRIGGER_TOKENS,
        )
    return None


def clear_trigger_for(window: Any, price_cliff_tokens: Any = None) -> int:
    """Past how many input tokens a run on a model with this window clears its old tool results.

    And never so late that a step crosses the model's price cliff, where it has one
    (`price_cliff_tokens`): past it the provider bills every token of the whole request at a higher
    rate (Grok 4 from 200,000, Claude Haiku 5.5 from 100,000). It starts a step below it, as below
    a small window. `clearTriggerFor` in context-window.ts says where the numbers come from.
    """
    tokens = context_window_of(window)
    by_window = (
        UNKNOWN_WINDOW_TRIGGER_TOKENS
        if tokens is None
        else min(MOST_TRIGGER_TOKENS, max(tokens - WINDOW_RESERVE_TOKENS, tokens // 2))
    )
    cliff = context_window_of(price_cliff_tokens)
    if cliff is None:
        return by_window
    return min(by_window, max(cliff - WINDOW_RESERVE_TOKENS, cliff // 2))


def price_cliff_tokens(
    *,
    sign_in: str | None = None,
    base_url: str | None = None,
    provider: str | None = None,
    model: str | None = None,
) -> int | None:
    """The input size past which this model, on the route its call takes, is billed higher for the
    whole request (`price_cliffs` in model-call-policy.json), or None where it has none."""
    route = route_for(sign_in=sign_in, base_url=base_url, provider=provider, model=model)
    cliff = price_cliff(route, model)
    return cliff["above_input_tokens"] if cliff else None


# litellm's name for a provider, where OpenBot's differs (`_LITELLM_PROVIDER` in model_providers.py).
_OPENBOT_PROVIDER = {"gemini": "google"}
# The address litellm sends a provider's calls to, where the deployment sets one.
_BASE_URL_ENV = {
    "openai": ("OPENAI_BASE_URL", "OPENAI_API_BASE"),
    "anthropic": ("ANTHROPIC_BASE_URL", "ANTHROPIC_API_BASE"),
    "xai": ("XAI_API_BASE",),
    "gemini": ("GEMINI_API_BASE",),
}


def litellm_price_cliff(model_id: str, env: Mapping[str, str] | None = None) -> int | None:
    """The price cliff of a litellm `provider/model` (`xai/grok-4.3`, `anthropic/claude-haiku-5-5`,
    `openai/grok-4.3` on OpenBot's gateway), at the address this deployment sends it to: the route
    question the Python Bots on litellm ask, on a key, a provider's own address and the gateway."""
    return price_cliff_tokens(**litellm_route_question(model_id, env))


def litellm_route(model_id: str, env: Mapping[str, str] | None = None) -> dict[str, Any]:
    """The provider row a litellm `provider/model` is called on, at the address this deployment
    sends it to (the same question as `litellm_price_cliff`): what picks the route's rule for
    keeping a long run's history (`room_rule_for`)."""
    return route_for(**litellm_route_question(model_id, env))


def litellm_route_question(model_id: str, env: Mapping[str, str] | None = None) -> dict[str, str]:
    """The route question of a litellm `provider/model`, as the provider behind the call answers it."""
    environ = os.environ if env is None else env
    named, _, model = (model_id or "").strip().partition("/")
    if not model:
        named, model = "", named
    base_url = next(
        (
            (environ.get(key) or "").strip()
            for key in _BASE_URL_ENV.get(named.lower(), ())
            if (environ.get(key) or "").strip()
        ),
        None,
    )
    return provider_behind(
        base_url=base_url,
        provider=_OPENBOT_PROVIDER.get(named.lower(), named.lower()) or None,
        model=model,
    )
