/**
 * `manage_agents`'s calls that settings-tool-cards-agents.test.tsx draws in a conversation, with what
 * the server answers for each: a call waiting on the person (an approval request whose target carries
 * the tool's preview), a call that ran (the tool's structured output, as the server writes it for the
 * model), and a call that was refused (the refusal marker and its sentence). The shapes are the
 * server's (plugins/builtin-settings/tools/agents.ts), word for word.
 *
 * Shared by the component test and the browser layout test that serves its approvals, so they say
 * the same thing.
 */

import { ranResult } from "./settings-tool-cards-bots.calls";

export type Change = {
  before: unknown;
  after: unknown;
  summary: string;
  changes: { label: string; before: string | null; after: string | null }[];
  affected?: string;
  bot?: { id: string; name: string };
};

export type Scene = "delegation" | "default" | "change" | "delete" | "reads";

export type Call = {
  id: string;
  scene: Scene;
  ask: string;
  args: Record<string, unknown>;
  change?: Change;
  state: "waiting" | "done" | "refused";
  asks?: string;
  result?: string;
};

const SCOUT = { id: "bot_scout", name: "Scout", avatarSeed: "scout-7" };

const RESEARCHER = {
  id: "agent_research",
  name: "Research desk",
  description: "Deep research with sources, for questions that need reading.",
  kind: "openbot",
  visibility: "private",
  endpoint: null,
  model: null,
  hasKey: false,
  builtIn: false,
  canManage: true,
  mine: true,
  botCount: 1,
};
const OPENBOT = {
  id: "agent_openbot",
  name: "OpenBot",
  description: "OpenBot's own agent: your Bot's model, apps and skills.",
  kind: "openbot",
  visibility: "public",
  endpoint: null,
  model: null,
  hasKey: false,
  builtIn: true,
  canManage: false,
  mine: false,
  botCount: 4,
};
const PIPELINE = {
  id: "agent_pipeline",
  name: "Pipeline analyst",
  description: "Reads the sales pipeline and forecasts the quarter.",
  kind: "address",
  visibility: "private",
  endpoint: "https://agents.northwind.example/pipeline/ag-ui",
  framework: "LangGraph",
  model: null,
  hasKey: true,
  builtIn: false,
  canManage: true,
  mine: true,
  botCount: 0,
};
const OLD_HELPER = {
  id: "agent_old",
  name: "Old helper",
  description: "Drafted replies before Scout could.",
  kind: "openbot",
  visibility: "private",
  endpoint: null,
  model: null,
  hasKey: false,
  builtIn: false,
  canManage: true,
  mine: true,
  botCount: 0,
};

const ALWAYS_ASKS_DELEGATION =
  "Changing which agents a Bot works with changes what it can reach, so it asks you every time.";

const DELEGATION: Change = {
  before: { mode: "orchestrate", agents: [OPENBOT.id] },
  after: { mode: "orchestrate", agents: [RESEARCHER.id, PIPELINE.id] },
  summary:
    "Let Scout hand work to Research desk, Pipeline analyst, in that order. Research desk is its default.",
  changes: [
    {
      label: "Agents",
      before: "1. OpenBot",
      after: "1. Research desk\n2. Pipeline analyst",
    },
  ],
  affected: "Everyone who uses Scout is answered this way from now on.",
  bot: { id: SCOUT.id, name: SCOUT.name },
};

/** A Bot a person set to hand work out, put back to the default, which hands work out here too. */
const BACK_TO_DEFAULT: Change = {
  before: {
    mode: "orchestrate",
    chosen: true,
    agents: [RESEARCHER.id, PIPELINE.id],
  },
  after: {
    mode: "orchestrate",
    chosen: false,
    agents: [RESEARCHER.id, PIPELINE.id],
  },
  summary:
    "Put Scout back to the default: it hands work to Research desk, Pipeline analyst, in that order, as a Bot nobody set does.",
  changes: [
    {
      label: "Agents",
      before: "1. Research desk\n2. Pipeline analyst",
      after: "1. Research desk\n2. Pipeline analyst",
    },
    {
      label: "How it works",
      before: "Hands work to its agents",
      after: "Default: hands work to its agents",
    },
  ],
  affected: "Everyone who uses Scout is answered this way from now on.",
  bot: { id: SCOUT.id, name: SCOUT.name },
};

const RENAME: Change = {
  before: {
    name: "Researcher",
    description: RESEARCHER.description,
    visibility: "private",
    endpoint: null,
    model: null,
  },
  after: {
    name: "Research desk",
    description: RESEARCHER.description,
    visibility: "private",
    endpoint: null,
    model: null,
  },
  summary: "Rename Researcher to Research desk.",
  changes: [{ label: "Name", before: "Researcher", after: "Research desk" }],
  affected: "1 Bot works with it and uses it as changed.",
};

const SHARE: Change = {
  before: { name: "Research desk", visibility: "private" },
  after: { name: "Research desk", visibility: "public" },
  summary: "Let everyone's Bots in Northwind use Research desk.",
  changes: [
    {
      label: "Who can use it",
      before: "Only your Bots",
      after: "Everyone's Bots in Northwind",
    },
  ],
  affected: "Everyone in Northwind can have their Bots hand work to it.",
};

const DELETE: Change = {
  before: { agent: OLD_HELPER.id, name: OLD_HELPER.name },
  after: { agent: null },
  summary:
    "Remove Old helper. Bots that hand work to it stop. You can't undo this.",
  changes: [{ label: "Agent", before: "Old helper", after: "Removed" }],
  affected: "No Bot works with it.",
};

