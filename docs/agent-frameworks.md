# Connect your agent's framework

A Bot you connect from your own AG-UI agent gets two instructions from OpenBot on every run: its
role, and the guidance on the apps and tools it may use. Some frameworks' AG-UI adapters drop them
before they reach the model. The Bot still connects, answers and calls tools, but it doesn't follow
its role. This page gives, for each of those frameworks, the few lines you add to your own agent so
its model is told both, once, on every run.

Each snippet below was tested end to end against OpenBot, on the framework's official AG-UI example
with the snippet added and nothing else: the model was told the role and the tool guidance exactly
once, as instructions, on a new conversation, on every run that carried a turn on after a tool,
a question to the person or an approval, and after the role was changed. The LangGraph and Mastra
setups for `ag-ui-langgraph` 0.1.0 and `@ag-ui/mastra` 2.1.0, the first releases that take run
guidance, follow those receivers' own guides, linked from each.

## Connect your agent as a Bot

Any agent that speaks AG-UI connects as a Bot in three steps:

1. Open **Bots** in the sidebar, press **New Bot** and type the Bot's **Name**.
2. Press **Bring your own agent** and choose the framework your agent is built with. If it isn't
   listed, choose "An agent you already run".
3. Type the **Agent address** and press **Create Bot**. OpenBot checks that the agent answers before
   it makes the Bot.

The **Key** is optional. Leave it empty for an agent that answers without one, such as a public
endpoint. Fill it in only when your agent checks a token, and OpenBot then sends it as the
`Authorization` header on every request.

You connect the agent yourself, and a Bot won't do it for you. Every conversation with the Bot goes
to the address you give, so only you decide which address that is. Claude and ChatGPT work the same
way: you add a custom connector yourself in Settings, never from a chat
([Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp),
[ChatGPT](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-connectors)).

Ask your Bot how to connect your agent and give it the address. Its answer links to New Bot with
the address filled in: `/bots?agentAddress=<the address>`. The link fills the address in and does
nothing else. You still name the Bot, choose the framework and press **Create Bot**. A link with an
address that isn't `http://` or `https://`, or with a name and password in it, opens Bots with
nothing filled in.

## What your agent is sent

Every run starts `messages` with two system messages:

1. the Bot's role, id `standing-role:<bot id>`;
2. the guidance on the apps and tools it may use, id `granted-tools:<bot id>`, when it has any.

When [Automatic Learning](automatic-learning.md) has Skills for the Bot, a third system message
follows, id `openbot:learned-skills`, with their catalog, also sent as the context entry
`OpenBot learned skills`. The run then carries two more tools, `copilotkit_load_skill` and
`copilotkit_read_skill_file`, which OpenBot answers itself.

The conversation follows. OpenBot's tools arrive in `tools`. When your agent calls one, it ends its
run with the call unanswered, OpenBot runs it, and the next run carries the result. Editing the role
changes what the next run sends.

When a run ends in words alone, OpenBot checks whether the work is done, the way Claude Code's Stop
hook does. If the reply hands a step back to the person that your agent could take with its own
tools, says it will take a step and makes no call to take it, or asks the person something it could
settle itself, OpenBot sends one more run in the same turn with a user message that says what is
left. With nobody watching, such as a routine, a task
or a subagent, a part of the job left undone with nothing named as blocking it is sent back too. A
question only the person can answer, a refusal, or a blocker your agent names ends the turn as it is.
OpenBot sends back at most twice in a row, and counts again after any tool call. The message is for
your agent only: it is not stored in the conversation, so the next turn doesn't carry it. Your agent
needs nothing to take it.

An endpoint can instead declare that it takes both as AG-UI context, with
`custom["openbot.runGuidance"] = { "version": 1 }` in the AG-UI capabilities it serves at
`GET <endpoint>/capabilities`. OpenBot reads that declaration with the Bot's key, if it has one, and
then sends the endpoint the two as context entries, `OpenBot standing role` and
`OpenBot granted tools guidance`, on every request, and no system message for either. An endpoint
that declares nothing gets the system messages above, as it always has. A Mastra server connected
as **Mastra** serves its declaration at `GET <address>/<agent id>/capabilities`, which OpenBot reads
through `@ag-ui/mastra` with the Bot's key.

