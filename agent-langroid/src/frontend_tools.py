"""Supply AG-UI tool schemas and returned history to Langroid's public LLM API."""

from copy import deepcopy

from ag_ui.core import (
    EventType,
    RunAgentInput,
    TextMessageContentEvent,
    TextMessageEndEvent,
    TextMessageStartEvent,
    Tool,
)
from ag_ui_langroid import LangroidAgent
from langroid import ChatAgent, ChatAgentConfig, ChatDocument, ToolMessage
from langroid.language_models.base import LLMFunctionSpec, LLMMessage, OpenAIToolCall, Role
from empty_turns import without_empty_turns, words
from progress_reminder import (
    CALLED,
    OTHER,
    PERSON,
    QUIET,
    REMINDER,
    REMINDER_IN_TURN,
    RESULT,
    SAID,
    is_openai_model,
    reminder_places,
)


def _tool_message(tool: Tool) -> type[ToolMessage]:
    class FrontendTool(ToolMessage):
        request: str = tool.name
        purpose: str = tool.description
        strict: bool = False

        @classmethod
        def llm_function_schema(cls, request=False, defaults=True):
            return LLMFunctionSpec(
                name=tool.name,
                description=tool.description,
                parameters=deepcopy(tool.parameters),
            )

    return FrontendTool


def _text(content) -> str:
    if isinstance(content, list):
        return "\n".join(part.text for part in content if part.type == "text")
    return content or ""


def _kind(message) -> str:
    """What an AG-UI message is, for the reminder rule (shared/progress_reminder.py)."""
    role = getattr(message, "role", None)
    if role == "user":
        return PERSON
    if role == "tool":
        return RESULT
    if role != "assistant":
        return OTHER
    # Words as sent (shared/empty_turns.py): LiteLLM's placeholder in a thread from before is none.
    if words(_text(getattr(message, "content", None))) is not None:
        return SAID
    return CALLED if getattr(message, "tool_calls", None) else QUIET


def reminder_form(chat_model: str) -> str:
    """`system` or `turn`: how the model Langroid is given as `chat_model` is sent the reminder.

    Every provider but OpenAI goes through litellm, which moves every system message into the
    request's system prompt for Claude and Gemini: a reminder there would land at the top and change
    the cached prefix. Those models, and any other but OpenAI's own, get it in the person's turn,
    saying it comes from the app, which litellm sends in the same turn as the tool results. OpenAI's
    own models take a system message anywhere in the thread, so they get one. A model on Langroid's
    own client is one litellm does not know, served by someone's own endpoint, so it gets the turn.
    """
    route = chat_model.strip().lower()
    if not route.startswith("litellm/openai/"):
        return "turn"
    model = route.removeprefix("litellm/openai/").removeprefix("responses/")
    return "system" if is_openai_model(model, prefixed=False) else "turn"


def _reminder(form: str) -> LLMMessage:
    if form == "system":
        return LLMMessage(role=Role.SYSTEM, content=REMINDER)
    return LLMMessage(role=Role.USER, content=REMINDER_IN_TURN)


def _messages(input_data: RunAgentInput, system_message: str, form: str) -> list[LLMMessage]:
    """What the model is sent: the run's thread, with a reminder after a long silent stretch.

    The reminders are worked out from the thread on every run (shared/progress_reminder.py), so
    each one lands where it was first sent, and only ever after results. They are only in what the
    model is sent: the events this run streams come from the model's answer, never from these
    messages.
    """
    after = set(
        reminder_places(
            [_kind(message) for message in input_data.messages], only_after_results=True
        )
    )
    messages = [LLMMessage(role=Role.SYSTEM, content=system_message)]
    for index, message in enumerate(input_data.messages):
        content = getattr(message, "content", None)
        if isinstance(content, list):
            content = _text(content)
        calls = getattr(message, "tool_calls", None)
        messages.append(
            LLMMessage(
                role=Role.SYSTEM if message.role == "developer" else Role(message.role),
                content=content,
                tool_call_id=getattr(message, "tool_call_id", None),
                tool_calls=[OpenAIToolCall.from_dict(call.model_dump()) for call in calls]
                if calls
                else None,
            )
        )
        if index in after:
            messages.append(_reminder(form))
    return messages


def _sending_words_as_said(llm) -> None:
    """Each request `llm` builds sends every step with only the words the model said.

    Langroid writes a step that only called a tool with "" for its words, and LiteLLM sends Claude
    a "" turn as "[System: Empty message content sanitised to satisfy protocol]", as though the
    model had said it. Live, Claude Sonnet 5.5 copied it from its own history and said it to the
    person 4 or 5 times on a 30-step job. The request's chat messages go through the rule every
    LiteLLM Bot shares (shared/empty_turns.py) once Langroid has built them, for every route,
    streamed or not; Langroid's own messages are left as they were.
    """
    prepare = llm._prep_chat_completion

    def prepare_words_as_said(*args, **kwargs):
        request = prepare(*args, **kwargs)
        request["messages"] = without_empty_turns(request["messages"])
        return request

    llm._prep_chat_completion = prepare_words_as_said


class _RequestAgent(ChatAgent):
    def __init__(self, config: ChatAgentConfig):
        super().__init__(config)
        _sending_words_as_said(self.llm)
        self.input_messages: list[LLMMessage] = []
        self.response_ids: list[str] = []
        self.words: list[str] = []

    def _clone_extra_state(self, new_agent):
        new_agent.input_messages = self.input_messages
        new_agent.response_ids = self.response_ids
        new_agent.words = self.words

    def llm_response(self, message=None):
        response = self.llm_response_messages(self.input_messages)
        if response is not None:
            self.response_ids.append(response.id())
            if response.oai_tool_calls and isinstance(response.content, str):
                self.words.append(response.content.strip())
        return response


class FrontendToolsAgent(LangroidAgent):
    async def run(self, input_data: RunAgentInput):
        # ag-ui-langroid 0.1.1 forwards only tool names and the latest user text.
        # https://github.com/ag-ui-protocol/ag-ui/tree/main/integrations/langroid
        # Keep its event encoding, but use each run's complete history and schemas.
        agent = _RequestAgent(self._agent.config.model_copy(deep=True))
        agent.input_messages = _messages(
            input_data,
            agent.config.system_message,
            reminder_form(agent.config.llm.chat_model),
        )
        for tool in input_data.tools:
            agent.enable_message(_tool_message(tool), use=True, handle=False)
        adapter = LangroidAgent(name=self.name, agent=agent)
        try:
            async for event in adapter.run(input_data):
                # ag-ui-langroid drops the words a model writes alongside a tool call ("clearing
                # placeholder text"), so a line the model says while it works never reached the
                # person. They go out first, as the message the call belongs to.
                if event.type == EventType.TOOL_CALL_START and agent.words:
                    words = agent.words.pop(0)
                    if words and event.parent_message_id:
                        yield TextMessageStartEvent(
                            type=EventType.TEXT_MESSAGE_START,
                            message_id=event.parent_message_id,
                            role="assistant",
                        )
                        yield TextMessageContentEvent(
                            type=EventType.TEXT_MESSAGE_CONTENT,
                            message_id=event.parent_message_id,
                            delta=words,
                        )
                        yield TextMessageEndEvent(
                            type=EventType.TEXT_MESSAGE_END,
                            message_id=event.parent_message_id,
                        )
                yield event
        finally:
            for response_id in agent.response_ids:
                ChatDocument.delete_id(response_id)
