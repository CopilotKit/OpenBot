"""A word now and then on a long job: the reminder this Bot adds after a stretch of silent steps.

The Bot's instructions already ask for a line every so often on a long job, and Claude's progress
updates are shown (progress_updates.py). Measured live, that was not enough on this Bot: Claude
Sonnet 5.5 wrote one line on a 30-step job, twice. Anthropic's answer for a harness whose long
tool-calling turns still go quiet (Prompting Claude Sonnet 5.5, "User-facing progress updates",
https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#user-facing-progress-updates):
count consecutive tool-calling steps that send the person no text or progress update, and after
several in a row, for example five, append a one-turn reminder after the latest tool results, as a
system message. Leave each reminder in place on later requests, so the prompt cache and the model's
preserved thinking stay intact, and do not keep sending them to a turn that stays quiet, since
frequent harness text after tool results reads as a possible prompt injection.

WHAT THIS BOT DOES. A step that calls tools and says nothing is a silent step. After five in a row,
the next model call is sent the reminder right after the fifth step's results. One per silent
stretch: the count starts again only when the model says a line (or the person speaks), so a job
that stays quiet hears it once, and a short job never. Each run carries the whole thread, so the
reminders are worked out from it on every call and land in the same places every time: nothing is
remembered between runs, and a reminder never moves once sent.

The reminder is only in what the model is sent. The graph's state, the run's events and its
snapshot do not carry it, so the person never sees it, and nothing else in the model's history
changes.

FOR EVERY MODEL, in the form it takes: a system message where the provider places one mid-thread
(Claude models that take mid-conversation system messages, OpenAI's own models), and otherwise a
message in the person's turn that says where it comes from (older Claude, Gemini, any other model,
and a ChatGPT plan, whose backend lifts every system message into its one `instructions` field). A
Claude proxy that refuses a system message mid-thread is sent the other form, for the life of the
process.
"""

import re

from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
    convert_to_messages,
)

# Silent tool steps in a row before the reminder, as Anthropic's example gives it.
SILENT_STEPS = 5

# Anthropic's wording, for the person rather than "the user", with the one case where no line is
# wanted: a run nobody is watching is told to write none while it works.
REMINDER = (
    "The person hasn't heard from you in a while: say in a few words what you're doing, then "
    "continue. If your instructions say nobody is watching this run, just continue."
)

# The same words in the person's turn, said to be the app's and not theirs.
REMINDER_IN_TURN = (
    "(A note from the app running this conversation, not a message from the person.) " + REMINDER
)

SYSTEM = "system"
TURN = "turn"

# The Claude models that take a system message mid-conversation, as Anthropic lists them: Fable 5,
# 5.1 and 5.2, Mythos 5, 5.1 and 5.2, Opus 5.5, Opus 5, Opus 4.8, Sonnet 5.5 and Haiku 5.5 (not
# Sonnet 5). After a gateway's prefix, in a dotted spelling, with a date after it, never a later
# minor version.
_TAKES_SYSTEM = re.compile(
    r"(?:^|[^a-z0-9])claude-(?:fable-5(?:-[12])?|mythos-5(?:-[12])?|opus-5(?:-5)?|opus-4-8"
    r"|sonnet-5-5|haiku-5-5)(?!-\d{1,2}(?:\D|$))(?![a-z0-9.])"
)

# OpenAI's own models, which take a system or developer message anywhere in the thread.
_OPENAI_MODEL = re.compile(r"^(?:openai[:/])?(?:gpt-|chatgpt-|codex-|o\d)")

# The Claude addresses that refused a system message mid-thread, for the life of the process.
_system_refused: set[str] = set()


def _id(model: str) -> str:
    return re.sub(r"(\d)\.(\d)", r"\1-\2", model.strip().lower())


def _name(model) -> str:
    name = getattr(model, "model", None) or getattr(model, "model_name", None)
    return name if isinstance(name, str) else ""


def _anthropic(model) -> bool:
    try:
        from langchain_anthropic import ChatAnthropic
    except ImportError:
        return False
    return isinstance(model, ChatAnthropic)


def _address(model) -> str:
    return (getattr(model, "anthropic_api_url", None) or "").strip() or "https://api.anthropic.com"


def reminder_form(model) -> str:
    """How this chat model is sent the reminder: `SYSTEM` or `TURN`."""
    try:
        from langchain_openai.chat_models.codex import _ChatOpenAICodex
    except ImportError:
        _ChatOpenAICodex = ()
    if isinstance(model, _ChatOpenAICodex):
        # The Codex backend takes no system message in its input: the integration moves each one
        # into `instructions`, which would change the top of every later request.
        return TURN
    if _anthropic(model):
        takes = _TAKES_SYSTEM.search(_id(_name(model)))
        return SYSTEM if takes and _address(model) not in _system_refused else TURN
    try:
        from langchain_openai import ChatOpenAI
    except ImportError:
        return TURN
    if isinstance(model, ChatOpenAI):
        return SYSTEM if _OPENAI_MODEL.match(_name(model).strip().lower()) else TURN
    return TURN


