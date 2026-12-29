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
from empty_turns import without_empty_turns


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


def _messages(input_data: RunAgentInput, system_message: str) -> list[LLMMessage]:
    """What the model is sent: the run's thread, as it came.

    Progress reminders on a long job come from OpenBot's server, in the person's turn, like any
    AG-UI Bot's: nothing is added here.
    """
    messages = [LLMMessage(role=Role.SYSTEM, content=system_message)]
    for message in input_data.messages:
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
        agent.input_messages = _messages(input_data, agent.config.system_message)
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
