"""A step with its tools off keeps its tool list, with tool_choice "none" where its caller says so.

Candidate 2 on staging (12 Dec 2026): the last step of every turn the run guard wound up reached the
ChatGPT plan's harness with no tools, which rewrote the whole prompt and read nothing from cache.
The engine now sends the same tools and `openbotToolChoice: "none"` (agent-langgraph-ts
plan-model.ts), and this harness binds them with tool_choice "none", as OpenAI's caching guide says:
keep the tool definitions, set tool_choice "none" instead of removing them.
"""

from ag_ui.core import Tool

from src.tool_runtime import RunTools, _current, bind_tools


class Recording:
    """A chat model that records what it was bound with, as LangChain's do."""

    def __init__(self):
        self.bound = None

    def bind_tools(self, tools, **kwargs):
        self.bound = (tools, kwargs)
        return self

    def bind(self, **kwargs):
        self.bound = ([], kwargs)
        return self


LOOKUP = Tool(
    name="lookup",
    description="Look something up.",
    parameters={"type": "object", "properties": {"q": {"type": "string"}}},
)


def _bound_with(run: RunTools):
    token = _current.set(run)
    try:
        model = Recording()
        bind_tools(model)
        return model.bound
    finally:
        _current.reset(token)


def test_a_step_with_tools_off_keeps_its_tools_with_tool_choice_none():
    tools, kwargs = _bound_with(RunTools(tools=(LOOKUP,), tool_choice_none=True))
    assert [tool["function"]["name"] for tool in tools] == ["lookup"]
    assert kwargs == {"tool_choice": "none"}


def test_an_ordinary_step_is_bound_as_it_always_was():
    tools, kwargs = _bound_with(RunTools(tools=(LOOKUP,)))
    assert [tool["function"]["name"] for tool in tools] == ["lookup"]
    assert kwargs == {}
