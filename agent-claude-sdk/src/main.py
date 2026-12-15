"""Claude Agent SDK as a Bot, through `ag-ui-claude-sdk`.

This is the row where a plan can stand in for a key. `claude setup-token` mints a
`CLAUDE_CODE_OAUTH_TOKEN` against a Pro or Max subscription and the SDK accepts it, which is why
this harness is the one the model screen offers a subscription on. A plan is one person's, so only
the deployment-started harness takes it; a connected Bot runs on an API key (`_check_credential`).

The precedence trap is the thing to get right: `ANTHROPIC_API_KEY` wins over the OAuth token, so a
deployment that sets both silently bills the key and the plan goes unused. OpenBot sets one.

It runs two ways (`authorised`): started by an OpenBot deployment, on `MANAGED_AGENT_TOKEN`; or run
by anybody and connected to an OpenBot as a Bot, on `BOT_KEY`, with their own Anthropic API key
(docs/agent-frameworks.md, "Reference connected harness").
"""

import hmac
import os

from ag_ui_claude_sdk import add_claude_fastapi_endpoint
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .adapter import OpenBotClaudeAgentAdapter
from .replay import CLAUDE_CODE_DEFAULT_MODEL, context_window_for, finish_regardless, run_model_id
from .run_model_proxy import PROXY_PATH, forward
from run_model_key import RunModelKey  # On the path run_model_proxy puts shared/ on.

TOKEN_HEADER = "x-openbot-agent-token"


PLAN_IS_PERSONAL = (
    "A Claude plan sign-in (CLAUDE_CODE_OAUTH_TOKEN) is personal, and a Bot connected to OpenBot "
    "(BOT_KEY) can be shared with everyone in it, so it needs an Anthropic API key. "
    "Set ANTHROPIC_API_KEY in its place."
)


def _check_credential() -> None:
    """The one Claude credential this harness may run on, checked before it starts.

    - Never both. Anthropic resolves `ANTHROPIC_API_KEY` ahead of `CLAUDE_CODE_OAUTH_TOKEN`, so a
      container given both uses the key and quietly ignores the subscription somebody chose.
    - Never a plan as a connected Bot. A Claude plan is one person's, and Anthropic does not allow
      it to power somebody else's product or agent (code.claude.com/docs/en/agent-sdk/overview:
      "Unless previously approved, Anthropic does not allow third party developers to offer
      claude.ai login or rate limits for their products, including agents built on the Claude
      Agent SDK"). A Bot connected over `BOT_KEY` can be shared with everyone in an OpenBot, so it
      runs on an API key. Started by a deployment (`MANAGED_AGENT_TOKEN` alone), the harness keeps
      the plan: that is OpenBot Desktop's own Claude plan, used by the person who signed in.
    Failing here is the only way either becomes visible: the alternative is a correct-looking Bot
    on the wrong credential.
    """
    key = (os.environ.get("ANTHROPIC_API_KEY") or "").strip()
    plan = (os.environ.get("CLAUDE_CODE_OAUTH_TOKEN") or "").strip()
    connected = bool((os.environ.get("BOT_KEY") or "").strip())
    if key and plan:
        raise SystemExit(
            "Both ANTHROPIC_API_KEY and CLAUDE_CODE_OAUTH_TOKEN are set. Anthropic prefers the key, "
            "so the subscription would be ignored. Set one."
        )
    if connected and plan:
        raise SystemExit(PLAN_IS_PERSONAL)
    if not key and not plan:
        raise SystemExit(
            "Set ANTHROPIC_API_KEY."
            if connected
            else "Set ANTHROPIC_API_KEY, or CLAUDE_CODE_OAUTH_TOKEN from `claude setup-token`."
        )


_check_credential()

app = FastAPI()
# Each run's model calls carry its own gateway token, in its organization. See run_model_proxy.py.
# Not on the model calls Claude Code sends back through here: they are no run, carry no props of
# the server's, and are the largest bodies this harness takes, the whole conversation every step,
# which the middleware would read whole and parse for nothing.
app.add_middleware(RunModelKey, skip_paths=(PROXY_PATH,))