const setup = { label: "Setup", path: "/bots/bot_scout/setup" };

const ran = (
  call: Omit<Call, "state" | "result">,
  output: Record<string, unknown>,
): Call => ({
  ...call,
  state: "done",
  result: ranResult({ kind: "agents", ...output, ...call.change }),
});

export const CALLS: Call[] = [
  {
    id: "call-delegation-waiting",
    scene: "delegation",
    ask: "Let Scout hand research to the research desk first, then the pipeline analyst.",
    args: {
      action: "set_delegation",
      botId: "Scout",
      agents: ["Research desk", "Pipeline analyst"],
      mode: "orchestrate",
    },
    change: DELEGATION,
    asks: ALWAYS_ASKS_DELEGATION,
    state: "waiting",
  },
  ran(
    {
      id: "call-delegation-done",
      scene: "delegation",
      ask: "Allowed.",
      args: {
        action: "set_delegation",
        botId: "Scout",
        agents: ["Research desk", "Pipeline analyst"],
      },
      change: DELEGATION,
    },
    {
      action: "set_delegation",
      delegation: {
        bot: SCOUT,
        mode: "orchestrate",
        agents: [RESEARCHER, PIPELINE].map((one) => ({
          id: one.id,
          name: one.name,
          description: one.description,
          kind: one.kind,
          available: true,
        })),
        canManage: true,
      },
      screen: setup,
    },
  ),
  {
    id: "call-delegation-routine",
    scene: "delegation",
    ask: "(a routine) Move Scout onto the pipeline analyst.",
    args: { action: "set_delegation", agents: ["Pipeline analyst"] },
    state: "refused",
    result:
      "Refused. Which agents a Bot works with changes what it can reach, so it only changes when you ask for it in a conversation. Nobody asked here, so it wasn't done. Your Bot won't try it another way, through OpenBot's screens or anything else, so ask for it in a conversation.",
  },
  {
    id: "call-default-waiting",
    scene: "default",
    ask: "Put Scout back to how it worked before anybody changed it.",
    args: { action: "set_delegation", botId: "Scout", mode: "default" },
    change: BACK_TO_DEFAULT,
    asks: ALWAYS_ASKS_DELEGATION,
    state: "waiting",
  },
  ran(
    {
      id: "call-default-done",
      scene: "default",
      ask: "Allowed.",
      args: { action: "set_delegation", botId: "Scout", mode: "default" },
      change: BACK_TO_DEFAULT,
    },
    {
      action: "set_delegation",
      delegation: {
        bot: SCOUT,
        mode: "orchestrate",
        chosen: false,
        agents: [RESEARCHER, PIPELINE].map((one) => ({
          id: one.id,
          name: one.name,
          description: one.description,
          kind: one.kind,
          available: true,
        })),
        canManage: true,
      },
      screen: setup,
    },
  ),
  ran(
    {
      id: "call-rename-done",
      scene: "change",
      ask: "Rename my research agent to Research desk.",
      args: { action: "change", agentId: "Researcher", name: "Research desk" },
      change: RENAME,
    },
    { action: "change", agent: RESEARCHER },
  ),
  {
    id: "call-share-waiting",
    scene: "change",
    ask: "Share the research desk with everyone.",
    args: {
      action: "change",
      agentId: "Research desk",
      visibility: "public",
    },
    change: SHARE,
    asks: "Sharing an agent with everyone's Bots asks you every time.",
    state: "waiting",
  },
  {
    id: "call-share-member",
    scene: "change",
    ask: "Share my pipeline analyst with everyone.",
    args: {
      action: "change",
      agentId: "Pipeline analyst",
      visibility: "public",
    },
    state: "refused",
    result:
      "Refused. Only an admin can share an agent with everyone. Keep it private to use it with your own Bots.",
  },
  {
    id: "call-delete-waiting",
    scene: "delete",
    ask: "Remove the agent I added last week.",
    args: { action: "delete", agentId: "Old helper" },
    change: DELETE,
    asks: "Removing an agent asks you every time.",
    state: "waiting",
  },
  ran(
    {
      id: "call-delete-done",
      scene: "delete",
      ask: "Allowed.",
      args: { action: "delete", agentId: "Old helper" },
      change: DELETE,
    },
    { action: "delete", agent: OLD_HELPER, deleted: true },
  ),
  ran(
    {
      id: "call-list-done",
      scene: "reads",
      ask: "Which agents can my Bots hand work to?",
      args: { action: "list" },
    },
    {
      action: "list",
      agents: [RESEARCHER, PIPELINE, OPENBOT],
      total: 3,
    },
  ),
  ran(
    {
      id: "call-read-done",
      scene: "reads",
      ask: "What is the pipeline analyst?",
      args: { action: "read", agentId: "Pipeline analyst" },
    },
    { action: "read", agent: PIPELINE },
  ),
];

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function waitingRequests(): unknown[] {
  return CALLS.filter((call) => call.state === "waiting").map((call) => ({
    id: `approval-${call.id}`,
    status: "pending",
    createdAt: "2026-12-11T10:00:00.000Z",
    action: {
      botId: "bot_scout",
      toolRef: "openbot-settings/manage_agents",
      effect: "write",
      scope: "openbot-settings",
      threadId: `thread-${call.scene}`,
      toolCallId: call.id,
      args: call.args,
      target: { change: call.change },
      policy: {
        behaviour: "ask",
        source: "safety",
        reason: call.asks,
        closed: true,
      },
    },
  }));
}
