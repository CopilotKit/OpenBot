"""A model call that fails for a passing reason is asked again, by itself, and the turn carries on.

THE POLICY IS SHARED, NOT KEPT HERE. Every number and every rule that sorts a failure (how many
tries, how long between them, which provider answers are temporary and which need the person) comes
from `shared/model_retry.py`, which reads `shared/model-retry.json`: the same file the built-in
Bot, the LangGraph TypeScript engine and the model gateway read through `shared/model-retry.ts`,
held to the same real provider answers (`shared/fixtures/provider-answers.json`). So a Bot behaves
the same whichever engine runs it, and a change to the policy is one change to that file. Why each
rule is what it is, with the leaders' published behaviour it follows, is written in model-retry.ts.

In short, Claude Code's numbers (https://code.claude.com/docs/en/errors): a dropped connection, a
server error, an overload and a passing 429 throttle are asked again up to 10 times, from 500 ms
doubling to 32 s apart with a quarter's jitter either way, or after the wait the provider asked for
(`retry-after-ms`, `retry-after`, or Google's `retryDelay` and "Please retry in 10.2s" in its body).
A stalled stream, or a request that got no answer in the client's time, is asked again once; a
connection that never opened, twice. Out of credit, a spend limit, a daily quota, a bad key and any
other 4xx are said at once, as is `x-should-retry: false`. A run somebody watches waits out a wait
the provider asks for of up to a minute; an unattended run (a routine, a task, a check-in: the server
sends `openbotUnattended`) waits out one of up to five minutes. Longer is told to the person.

THIS MODULE is the engine's part: asking a LangChain model again, telling the person meanwhile, and
carrying on an answer that broke part way. Anthropic's recovery for a stream interrupted part way:
keep what was received and ask again with a user message that says the response was interrupted and
to continue from where it left off. "Tool use and thinking blocks cannot be partially recovered"
(https://platform.claude.com/docs/en/build-with-claude/streaming, "Error recovery"). So a step whose
answer broke after it began to speak is asked again with its words so far and `CONTINUE`; the words
stay on the person's screen, under the same message, and the step's message holds them followed by
what the next try said. A call the broken try was still writing is closed on the stream
(`ToolAwareAgent`), never run, and the step is asked again for it: a call only runs once its step is
whole, so none is ever run twice.

ONE OWNER OF RETRIES. The provider SDKs' own retries are switched off where the client is built
(`main._retries`), so a failure is asked again here and nowhere else: ten tries, not ten times three.
A run the server retries itself (`openbotSendOnce`) is asked once, as before.

WHAT THE PERSON SEES: while a step waits to be asked again, the run sends AG-UI's own CUSTOM event
`openbot.reconnecting` (`{attempt, attempts, retryInMs}`), and `openbot.reconnected` once the answer
is coming again. Plain AG-UI, so any Bot can send it and the app draws it the same for all. Only
when the tries are used up does the run end with its RUN_ERROR, as before.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sys
from pathlib import Path

# `shared/` sits beside this engine's directory in the repository, and at /shared in the image.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from model_retry import (  # noqa: E402,F401  (the policy, re-exported for this engine's callers)
    RETRIES,
    RETRY_POLICY,
    Next,
    Passing,
    Retries,
    SortedAnswer,
    asked_wait_ms,
    links,
    passing_failure,
    quota_of,
    sort_model_failure,
    sort_provider_answer,
    status_of,
    tries_for,
    use_retry_timing,
)

logger = logging.getLogger(__name__)

# The AG-UI CUSTOM event a run sends while it waits to ask its model again.
RECONNECTING = "openbot.reconnecting"
# The AG-UI CUSTOM event a run sends once the model's answer is coming again.
RECONNECTED = "openbot.reconnected"

# What a step is asked when its answer broke after it had begun to speak: what it said, as its own
# message, then this. Written for the model; the same words as the TypeScript engine's.
CONTINUE = (
    "Your previous response was interrupted by a dropped connection right after the words above. "
    "Continue from exactly where it left off. Do not repeat anything you already said."
)


# Blocks a provider puts first in an answer, which a carried-on step's earlier words go after.
_LEADING = frozenset({"thinking", "redacted_thinking", "reasoning"})


def _words(content) -> str:
    """The words a chunk says: its text, never its thinking or a call."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(
            part.get("text", "")
            if isinstance(part, dict) and part.get("type") in ("text", "output_text")
            else (part if isinstance(part, str) else "")
            for part in content
        )
    return ""


def carried_on(answer, before: str, message_id: str | None):
    """A step's answer, carried on from a try that broke after saying `before`: the words said
    first, then what the try that answered said, under the message the person has been reading.
    Thinking stays first, where Anthropic asks for it, and nothing else of the answer moves."""
    if not before:
        return answer
    content = answer.content
    if isinstance(content, str):
        content = before + content
    else:
        blocks = list(content)
        at = next(
            (
                index
                for index, block in enumerate(blocks)
                if not (isinstance(block, dict) and block.get("type") in _LEADING)
            ),
            len(blocks),
        )
        content = [*blocks[:at], {"type": "text", "text": before}, *blocks[at:]]
    update = {"content": content}
    if message_id:
        update["id"] = message_id
    return answer.model_copy(update=update)


