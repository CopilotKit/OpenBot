"""A Claude model's progress updates, asked for and shown as the Bot's own lines.

SOME CLAUDE MODELS WRITE THEIR LINES AS THINKING. Claude Opus 5.5, Sonnet 5.5, Fable 5, 5.1 and 5.2
and Mythos 5.1 and 5.2 write a short progress update before a tool call, and it "comes back as its
own `thinking` block with its own `signature` ... immediately before the `tool_use` ... block it
introduces" (platform.claude.com/docs/en/build-with-claude/thinking#progress-updates). Under the
default `display`, "omitted", its text is empty, so a Bot on one of them said nothing however long
the job, where every other model says the lines OpenBot's instructions ask for in plain text.

So a run on one of those models asks for them: `thinking: {"type": "adaptive", "display":
"updates"}`, with the beta header `thinking-display-updates-2026-08-18` that value needs. Under it
reasoning blocks stay empty and "any `thinking` block with non-empty text is a progress update, so
render those and nothing else". Every other model is sent what it was before.

THE LINE IS SHOWN; THE BLOCK IS KEPT. What the run streams has each progress update as the Bot's
text, where it was written, ahead of the call it introduces; an empty block shows nothing. The
graph's state keeps the model's message as Claude gave it, thinking blocks and signatures intact,
so the next step sends them back unchanged as the docs require. Only the AG-UI side changes: the
streamed chunks, and the snapshot the conversation is kept as, which says the line under the id it
streamed with (ag-ui-langgraph puts only a message's first `text` block in a snapshot).
"""

import re
from dataclasses import dataclass, field

# The beta header `display: "updates"` needs; without it the value is a 400.
UPDATES_BETA = "thinking-display-updates-2026-08-18"
UPDATES_THINKING = {"type": "adaptive", "display": "updates"}

# The models that write progress updates, by id: `claude-opus-5-5`, `-5-6`, `claude-sonnet-5-5`,
# `-5-6`, `claude-fable-5`, `-5-1`, `-5-2`, `claude-mythos-5`, `-5-1`, `-5-2`. A gateway's spellings
# too: `anthropic/` ahead, a dot for the version's dash (`claude-opus-5.5`), a date after. Not Opus 5,
# Sonnet 5, Haiku, any 4.x, or a version not named here (`claude-fable-5-3`).
_WRITES_UPDATES = re.compile(
    r"^claude-(?:(?:fable|mythos)-5(?:[-.][12])?|(?:opus|sonnet)-5[-.][56])(?:-\d{8})?$",
    re.IGNORECASE,
)


def writes_progress_updates(model: str) -> bool:
    """Whether this Claude model writes progress updates as thinking blocks."""
    return bool(_WRITES_UPDATES.match(re.split(r"[/:]", model.strip())[-1]))


def anthropic_kwargs(model: str) -> dict:
    """What langchain-anthropic's `ChatAnthropic` is given to ask this model for its updates."""
    if not writes_progress_updates(model):
        return {}
    return {"thinking": dict(UPDATES_THINKING), "betas": [UPDATES_BETA]}


def asks_for_updates(model) -> bool:
    """Whether this chat model, as built for the run, asks for progress updates."""
    thinking = getattr(model, "thinking", None)
    return isinstance(thinking, dict) and thinking.get("display") == "updates"


@dataclass
class ProgressLines:
    """A run's progress lines: whether it asked for them, and what each streamed message said."""

    asked: bool = False
    # What each model step said in progress updates so far, by the step's LangChain run id, and
    # the block its latest line came from.
    said: dict = field(default_factory=dict)
    latest: dict = field(default_factory=dict)
    # What each finished step said, by the id of the message it ended as.
    lines: dict = field(default_factory=dict)

    def ended(self, event) -> None:
        """A model step ended: what it said is kept under the id of the message it ended as."""
        if event.get("event") != "on_chat_model_end":
            return
        said = self.said.pop(event.get("run_id"), "")
        self.latest.pop(event.get("run_id"), None)
        output = (event.get("data") or {}).get("output")
        message_id = output.get("id") if isinstance(output, dict) else getattr(output, "id", None)
        if said and isinstance(message_id, str):
            self.lines[message_id] = said

    def in_snapshot(self, snapshot):
        """The snapshot, each step's message saying its progress updates ahead of any words of its own.

        ag-ui-langgraph gives an assistant message only its first `text` block, so a step whose
        only words were a progress update would otherwise be kept with none.
        """
        if not self.lines:
            return snapshot
        messages = []
        for message in snapshot.messages:
            said = self.lines.get(message.id) if getattr(message, "role", None) == "assistant" else None
            if said:
                own = message.content if isinstance(message.content, str) else ""
                message = message.model_copy(
                    update={"content": f"{said}\n\n{own}" if own.strip() else said}
                )
            messages.append(message)
        return snapshot.model_copy(update={"messages": messages})


def _text(block) -> str:
    text = block.get("thinking") if isinstance(block, dict) else None
    return text if isinstance(text, str) else ""


def as_lines(event, lines: ProgressLines):
    """A model step's streamed chunk, with each progress update as text and other thinking left out.

    Only for a run that asked for updates, where every thinking block with text is one. A block's
    signature, and a block with no text, reach no one through AG-UI: the graph keeps them for the
    model. A second update in the same step goes on a line of its own after the first.
    """
    if not lines.asked or event.get("event") != "on_chat_model_stream":
        return event
    chunk = (event.get("data") or {}).get("chunk")
    content = chunk.get("content") if isinstance(chunk, dict) else getattr(chunk, "content", None)
    if not isinstance(content, list) or not any(
        isinstance(block, dict) and block.get("type") == "thinking" for block in content
    ):
        return event
    step = event.get("run_id")
    kept = []
    for block in content:
        if not (isinstance(block, dict) and block.get("type") == "thinking"):
            kept.append(block)
            continue
        text = _text(block)
        if not text:
            continue
        index = block.get("index")
        if step in lines.latest and lines.latest[step] != index:
            text = "\n\n" + text
        lines.latest[step] = index
        kept.append({"type": "text", "text": text, **({"index": index} if index is not None else {})})
        lines.said[step] = lines.said.get(step, "") + text
    # A new list and a new chunk: the chunk the model client aggregates is never changed.
    clean = (
        {**chunk, "content": kept}
        if isinstance(chunk, dict)
        else chunk.model_copy(update={"content": kept})
    )
    return {**event, "data": {**event["data"], "chunk": clean}}