def in_place(model):
    """The model, set to send a system message where it stands rather than lift it to the top.

    langchain-anthropic sends one in place only for a model whose profile says it may, and a
    gateway's spelling of a Claude model (`anthropic/claude-sonnet-5.5`) has no profile.
    """
    if _anthropic(model) and not (model.profile or {}).get("mid_conversation_system_messages"):
        model.profile = {**(model.profile or {}), "mid_conversation_system_messages": True}
    return model


def refuses_system_reminder(error: BaseException) -> bool:
    """A Claude proxy that takes no system message mid-thread: a 4xx naming the system role."""
    try:
        from anthropic import APIStatusError
    except ImportError:
        return False
    seen = set()
    while error is not None and id(error) not in seen:
        seen.add(id(error))
        if isinstance(error, APIStatusError) and error.status_code < 500:
            body = error.body if isinstance(error.body, (str, dict)) else ""
            if re.search(r"\bsystem\b", f"{error} {body}", re.IGNORECASE):
                return True
        error = error.__cause__
    return False


def stop_system_reminders(model) -> None:
    """Send this model, and every later one at its address, the reminder in the person's turn."""
    if _anthropic(model):
        _system_refused.add(_address(model))


def _words(content, updates: bool) -> str:
    """What a step said to the person: its text, and its progress updates where they were asked."""
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    said = []
    for block in content:
        if isinstance(block, str):
            said.append(block)
        elif isinstance(block, dict) and block.get("type") == "text":
            said.append(str(block.get("text") or ""))
        elif updates and isinstance(block, dict) and block.get("type") == "thinking":
            # Under `display: "updates"` a thinking block with text is a progress update.
            said.append(str(block.get("thinking") or ""))
    return "".join(said)


def said_line(message: AIMessage, updates: bool) -> bool:
    """Whether a step said a line to the person: its words, Claude's progress updates included.

    A step from the thread the server sent carries its progress update as its text (the snapshot
    keeps it so); a step made in this run still carries it as a thinking block.
    """
    return _words(message.content, updates).strip() != ""


def reminder_places(messages, updates: bool) -> list[str]:
    """Where the reminders go: the call id of each result a reminder follows.

    The last result of the step that ended a silent stretch, when the model went on after it: a
    step answered and followed by the person's own words is left alone, since their turn starts
    the count again anyway.
    """
    places: list[str] = []
    silent = 0
    reminded = False
    # The step whose results end with a reminder, once they are all in.
    due = False
    previous: BaseMessage | None = None
    for message in convert_to_messages(messages):
        kind = message.type
        if due and kind != "tool":
            if kind == "ai" and isinstance(previous, ToolMessage):
                places.append(previous.tool_call_id)
            due = False
        previous = message
        if kind == "human":
            silent = 0
            reminded = False
            continue
        if kind != "ai":
            continue
        if said_line(message, updates):
            silent = 0
            reminded = False
            continue
        if not message.tool_calls:
            continue
        silent += 1
        if silent >= SILENT_STEPS and not reminded:
            due = True
            reminded = True
    # The latest results: the call about to be made is the first one sent the reminder.
    if due and isinstance(previous, ToolMessage):
        places.append(previous.tool_call_id)
    return places


def _reminder(form: str) -> BaseMessage:
    return SystemMessage(content=REMINDER) if form == SYSTEM else HumanMessage(content=REMINDER_IN_TURN)


def _is_reminder(message) -> bool:
    return isinstance(message, (SystemMessage, HumanMessage)) and message.content in (
        REMINDER,
        REMINDER_IN_TURN,
    )


def _without(value):
    if isinstance(value, list):
        return [_without(item) for item in value if not _is_reminder(item)]
    if isinstance(value, dict):
        return {key: _without(item) for key, item in value.items()}
    return value


def out_of_sight(event):
    """A model step's LangChain event, without the reminder in the input it records.

    ag-ui-langgraph passes each LangChain event on as it came, as a RAW event and as the
    `rawEvent` of the events made from it, and a model step's start and end record everything the
    model was sent. The reminder is the model's alone, so it is left out there too.
    """
    data = event.get("data") if isinstance(event, dict) else None
    if not isinstance(data, dict) or "input" not in data:
        return event
    return {**event, "data": {**data, "input": _without(data["input"])}}


def with_reminders(sent: list[BaseMessage], places: list[str], form: str) -> list[BaseMessage]:
    """What one model call is sent: `sent`, with a reminder after each result named in `places`."""
    if not places:
        return list(sent)
    after = set(places)
    result = []
    for message in sent:
        result.append(message)
        if isinstance(message, ToolMessage) and message.tool_call_id in after:
            after.discard(message.tool_call_id)
            result.append(_reminder(form))
    return result
