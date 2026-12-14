"""A long task keeps room in the conversation: ADK compacts the session's old events.

The session keeps the whole history between runs, and `ag_ui_adk` sends the model that history
plus only what it has not seen, so the thread OpenBot sends, old tool results cleared, never
reaches a live session. ADK's own events compaction keeps it inside the window instead. These are
the real objects a run is made of, built the way the library builds them for every request.
"""

import asyncio
import importlib
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def _main(monkeypatch):
    for name, value in {
        "OPENAI_API_KEY": "synthetic-test-key",
        "OPENAI_BASE_URL": "http://127.0.0.1:9/v1",
        "BOT_PROVIDER": "openai",
        "BOT_MODEL": "gpt-4.1-mini",
        "MANAGED_AGENT_TOKEN": "compaction-token",
        "OTEL_SDK_DISABLED": "true",
    }.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    from src import main

    return importlib.reload(main)


def test_every_runs_invocation_compacts_past_the_token_threshold(monkeypatch):
    main = _main(monkeypatch)
    agent = main.agent
    # Still the subclass that keeps a session to the thread the server sends.
    assert isinstance(agent, main.WholeThreadADKAgent)

    # The runner the library builds for a request, with the agent as that request changed it.
    runner = agent._create_runner(agent._adk_agent, "openbot", "openbot")
    config = runner.app.events_compaction_config
    assert config is not None
    # Where every OpenBot engine makes room: gpt-4.1-mini's window is about 1M, so the most a run
    # sends (shared/context-window.ts, held at 100,000 for now).
    from context_window import MOST_TRIGGER_TOKENS

    assert config.token_threshold == MOST_TRIGGER_TOKENS
    assert config.event_retention_size == 20
    # On a model litellm does not know, where nobody says the window.
    assert main.compaction_threshold("openai/qwen/qwen3-8b") == 100_000
    # And on a smaller window, near its limit: gpt-4o-mini takes 128K.
    assert main.compaction_threshold("openai/gpt-4o-mini") == 95_000

    async def invocation():
        session = await runner.session_service.create_session(
            app_name="openbot", user_id="openbot", session_id="thread-compaction"
        )
        return runner._new_invocation_context(session)

    context = asyncio.run(invocation())
    assert context.events_compaction_config is config, "each invocation is given it"


GATEWAY = "http://openbot.internal:3000/api/model-provider"


def test_a_model_litellm_has_no_window_for_compacts_where_its_real_window_says(monkeypatch):
    """Claude, Gemini or Grok through OpenBot's gateway or a router, on the OpenAI wire, is a model
    litellm has no entry for ('openai/claude-sonnet-5-5'), and compacted at the unknown window's
    100,000. The shared table (`windows` in shared/model-call-policy.json) knows each family's
    window by the id inside any prefix, so each compacts at the most a run sends. A model nobody
    names stays at the unknown window's."""
    from context_window import MOST_TRIGGER_TOKENS, context_window_for

    main = _main(monkeypatch)
    for model_id, base_url in [
        ("openai/claude-sonnet-5-5", f"{GATEWAY}/v1"),
        ("openai/gemini-4-neon", f"{GATEWAY}/v1"),
        ("openai/grok-4.3", f"{GATEWAY}/v1"),
        ("openai/google/gemini-4-neon", "https://openrouter.ai/api/v1"),
        ("openai/us.anthropic.claude-opus-5-5", "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1"),
    ]:
        monkeypatch.setenv("OPENAI_BASE_URL", base_url)
        window = context_window_for(model_id)
        assert window is not None, model_id
        # A Claude by Claude Code's rule, as every engine holds it (agent-langgraph-ts price-cliff
        # test): compaction at the auto-compact window (400,000, or the model's own where smaller)
        # less 33,000. Every other family at the most a run sends.
        expected = (
            min(window, 400_000) - 33_000 if "claude" in model_id else MOST_TRIGGER_TOKENS
        )
        assert main.compaction_threshold(model_id) == expected, model_id
    monkeypatch.setenv("OPENAI_BASE_URL", "https://openrouter.ai/api/v1")
    assert main.compaction_threshold("openai/qwen/qwen3-8b") == 100_000


def test_a_grok_or_haiku_5_5_run_compacts_a_step_below_its_price_cliff(monkeypatch):
    """Past a prompt size xAI bills every token of a Grok 4 request higher (200,000), and Anthropic
    every token of a Claude Haiku 5.5 one (100,000): compaction starts a step below, on a key at the
    provider's own address and through OpenBot's gateway, whose address names no provider. The
    cliffs are read from the provider table, so one that moves moves what this expects."""
    main = _main(monkeypatch)
    from context_window import WINDOW_RESERVE_TOKENS
    from model_call_policy import price_cliff, route_policy

    grok = price_cliff(route_policy("xai-api"), "grok-4.3")["above_input_tokens"]
    haiku = price_cliff(route_policy("anthropic-api"), "claude-haiku-5-5")["above_input_tokens"]
    runs = [
        ("xai/grok-4.3", {}, grok),
        ("openai/grok-4.3", {"OPENAI_BASE_URL": "https://api.x.ai/v1"}, grok),
        ("openai/grok-4.3", {"OPENAI_BASE_URL": f"{GATEWAY}/v1"}, grok),
        ("anthropic/claude-haiku-5-5", {}, haiku),
        ("anthropic/claude-haiku-5-5", {"ANTHROPIC_BASE_URL": f"{GATEWAY}/anthropic"}, haiku),
    ]
    for model_id, env, cliff in runs:
        for name in ("OPENAI_BASE_URL", "ANTHROPIC_BASE_URL"):
            monkeypatch.delenv(name, raising=False)
        for name, value in env.items():
            monkeypatch.setenv(name, value)
        threshold = main.compaction_threshold(model_id)
        if "claude" in model_id:
            # Claude Code's rule: compaction at the auto-compact window (400,000, or the model's own
            # where smaller) less 33,000, past the cliff on a window that large, as Claude Code
            # compacts Claude Haiku 5.5 (the LangGraph engine's price-cliff test holds the same).
            from context_window import context_window_for

            window = context_window_for(model_id) or 1_000_000
            assert threshold == min(window, 400_000) - 33_000, (model_id, env, threshold)
            continue
        assert threshold + WINDOW_RESERVE_TOKENS <= cliff, (model_id, env, threshold)