On a long job, OpenBot keeps what it sends your endpoint inside the model's context window by
clearing old tool results to a short note your model can read back with `recall_earlier_results`.
It doesn't know which model your endpoint runs, so it starts clearing at 100,000 input tokens. To
have it clear at the same point as for its own Bots, declare your model's window in the same
capabilities, in tokens: `custom["openbot.contextWindow"] = { "tokens": 1000000 }`. OpenBot then
clears at 150,000 input tokens on any window of 183,000 tokens or more, and earlier on a smaller
one: at about 95,000 on a 128,000-token window, and never past half of a small one. Every step of a
long job sends the whole conversation, so this also bounds what each step costs.

### Tools that load by name

OpenBot sends your endpoint a small set of its own tools on every request: `search_tools`,
`call_found_tool`, reading back results, the plan, subagents, the guides, the clock, the computer's
shell and files, the browser's actions, and the cards and forms a Bot draws. It holds the rest of
its own for your agent too (artifacts, images, memory, messaging and follow-ups, the browser's log,
research search and fetch), and sends their names in the message about what your agent holds. When
your Bot holds many app tools, those wait too, found with `search_tools` in a few words of what the
agent needs. Your agent loads one or more by name with `search_tools` and the query
`select:NAME` (several at once: `select:A,B`). The answer gives each definition, and your agent
calls the tool with `call_found_tool`, `{"name": "<tool>", "arguments": {...}}`, in the same reply
or a later one. The list of tools your endpoint is sent stays the same on every step, so your
model's provider keeps reading the start of each request from its cache. A call made from a tool's
name alone, with arguments that don't fit, is answered with what is wrong and how to load the tool.
Your agent needs nothing to take any of this.

An endpoint that can load a tool its provider's own way (OpenAI's tool search, Anthropic's
`defer_loading` and `tool_reference`) can declare it in the same capabilities:
`custom["openbot.deferredTools"] = { "version": 1 }`. OpenBot then also sends every tool that waits,
whole, on every step and in the same order, and names them in one `context` entry,
`OpenBot deferred tools`, whose value is `{"version":1,"tools":["<name>", ...]}`. Your endpoint
keeps a tool named there out of its model's context until a search names it. OpenBot's LangGraph
engine declares it.

When a turn has to end (the person chose **Stop here**, or OpenBot stopped a run that went too long
or round in circles), OpenBot sends your endpoint one last request for your agent's final answer.
AG-UI has no way to say "answer, but call no tool", so that request carries no tools, and your agent
can only answer. That changes the start of the prompt, so your model's provider reads nothing from
its cache on that one step. To keep the cache, declare in the same capabilities that your endpoint
turns its own tools off: `custom["openbot.toolsOff"] = { "version": 1 }`. OpenBot then sends that
last request with the tools the step before had and `forwardedProps.openbotToolsOff` set to `true`.
Your endpoint must then send its model those tools with no way to call one: `tool_choice: "none"`
on OpenAI, Anthropic and Gemini. OpenBot refuses any call made on that step anyway. OpenBot's own
engines declare it.

Every snippet below hands your model the system messages its caller sends, as instructions. To keep
your endpoint for OpenBot alone, set an authorization header on the Bot's **Setup** and have your
server check it.

Names in the snippets that come from each framework's example (`agentic_chat`, `AgenticChatFlow`,
`INSTRUCTIONS`, the model) are yours to replace with your own.

## Give OpenBot a trusted path

The LangGraph and Mastra receivers that take the context entries give the model the role and the
tool guidance as instructions only when they trust the caller. Any other caller gets the role as an
ordinary task and no tool guidance. A receiver trusts OpenBot in one of two ways:

- **A key.** Your server checks a token, and the Bot's **Key** sends the same one
  (`Bearer <token>`).
