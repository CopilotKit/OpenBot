"""Each run answers from the thread the server sent, and from nothing this process remembers.

The server restores the whole thread from Intelligence and sends it on every run, behind the Bot's
standing role and its granted-tools summary as system messages (`runWith` in
the server). `ag-ui-langgraph` 0.0.45 is built for the opposite arrangement, where the
checkpoint is the conversation and a request only adds to it, and two of its choices broke that:

- `langgraph_default_merge_state` drops `messages[0]` when it is a system message. That is always
  the standing role, so the model never saw it, cold or warm; for a remote Bot it is the only way
  the role arrives.
- The merge keeps the checkpoint and adds only incoming messages whose ids it has not stored. A
  message the server changed under the same id, such as `granted-tools:<bot>` after a grant
  changed, kept its old content for as long as the process lived, and an answer the server stored
  under its own id was in the context twice. After a restart the same thread read differently.

THE FIX IS A CHECKPOINTER PER RUN, not a different merge. The integration reads the checkpoint
for more than messages (regenerate and edit detection, interrupts, `tools` and `ag-ui` state), and
every one of those comparisons is between the request and what an earlier run left; starting each
run from an empty checkpoint makes all of them agree with the request at once, and the merge then
takes the whole request in order. A fresh `MemorySaver` per run also means nothing grows per
thread: the one `main.py` compiled with was never evicted.

The checkpointer is still needed inside a run: the integration reads the final state from it, and
a tool turn loops `answer` -> `tools` -> `answer` through it. Nothing in this graph calls
`interrupt()`, so no run is ever resumed from a later request; a surface tool ends the run, and the
next request brings the call and its result back in `messages` like the rest of the thread.

THAT INCLUDES A RUN THAT CARRIES `resume`. OpenBot sends one when a person approves a call the Bot
stopped on (`turnInput` in the server), with the approved result in `messages` as
well. The interrupt it answers was OpenBot's, never this graph's, but the integration hands any
`resume` to LangGraph as `Command(resume=...)` and never reads the request's messages. A warm process
finished without asking the model, and a fresh one, which every run now is, asked it with no
conversation at all. So `resume` is dropped and the run starts from the thread, like any other.

REASONING ROWS ARE THE SURFACE'S, NOT THE MODEL'S, as in agent-langgraph-ts (`history.ts`). A
`reasoning` row carries the sealed reasoning of whichever provider answered that turn
(`encryptedValue`: OpenAI's encrypted reasoning, Anthropic's thinking signature), and nothing in
AG-UI says which provider that was. ag-ui-langgraph folds each one back onto the next assistant
message as an OpenAI reasoning item, so after the person switched from Claude to an OpenAI model
the next run sent Anthropic's signature to OpenAI, which refused the whole request
(`invalid_encrypted_content`). The rows are left out of what the model is sent; the turns, the
calls and their results stay, in the new provider's own shape. The step's reasoning goes back
another way, on the step's own message in a value that names its provider and model, and only to
that provider (reasoning.py).
"""

from contextlib import aclosing

from langchain_core.messages import SystemMessage
from langgraph.checkpoint.memory import MemorySaver

from .parallel_tools import ParallelToolAgent

# The ids of the system messages the server writes for a remote Bot: the constant opener every run
# starts with (`openerMessage`), `standingRoleMessage` and `holdingsMessageFor` in
# the server. The server drops every incoming message whose id starts with one of these
# before it adds its own, so in a run only its own carry one.
SERVER_INSTRUCTION_ID_PREFIXES = ("openbot-opener:", "standing-role:", "granted-tools:")
# And the Bot's learned Skills catalog (`RemoteLearnedSkillsMiddleware` in
# the server), which the server also drops from a request and writes itself.
SERVER_INSTRUCTION_IDS = frozenset({"openbot:learned-skills"})


def is_server_instruction(message):
    return (
        isinstance(message, SystemMessage)
        and isinstance(message.id, str)
        and (
            message.id.startswith(SERVER_INSTRUCTION_ID_PREFIXES)
            or message.id in SERVER_INSTRUCTION_IDS
        )
    )


class WholeThreadAgent(ParallelToolAgent):
    async def run(self, input):
        # The endpoint clones the agent per request, so this swaps the clone's graph; the restore
        # keeps an agent that is run directly from carrying one run's checkpoint into the next.
        shared = self.graph
        self.graph = shared.copy(update={"checkpointer": MemorySaver()})
        try:
            thread = [message for message in input.messages if message.role != "reasoning"]
            async with aclosing(
                super().run(input.model_copy(update={"resume": None, "messages": thread}))
            ) as stream:
                async for event in stream:
                    yield event
        finally:
            self.graph = shared

    def langgraph_default_merge_state(self, state, messages, input):
        merged = super().langgraph_default_merge_state(state, messages, input)
        if messages and isinstance(messages[0], SystemMessage):
            # Upstream drops it unconditionally. With an empty checkpoint nothing else can have
            # put it there, so it goes back at the front, where the server placed it. It is the
            # server's opener, the standing role, or quoted personal memory ahead of them; it is
            # never dropped, and only the server's own instructions keep their system role at the
            # model (`model_messages` in tool_runtime.py).
            merged["messages"] = [messages[0], *merged["messages"]]
        return merged
