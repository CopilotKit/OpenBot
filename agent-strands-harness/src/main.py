"""The AWS Strands harness as a Bot, through `ag_ui_strands`, which AG-UI maintains.

`agent-strands` is a bare `strands.Agent`: a model and whatever OpenBot grants it. The harness is
the same class with Amazon's agent assembled on it (context management, its own tools, delegation
to subagents, approvals), built by `strands_harness.create_harness`. Everything a Bot on Strands
shares is in `shared/strands_bot.py`; what is here is only what makes this one the harness.

ONE HARNESS PER CONVERSATION. `StrandsHarnessAgent` calls `create_harness` for each thread, where
`StrandsAgent` would copy one agent. A harness does not survive being copied: its context manager
and background tasks stay with the agent they were built on.

WHAT IS OPENBOT'S STAYS OPENBOT'S. The harness would keep memory, skills and sessions of its own,
in files beside it. A Bot's memory and skills arrive with every run and its conversations are
stored by Intelligence, so those three are off. So is the harness's note about the machine it runs
on, which would describe this container, not the Bot's computer.

ITS OWN TOOLS ARE OFF. The harness can run commands, edit files and reach the web where it runs.
Here that is this container, past the server's gateway: no grant, no policy and no audit row. A
Bot's computer is the one OpenBot gives it, through tools the server checks. There is no switch
for them: letting a Bot act outside the gateway is a boundary for OpenBot to decide, not a
deployment's environment. With none of them on there is nothing for the harness's own approval
gate to ask about, so that is off as well.
"""

import os
import sys
from pathlib import Path

# The files every language in the box reads, and what this Bot shares with the Strands Bot: one
# level above this Bot in the repository, and one level above /app/src in the image the Dockerfile
# builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from strands_bot import WithoutForwardedProps, WordsAsSaid, create_app, model_id, serve
from strands_system_prompt import RunSystemPrompt

from ag_ui_strands import StrandsAgentConfig, StrandsHarnessAgent
from strands_harness import HARNESS_CONTRACT

# The model row this Bot runs on is the Strands Bot's: the same framework, the same clients, the
# same models verified against them.
BOT = "agent-strands"


def _model_id() -> str:
    return model_id(BOT)


def harness_options() -> dict:
    """What `create_harness` is given for every conversation.

    `STRANDS_HARNESS_MODEL` names a model the harness reaches itself, as `provider/name` or a bare
    Amazon Bedrock model id, with the credentials of this process. That is the AWS route: Claude
    on Bedrock under the task's own role. Without it the model is OpenBot's, through the server's
    gateway on each run's own key, exactly as the Strands Bot's is.

    None of the harness's own tools (`shell`, `read`, `write`, `edit`, `web_fetch`, `web_search`,
    `programmatic_tool_caller`, `subagent`): see the module. What OpenBot grants reaches the agent
    as tools the client runs, which are the server's to check, with its own rules, card and audit
    row.
    """
    return {
        "model": (os.environ.get("STRANDS_HARNESS_MODEL") or "").strip()
        or WordsAsSaid(model_id=_model_id()),
        "builtin_tools": [],
        "builtin_plugins": [],
        "memory": False,
        "skills": False,
    }


# How long a conversation's harness is kept with nobody talking in it. A harness is a whole agent
# per conversation, and the integration keeps each until told otherwise, so without this the
# process holds every conversation it has ever had. One let go is built again from the messages
# OpenBot sends with the next run. One still waiting on an approval is kept until it is answered.
IDLE_SECONDS = 30 * 60


class Bot(WithoutForwardedProps, StrandsHarnessAgent):
    """The integration's harness agent, minus a run's forwarded props."""


app = create_app("strands-harness")
serve(
    app,
    Bot(
        name="openbot",
        harness=harness_options(),
        config=StrandsAgentConfig(thread_idle_timeout=IDLE_SECONDS),
        # The harness's own contract first, then the role OpenBot sends with each run.
        hooks=[RunSystemPrompt(HARNESS_CONTRACT)],
    ),
)