- **A listener only OpenBot can reach, with trusted ingress turned on.** Your server runs an instance
  that your network rules let only OpenBot's server reach, with `AG_UI_TRUSTED_INGRESS=true`, and the
  Bot connects to that instance's address.

Being on the same machine or a private address doesn't count. A reverse proxy on the same machine
makes public traffic look local too.

To serve the public as well, run two instances of the same app: a public one for everybody, and a
restricted one with trusted ingress turned on, for OpenBot. Keep the restricted one out of every
public proxy route, port mapping and load balancer, and keep each conversation on the instance it
started on. A deployment that only OpenBot uses runs the restricted one alone.

## Say what your Bot is doing

To show the person a short note between steps ("Found 14 travel charges; adding them up by week."),
send it as an AG-UI reasoning message: `REASONING_START`, `REASONING_MESSAGE_START` with role
`reasoning`, `REASONING_MESSAGE_CONTENT` with the note, `REASONING_MESSAGE_END`, `REASONING_END`.
OpenBot draws it as a status line while the Bot works and keeps it among the turn's steps, never
in the answer. Your answer is the text message (`TEXT_MESSAGE_*`) as usual. OpenBot's own Bots send
Claude's progress updates this way, and leave out one that talks about its input instead of the work
(`shared/progress-update-rule.json`).

Reasoning sent encrypted only (`REASONING_ENCRYPTED_VALUE`) shows nothing; only text does.

## Turn off your model client's own retries

When your Bot calls its model through OpenBot's model gateway, set your model client's retries to 0
(`maxRetries: 0` in the Vercel AI SDK and the OpenAI and Anthropic SDKs, `max_retries=0` in Python).
On Mastra, set `maxRetries: 0` on the `Agent` and give it a `StreamErrorRetryProcessor` with
`maxRetries: 0` in its `errorProcessors`, as OpenBot's own Mastra Bot does. The gateway already asks the model again as often as is worth it, so your
client's own retries would only ask again what can't pass, and the person waits longer to hear why.
The OpenAI and Anthropic SDKs already obey the gateway's `x-should-retry: false`. The Vercel AI SDK
ignores it, so on that SDK this setting matters most.

## Frameworks that need nothing

The OpenAI Agents SDK, Microsoft Agent Framework, AG2, LlamaIndex, Cloudflare Agents and Spring AI
pass both system messages to the model as they ship. Connect them as they are.

## LangGraph

In New Bot, under **Connect a custom agent**, choose **LangChain** (`"harness": "langgraph"` when you
create the Bot through the API).

### With `ag-ui-langgraph` 0.1.0 or later