def _same(offered: str, expected: str) -> bool:
    """A constant-time comparison that never raises: bytes, so a non-ASCII header is just wrong."""
    return bool(expected) and hmac.compare_digest(offered.encode("utf-8"), expected.encode("utf-8"))


def _bearer(value: str) -> str:
    """The token of an `Authorization: Bearer <token>` header (RFC 6750), else the header whole."""
    scheme, _, token = value.strip().partition(" ")
    return token.strip() if scheme.lower() == "bearer" and token.strip() else value.strip()


def authorised(headers) -> bool:
    """Whether a request comes from the OpenBot this harness answers.

    Two ways, each on only when its setting is:
    - `MANAGED_AGENT_TOKEN`: run by an OpenBot deployment itself, which sends the token in
      `x-openbot-agent-token`.
    - `BOT_KEY`: connected to an OpenBot as a Bot ("Bring your own agent"), whose Key on the Bot's
      Setup is `Bearer <BOT_KEY>`. OpenBot sends it in `Authorization` on every request.
    Neither set, nothing is answered.
    """
    managed = (os.environ.get("MANAGED_AGENT_TOKEN") or "").strip()
    key = (os.environ.get("BOT_KEY") or "").strip()
    if managed and _same((headers.get(TOKEN_HEADER) or "").strip(), managed):
        return True
    return bool(key) and _same(_bearer(headers.get("authorization") or ""), key)


@app.middleware("http")
async def refuse_without_the_server_token(request: Request, call_next):
    # Claude Code's own model calls come back here with a secret of their query's, from this
    # container's loopback, and carry no server token. See run_model_proxy.py.
    if request.url.path != "/health" and not request.url.path.startswith(PROXY_PATH):
        if not authorised(request.headers):
            return JSONResponse({"error": "unauthorised"}, status_code=401)
    return await call_next(request)


@app.get("/health")
async def health():
    return {"ok": True, "harness": "claude-agent-sdk"}


@app.get("/capabilities")
async def capabilities():
    """What this harness declares in its AG-UI capabilities, where OpenBot reads them, behind the
    same token as a run (docs/agent-frameworks.md, "Everything OpenBot sends and reads"), so a copy
    of it anybody connects is treated as OpenBot's own is:

    - Claude Code defers every tool it is sent and finds them with its own `ToolSearch`, under its
      own names (`mcp__ag_ui__<name>`): `openbot.searchesOwnTools`.
    - Claude Code compacts its own session: `openbot.contextRoom` `{"self": true}`.
    - The window of the model it runs when OpenBot names none (`ANTHROPIC_MODEL`, else Claude
      Code's default), where the shared table knows it: `openbot.contextWindow`.
    """
    custom = {
        "openbot.searchesOwnTools": {"version": 1},
        "openbot.contextRoom": {"self": True},
    }
    window = context_window_for(run_model_id({}) or CLAUDE_CODE_DEFAULT_MODEL)
    if window is not None:
        custom["openbot.contextWindow"] = {"tokens": window}
    return {"custom": custom}


@app.api_route(PROXY_PATH + "{path:path}", methods=["GET", "POST"])
async def run_model(request: Request, path: str):
    return await forward(request, path)


add_claude_fastapi_endpoint(
    app=app,
    adapter=OpenBotClaudeAgentAdapter(name="openbot"),
    path="/",
)

model_adapter = OpenBotClaudeAgentAdapter(name="openbot-model", model_only=True)
add_claude_fastapi_endpoint(
    app=app,
    adapter=model_adapter,
    path="/model",
)


class CancelModelRun(BaseModel):
    threadId: str = Field(min_length=1, max_length=128)


@app.post("/model/cancel")
async def cancel_model_run(request: CancelModelRun):
    # Finished even if the caller stops waiting: the plan model gives up on this request after 5s.
    await finish_regardless(model_adapter.interrupt(request.threadId))
    return {"ok": True}