def _heard():
    """A listener for one try: the words it streamed, whether it began a call, and its message id.

    A plain callback handler, not a streaming one: it makes no call stream that would not have, and
    hears every chunk of one that does (the AG-UI endpoint streams every call).
    """
    from langchain_core.callbacks import AsyncCallbackHandler

    class Heard(AsyncCallbackHandler):
        def __init__(self):
            self.words = ""
            self.calling = False
            self.message_id = None

        async def on_llm_new_token(self, token, *, chunk=None, **kwargs):
            message = getattr(chunk, "message", None)
            if message is None:
                return
            if self.message_id is None and isinstance(getattr(message, "id", None), str):
                self.message_id = message.id
            self.words += _words(message.content)
            if getattr(message, "tool_call_chunks", None):
                self.calling = True

    return Heard()


async def _tell(name: str, value: dict) -> None:
    """An AG-UI CUSTOM event, through the graph's own callbacks; nothing outside a run."""
    from langchain_core.callbacks import adispatch_custom_event

    try:
        await adispatch_custom_event(name, value)
    except RuntimeError:
        # No run to tell (the node called on its own, as some tests do).
        return


def _run_mode() -> str:
    """Whether somebody watches this run: "unattended" when the server said nobody does
    (`openbotUnattended`, read into the run's `RunTools`), "attended" otherwise."""
    from .tool_runtime import current_tools

    return "unattended" if current_tools().unattended else "attended"


_RETRIED = "_openbot_retried"


def _note_retried(error: BaseException, count: int, asked_ms: int | None) -> None:
    """Notes on an error this step gave up on what it retried first, for its RUN_ERROR."""
    details = {"retryCount": count}
    if asked_ms is not None:
        details["retryAfterMs"] = asked_ms
    try:
        setattr(error, _RETRIED, details)
    except (AttributeError, TypeError):
        pass  # An exception that takes no attributes keeps its own.


def retry_metadata(error: BaseException | None) -> dict:
    """What a failed step retried, as the RUN_ERROR's metadata says it to OpenBot.

    The fields any AG-UI Bot may send (docs/agent-frameworks.md, "Errors and retries"), named after
    the providers' headers: `retryCount` (the SDKs' `X-Stainless-Retry-Count`) and `retryAfterMs`
    (`retry-after-ms`). OpenBot then never retries on top of this engine's own tries while a person
    watches. Read from the error or anything it wraps; empty when nothing was noted.
    """
    seen = set()
    link = error
    while link is not None and id(link) not in seen and len(seen) < 16:
        seen.add(id(link))
        details = getattr(link, _RETRIED, None)
        if isinstance(details, dict):
            return dict(details)
        link = link.__cause__ or link.__context__
    return {}


async def ask(model, messages, *, retries: bool = True, mode: str | None = None):
    """One step's model call, asked again for a passing failure, by the shared policy.

    `retries` is false for a run the server retries itself (`openbotSendOnce`): asked once.
    `mode` is "attended" or "unattended"; unset, it is this run's, as the server sent it.
    """
    from langchain_core.messages import AIMessage, HumanMessage
    from langchain_core.runnables.config import ensure_config, merge_configs

    tries = Retries(mode or _run_mode())
    said = ""
    message_id = None
    while True:
        heard = _heard()
        asked = (
            [*messages, AIMessage(content=said), HumanMessage(content=CONTINUE)]
            if said.strip()
            else messages
        )
        try:
            answer = await model.ainvoke(
                asked, config=merge_configs(ensure_config(), {"callbacks": [heard]})
            )
        except Exception as error:
            # Not a try that broke while it was writing a call: Claude Code doesn't re-run a request
            # once a tool call has started, and keeps what was completed; the run ends here and the
            # server carries it on from where it was (run-carry-on.ts), as for the built-in Bot.
            passing = passing_failure(error) if retries and not heard.calling else None
            following = tries.next(passing) if passing else None
            if following is None:
                if passing:
                    _note_retried(error, tries.count, passing.asked_ms)
                if passing and tries.count:
                    logger.warning(
                        json.dumps(
                            {
                                "type": "model-call-retries-used-up",
                                "kind": passing.kind,
                                "retries": tries.count,
                                "mode": tries.mode,
                            }
                        )
                    )
                raise
            if heard.words and message_id is None:
                message_id = heard.message_id
            said += heard.words
            await _tell(
                RECONNECTING,
                {
                    "attempt": following.attempt,
                    "attempts": following.attempts,
                    "retryInMs": following.wait_ms,
                },
            )
            # The error's class only: its message can carry an address, its body a request.
            logger.warning(
                json.dumps(
                    {
                        "type": "model-call-retrying",
                        "kind": passing.kind,
                        "attempt": following.attempt,
                        "attempts": following.attempts,
                        "waitMs": following.wait_ms,
                        "said": bool(said),
                        "calling": heard.calling,
                        "error": type(error).__name__,
                    }
                )
            )
            # jittered: drawn in shared/model_retry.py's Retries.next, a quarter either way; a
            # provider's own retry-after is waited as asked, as the Anthropic and OpenAI SDKs do.
            await asyncio.sleep(following.wait_ms / 1000)
            continue
        if tries.count:
            logger.warning(json.dumps({"type": "model-call-recovered", "retries": tries.count}))
        return carried_on(answer, said, message_id)