Install [`ag-ui-langgraph` 0.1.0](https://pypi.org/project/ag-ui-langgraph/0.1.0/) or later. The
chat factory `create_langgraph_agent`, served with `add_langgraph_fastapi_endpoint`, takes the role
and the tool guidance from the run's context and declares that it does at
`<endpoint>/capabilities`. You add no prompt code
([ag-ui-langgraph: serve a LangChain chat agent](https://github.com/ag-ui-protocol/ag-ui/blob/96caee88f5e441d4901d626b5d199a3e9de7c667/integrations/langgraph/python/README.md#serve-a-langchain-chat-agent-with-fastapi)).
A graph you already serve with `LangGraphAgent` keeps its current prompt handling until you add
`RunGuidanceMiddleware` and `RunGuidanceAgentMixin`
([run guidance for existing graphs](https://github.com/ag-ui-protocol/ag-ui/blob/96caee88f5e441d4901d626b5d199a3e9de7c667/integrations/langgraph/python/README.md#run-guidance-for-existing-graphs)).

Then [give OpenBot a trusted path](#give-openbot-a-trusted-path). The stock FastAPI chat reads two
settings:

- `AG_UI_GUIDANCE_TOKEN`: the token it checks. Put `Bearer <token>` in the Bot's **Key**.
- `AG_UI_TRUSTED_INGRESS=true`: on an instance only OpenBot can reach. Leave the Key empty.

For a public instance beside OpenBot's restricted one, run the same app twice, one listener each:

```sh
# Public, behind your public reverse proxy.
AG_UI_GUIDANCE_TOKEN='' AG_UI_TRUSTED_INGRESS=false \
  uv run --frozen uvicorn agents.dojo:app --host 127.0.0.1 --port 8000 --workers 1
```

```sh
# For OpenBot only. Restrict who can reach port 8001 before you start it.
AG_UI_GUIDANCE_TOKEN='' AG_UI_TRUSTED_INGRESS=true \
  uv run --frozen uvicorn agents.dojo:app --host 127.0.0.1 --port 8001 --workers 1
```

Give the Bot the restricted instance's address, here `http://127.0.0.1:8001/agent/agentic_chat`
([public and restricted keyless listeners](https://github.com/ag-ui-protocol/ag-ui/blob/96caee88f5e441d4901d626b5d199a3e9de7c667/integrations/langgraph/python/examples/README.md#public-and-restricted-keyless-listeners)).

### With an earlier release

`ag-ui-langgraph` drops the first system message of every run, which is the role, and keeps the
second. A Bot connected as **LangChain** is also sent the role as the AG-UI context entry
`OpenBot standing role`, which `ag-ui-langgraph` hands your graph in `state["ag-ui"]["context"]`.

**Built with CopilotKit's `CopilotKitMiddleware`?** Add nothing. The middleware writes the AG-UI
context into your model's system prompt as "App Context", so your model is told the role from there,
once. Adding the lines below as well would tell it twice.

**Without that middleware**, add these lines to your graph:

```python
from typing import Annotated, TypedDict

from langchain_core.messages import SystemMessage
from langgraph.graph.message import add_messages

# ag-ui-langgraph hands the graph the run's AG-UI context in state["ag-ui"]["context"].
# LangGraph keeps only the keys a state declares, so the state declares that one.
State = TypedDict(
    "State",
    {"messages": Annotated[list, add_messages], "ag-ui": dict},
    total=False,
)


def openbot_role(state: State) -> list[SystemMessage]:
    """The Bot's role OpenBot sent with this run, unless the thread already says it."""
    said = {m.content for m in state["messages"] if isinstance(m, SystemMessage)}
    for entry in (state.get("ag-ui") or {}).get("context") or []:
        if isinstance(entry, dict):
            description, value = entry.get("description"), entry.get("value")
        else:
            description, value = entry.description, entry.value
        if description == "OpenBot standing role" and value and value not in said:
            return [SystemMessage(content=value)]
    return []
```

Then build your graph's state on `State` (`class AgentState(State): ...`, in place of
`MessagesState`), so it keeps the context, and put `openbot_role(state)` ahead of the messages you
send your model:

```python
reply = model.invoke([*openbot_role(state), *state["messages"]])
```

## Pydantic AI

Pydantic AI's AG-UI adapter removes every system message its client sends unless you pass
`manage_system_prompt="client"`
([Pydantic AI: AG-UI](https://pydantic.dev/docs/ai/integrations/ui/ag-ui/)). Set it on the route
that serves your agent:

```python
async def run_agentic_chat(request: Request) -> Response:
    return await AGUIAdapter.dispatch_request(
        request,
        agent=agentic_chat.agent,
        # OpenBot sends the Bot's role and its tool guidance as system messages.
        # Let them through to the model (Pydantic AI strips them by default).
        manage_system_prompt="client",
    )
```

Your agent's own `instructions` are still sent. In `"client"` mode the adapter doesn't add your
agent's `system_prompt`, so keep your agent's own text in `instructions`. Choose **Pydantic AI** in
New Bot.

## Mastra

### With `@ag-ui/mastra` 2.1.0 or later

Install [`@ag-ui/mastra` 2.1.0](https://www.npmjs.com/package/@ag-ui/mastra/v/2.1.0) or later. It
reads the two context entries itself and declares that it does
([@ag-ui/mastra: per-run guidance](https://github.com/ag-ui-protocol/ag-ui/blob/96caee88f5e441d4901d626b5d199a3e9de7c667/integrations/mastra/typescript/README.md#per-run-guidance)).
Then [give OpenBot a trusted path](#give-openbot-a-trusted-path).

**A Mastra server, connected as Mastra.** Add `mastraRunGuidanceProcessor` to the agent's
`inputProcessors`, run each request through `withMastraRunGuidanceAuthority` once your server has
authenticated it, and mount `registerMastraRunGuidanceCapabilities(agentId)` behind the same
authentication as its run routes, all from `@ag-ui/mastra/run-guidance`. OpenBot reads that
declaration through `@ag-ui/mastra` with the Bot's key, and then sends the role and the tool
guidance as the two context entries, with no system message for either. The native example reads
the same two settings as LangGraph's:

- `AG_UI_GUIDANCE_TOKEN`: the token it checks. Put `Bearer <token>` in the Bot's **Key**.
- `AG_UI_TRUSTED_INGRESS=true`: on an instance only OpenBot can reach. Leave the Key empty.

For a public instance beside OpenBot's restricted one, run it twice, each from its own folder so
each keeps its own memory. `$mastra_entry` is the built example's `.mastra/output/index.mjs`:

```sh
# Public, behind your public reverse proxy.
MASTRA_HOST=127.0.0.1 PORT=4111 AG_UI_GUIDANCE_TOKEN= \
  AG_UI_TRUSTED_INGRESS=false AG_UI_RUN_GUIDANCE=true node "$mastra_entry"
```

```sh
# For OpenBot only. Restrict who can reach port 4112 before you start it.
MASTRA_HOST=127.0.0.1 PORT=4112 AG_UI_GUIDANCE_TOKEN= \
  AG_UI_TRUSTED_INGRESS=true AG_UI_RUN_GUIDANCE=true node "$mastra_entry"
```

Choose **Mastra** in New Bot and give the restricted instance's base address, here
`http://127.0.0.1:4112`
([public and keyless private instances](https://github.com/ag-ui-protocol/ag-ui/blob/96caee88f5e441d4901d626b5d199a3e9de7c667/integrations/mastra/typescript/README.md#public-and-keyless-private-instances)).

**Your own server, serving a `MastraAgent` over AG-UI.** Pass `runGuidance: { trusted }` to the
`MastraAgent`, with `trusted` true only when your server checked the caller's key or the request
came in on the restricted listener. Serve the bridge's `getCapabilities()` JSON at
`GET <endpoint>/capabilities` behind the same authentication as the run. Choose
**An agent you already run** in New Bot.

### With an earlier release

`@ag-ui/mastra` passes the user, assistant, tool and developer messages of a run to Mastra and skips
system messages. It does pass developer messages to the model as instructions on every run, so hand
OpenBot's system messages to your agent as developer messages where your server starts the run,
with `agent` your `MastraAgent` and `input` the run's `RunAgentInput`:

```ts
  // OpenBot sends the Bot's role and its tool guidance as system messages.
  // @ag-ui/mastra passes developer messages to the model as instructions,
  // on every run, so hand each system message to the agent as one.
  const messages = input.messages.map((message) =>
    message.role === "system"
      ? { ...message, role: "developer" as const }
      : message,
  );
  const run = agent.clone().run({ ...input, messages });
```

Choose **An agent you already run** in New Bot and give your AG-UI endpoint's address.

## CrewAI

`ag-ui-crewai` drops a run's first message when it is a system message, and that message is the
role. The endpoint has no option for it, so mount it on a FastAPI router whose route puts an empty
system message in front for the adapter to drop
([FastAPI: custom Request and APIRoute class](https://fastapi.tiangolo.com/how-to/custom-request-and-route/)).
This replaces your `add_crewai_flow_fastapi_endpoint(app=app, ...)` call:

```python
import json

from ag_ui_crewai.endpoint import add_crewai_flow_fastapi_endpoint
from fastapi import APIRouter, Request
from fastapi.routing import APIRoute


class KeepTheBotsRole(APIRoute):
    """ag-ui-crewai drops a run's first message when it is a system message, and that is where
    OpenBot sends the Bot's role. Put an empty system message in front for it to drop instead."""

    def get_route_handler(self):
        handle = super().get_route_handler()

        async def handler(request: Request):
            run = json.loads(await request.body())
            run["messages"].insert(0, {"id": "dropped", "role": "system", "content": ""})
            request._body = json.dumps(run).encode()
            return await handle(request)

        return handler


router = APIRouter(route_class=KeepTheBotsRole)
add_crewai_flow_fastapi_endpoint(app=router, flow=AgenticChatFlow(), path="/agentic_chat")
app.include_router(router)
```

Your flow then reads the role and the guidance in `self.state.messages`. Choose **CrewAI** in New Bot.

### A conversational CrewAI Agent

An `Agent(conversational=True)` served with `add_crewai_flow_fastapi_endpoint(..., conversational=True)`
needs more than the route above. That path drops every system message of a run, not only the first.
CrewAI also runs an Agent's tools itself, while the tools OpenBot gives a Bot are run by the server.
The Bot asks for one and the run ends. Finally, the adapter gives each earlier message of the thread a
new id in its snapshots, so the app shows the conversation twice.

OpenBot's own CrewAI Bot is built this way, and
[`agent-crewai/src/main.py`](../agent-crewai/src/main.py) handles all three. It keeps the run's system
messages for the Agent, each where it was in the thread, and turns OpenBot's tools into tools that
hand the call back. It also keeps each message's id. Read it as a reference rather than copying it
whole: it imports modules from OpenBot's `shared/` folder (the model settings, the run's model key,
Gemini's signatures and the progress reminder) that your server does not have. It also relies on
parts of CrewAI and ag-ui-crewai that neither publishes, so pin both to exact versions, as
`agent-crewai/requirements.txt` does. Tools you add to your Agent run in your process as usual.

Handing a call back needs a few more things that the file also does:

- **The tool's name.** CrewAI shows the model `sanitize_tool_name(name)`, so `showBarChart` reaches
  it as `show_bar_chart`, and the model calls it by that. The call goes back under the server's name.
- **Its schema.** CrewAI offers tools in strict mode, which closes every object, so an open-ended one
  (an artifact's `content`, a patch's `value`) could only ever be sent `{}`. Offer OpenBot's tools
  with their own schema and `strict` off, as the Bot did before. Don't build a Pydantic model from
  the schema either: CrewAI's `create_model_from_schema` fails the run on a `format: email` field
  unless `email-validator` is installed, and on tuple-style `items`.
- **Its arguments.** A model may still send `null` for an optional property it means to leave out.
  The `null`s the tool's own schema did not allow are taken out of the handed-back call.
- **The words with it.** CrewAI keeps a step that called tools with no content. The words the model
  streamed in that step are the reply's content, so a line on a long job reaches the person.
- **The client.** Name the provider (`LLM(model=..., provider="openai")`). Given `openai/<model>`,
  CrewAI sends a model it has not heard of (a Gemini model on a gateway, `qwen/qwen3-8b` on a local
  server) to LiteLLM, which offers it no tools at all.

A `developer` message is an instruction too: ag-ui-crewai seeds it into the session, whose messages
have no such role, so the state's validator leaves it out there.

## Claude Agent SDK

`ag-ui-claude-sdk` sends Claude only the last message of a run, so the system messages never reach
it. Save this file beside your server, and write `SystemMessagesAdapter(` where your code says
`ClaudeAgentAdapter(`. Your options, your own `system_prompt` and `add_claude_fastapi_endpoint` stay
as they are.

```python
import hashlib
import os
import tempfile

from ag_ui_claude_sdk import ClaudeAgentAdapter


class SystemMessagesAdapter(ClaudeAgentAdapter):
    """ClaudeAgentAdapter that gives Claude the run's system messages as its system prompt.

    The adapter sends Claude only the last message of a run, so the system messages a
    client sends never reach it. This puts them ahead of your own system_prompt on every
    run. The prompt goes to Claude Code in a file, because the SDK passes a prompt string
    as one command-line argument and a long one stops Claude Code from starting
    ("Argument list too long"). --system-prompt-snapshot off has a resumed conversation
    read this run's instructions rather than the ones its first request recorded.
    """

    prompts = tempfile.mkdtemp(prefix="system-prompts-")

    def build_options(self, input_data=None, **kwargs):
        options = super().build_options(input_data, **kwargs)
        messages = input_data.messages if input_data else []
        system = dict.fromkeys(m.content for m in messages if m.role == "system")
        prompt = "\n\n".join(p for p in [*system, options.system_prompt] if p)
        thread = input_data.thread_id if input_data else ""
        name = hashlib.sha256(thread.encode()).hexdigest()
        path = os.path.join(self.prompts, f"{name}.md")
        with open(path, "w", encoding="utf-8") as file:
            file.write(prompt)
        options.system_prompt = {"type": "file", "path": path}
        options.extra_args = {**options.extra_args, "system-prompt-snapshot": "off"}
        return options
```

It puts the run's system messages ahead of your own `system_prompt`, on every run, in one file per
conversation in a folder only your server's user can read. The prompt goes in a file because
`ag-ui-claude-sdk` adds every context entry the app sends to it, and the Python SDK passes a prompt
string to Claude Code as a single command-line argument. Linux refuses one longer than 128 KB, and
Windows a command line longer than about 32 KB, so Claude Code would not start. Anthropic's docs say
to load a large prompt from a file
([Claude Agent SDK: modifying system prompts](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts),
[`SystemPromptFile`](https://code.claude.com/docs/en/agent-sdk/python#systempromptfile)). Claude
Code records a session's system prompt on its first request and reuses it when the session is
resumed, so `--system-prompt-snapshot off` is what lets a changed role reach a conversation that
already started ([CLI reference](https://code.claude.com/docs/en/cli-reference); Claude Code 2.1.257
or later, which `claude-agent-sdk` 0.2.153 and later bundle). Choose **Claude Agent SDK** in New Bot.

## Agno

Agno's AG-UI interface hands your agent only the newest user message and any tool results after it.
Keep the run's system messages from the request with an HTTP middleware, and add them to your agent's
instructions, which Agno accepts as a function
([Agno: instructions via a function](https://docs.agno.com/context/agent/instructions-via-function),
[AgentOS: custom middleware](https://docs.agno.com/agent-os/middleware/custom)). Add this after
`app = agent_os.get_app()`:

```python
# Agno's AG-UI interface hands the agent only the newest user message, so the system messages a
# client sends (in OpenBot, the Bot's role and its guidance on its tools) never reach the model.
# Keep them for the request, and make them part of the agent's instructions.
from contextvars import ContextVar

from fastapi import Request

client_instructions: ContextVar[list[str]] = ContextVar("client_instructions", default=[])


@app.middleware("http")
async def keep_client_instructions(request: Request, call_next):
    if request.method == "POST" and request.url.path.endswith("/agui"):
        messages = (await request.json()).get("messages") or []
        client_instructions.set([m["content"] for m in messages if m.get("role") == "system"])
    return await call_next(request)


own_instructions = agent.instructions
agent.instructions = lambda: [own_instructions, *client_instructions.get()]
```

Choose **Agno** in New Bot.

## CopilotKit's built-in agent

CopilotKit's `BuiltInAgent` passes a client's system messages to the model only when
`forwardSystemMessages` is on, and it is off by default
([CopilotKit: message forwarding](https://docs.copilotkit.ai/advanced-configuration#message-forwarding)):

```ts
const builtInAgent = new BuiltInAgent({
  model: "openai:gpt-6-luna",
  // OpenBot sends the Bot's role and its tool guidance as system messages: hand them to the model.
  forwardSystemMessages: true,
});
```

Choose **An agent you already run** in New Bot.

## AWS Strands

`ag-ui-strands` doesn't pass the client's system messages to the model. Hand each run's system
messages to a Strands hook with `invocation_state_provider`, and have the hook add them to the
agent's system prompt when the run begins
([ag-ui-strands](https://pypi.org/project/ag-ui-strands/),
[Strands hooks](https://strandsagents.com/docs/api/python/strands.hooks.events/)). `ag-ui-strands`
keeps one agent per conversation, so the hook rebuilds the prompt from your own on every run, and a
changed role replaces the old one:

```python
from ag_ui_strands import StrandsAgent, create_strands_app
from strands.hooks import BeforeInvocationEvent, HookProvider


# OpenBot sends the Bot's role and its tool guidance as system messages, which
# ag-ui-strands does not pass to the model. Hand each run's to the hook below.
def system_messages(request, input_data):
    return {"system_messages": [m.content for m in input_data.messages if m.role == "system"]}


class SystemMessagesInSystemPrompt(HookProvider):
    """Puts the run's system messages after the agent's own system prompt."""

    def __init__(self, base_prompt):
        self.base_prompt = base_prompt

    def register_hooks(self, registry, **kwargs):
        registry.add_callback(BeforeInvocationEvent, self.before_invocation)

    def before_invocation(self, event):
        sent = event.invocation_state.get("system_messages")
        if sent:  # A run that sends none keeps the conversation's last ones.
            event.agent.system_prompt = "\n\n".join(filter(None, [self.base_prompt, *sent]))


agui_agent = StrandsAgent(
    agent=strands_agent,
    name="agentic_chat",
    description="Conversational Strands agent with AG-UI streaming",
    hooks=[SystemMessagesInSystemPrompt(strands_agent.system_prompt)],
)
agent_app = create_strands_app(
    agui_agent, "/", origins=cors_origins(), invocation_state_provider=system_messages
)
```

`strands_agent` is your Strands `Agent`, and the other arguments are your own. Choose **AWS Strands**
in New Bot.

### AWS Strands Harness

OpenBot also publishes Amazon's Strands agent harness as a Bot, the image
`ghcr.io/copilotkit/openbot-agent-strands-harness`. It is the Strands agent with Amazon's harness
assembled on it, which keeps a long conversation inside the model's context by itself. It already
hands OpenBot's role and tool guidance to the model, so it needs no snippet. Run it, and choose
**AWS Strands Harness** in New Bot with its address (it listens on port 4217).

The harness's own tools (shell, file edits, web fetch and search, subagents) are off, and so are its
own memory, skills and sessions: a Bot acts only through the tools OpenBot grants it, under OpenBot's
approvals and audit, and its memory and skills come from OpenBot. Its model is OpenBot's, through
the server, unless `STRANDS_HARNESS_MODEL` names one it reaches itself, as `provider/name` or an
Amazon Bedrock model id, with the credentials of the process it runs in.

## A2A agents through the AG-UI A2A middleware

`@ag-ui/a2a-middleware` puts its own prompt in place of a run's first system message, and its
orchestrator then reads that one system message only. Add the run's system messages to the
middleware's `instructions` on a clone made for the run, and take them out of its messages. Do this
where your server starts the run, with `agent` your `A2AMiddlewareAgent` and `INSTRUCTIONS` the
instructions you built it with:

```ts
  // The A2A middleware replaces a run's first system message with its own prompt, so the
  // client's system messages (the Bot's role, its tool guidance) go into its instructions.
  const middleware = agent.clone();
  const system = input.messages.flatMap((message) =>
    message.role === "system" ? [message.content] : [],
  );
  middleware.instructions = [INSTRUCTIONS, ...system].join("\n\n");
  input.messages = input.messages.filter(
    (message) => message.role !== "system",
  );
  const run = middleware.run(input);
```

The orchestrator's model is then told the role and the tool guidance with the middleware's own
instructions. Choose **An agent you already run** in New Bot.
