import { ranResult } from "./settings-tool-cards-bots.calls";

/**
 * The authoring settings tools' calls (`create_bot`, `write_skill`) that
 * settings-tool-cards-authoring.fixture.tsx draws in a conversation, with what the server answers for
 * each: a call waiting on the person (an approval request whose target carries the tool's preview), a
 * call still running, a call that ran (the tool's structured output with its change, as the server
 * writes it for the model), and a call that was refused. The shapes are the server's
 * (openbot-backend server/src/plugins/builtin-settings/tools/authoring.ts), word for word.
 *
 * Shared by the page, the component test and the browser test, so the three say the same thing.
 */

type Row = { label: string; before: string | null; after: string | null };

export type Change = {
  before: unknown;
  after: unknown;
  summary: string;
  changes: Row[];
  affected?: string;
};

export type Scene = "bot" | "skill";

export type Call = {
  id: string;
  scene: Scene;
  ask: string;
  tool: "create_bot" | "write_skill";
  args: Record<string, unknown>;
  change?: Change;
  output?: Record<string, unknown>;
  state: "waiting" | "running" | "done" | "refused";
  asks?: string;
  result?: string;
};

const CEO_INSTRUCTIONS =
  "You help the CEO prepare for company talks. Draft the talk from the notes you're given, keep it under ten minutes, open with the one number that matters this quarter, and end with what we're asking of everyone.\n\nAsk for the audience and the date when you aren't told them.";

/** The New Bot sheet's preview, as `createBotChange` writes it in the team edition. */
const ceoChange = (visibility: "private" | "public"): Change => ({
  before: { bot: null },
  after: {
    bot: {
      name: "CEO talks",
      instructions: CEO_INSTRUCTIONS,
      visibility,
      runsOn: "OpenBot",
    },
  },
  summary:
    visibility === "public"
      ? "Make a new Bot, CEO talks. Everyone in the organization can see it and use it."
      : "Make a new Bot, CEO talks. It's private to you until you share it.",
  changes: [
    { label: "Name", before: null, after: "CEO talks" },
    {
      label: "Instructions",
      before: null,
      after: `“${CEO_INSTRUCTIONS.slice(0, 238)}…”`,
    },
    {
      label: "Who can see it",
      before: null,
      after: visibility === "public" ? "Public" : "Private",
    },
    { label: "Runs on", before: null, after: "OpenBot" },
  ],
  affected:
    visibility === "public"
      ? "Everyone in the organization can see it and use it."
      : "Only you can use it until you share it.",
});

const ceoMade = (visibility: "private" | "public", id: string) => ({
  kind: "bot",
  action: "create",
  bot: { id, name: "CEO talks", avatarSeed: `${id}-seed` },
  name: "CEO talks",
  instructions: CEO_INSTRUCTIONS,
  visibility,
  runsOn: "OpenBot",
  screen: { label: "CEO talks", path: `/bots/${id}` },
});

const WEEKLY = {
  slug: "weekly-report",
  title: "Weekly report",
  summary: "Sums up the week from Linear and Slack.",
  instructions:
    "Read this week's closed Linear issues and the #eng channel. Write a report with three sections: shipped, in flight, blocked. Link every issue. Keep it to one screen.",
};

const WEEKLY_NEW: Change = {
  before: { skill: null },
  after: { skill: WEEKLY },
  summary:
    "Write a new skill, /weekly-report: Weekly report. It's yours: put it on a Bot to use it there.",
  changes: [
    { label: "Command", before: null, after: "/weekly-report" },
    { label: "Title", before: null, after: "Weekly report" },
    {
      label: "One-liner",
      before: null,
      after: "Sums up the week from Linear and Slack.",
    },
    { label: "Instructions", before: null, after: `“${WEEKLY.instructions}”` },
  ],
};

const STANDUP_BEFORE = {
  slug: "standup",
  title: "Standup",
  summary: "Yesterday, today, blockers.",
  instructions: "Write my standup from yesterday's commits.",
};
const STANDUP_AFTER = {
  ...STANDUP_BEFORE,
  summary: "Yesterday, today, blockers, from GitHub and Linear.",
  instructions:
    "Write my standup from yesterday's commits and the Linear issues I moved.",
};

const STANDUP_EDIT: Change = {
  before: { skill: STANDUP_BEFORE },
  after: { skill: STANDUP_AFTER },
  summary: "Change your skill /standup.",
  changes: [
    {
      label: "One-liner",
      before: STANDUP_BEFORE.summary,
      after: STANDUP_AFTER.summary,
    },
    {
      label: "Instructions",
      before: `“${STANDUP_BEFORE.instructions}”`,
      after: `“${STANDUP_AFTER.instructions}”`,
    },
  ],
};

const ran = (call: Omit<Call, "state" | "result">): Call => ({
  ...call,
  state: "done",
  result: ranResult({ ...call.output, ...call.change }),
});

const ASKS = "Making a Bot asks you every time.";

export const CALLS: Call[] = [
  {
    id: "call-create-waiting",
    scene: "bot",
    ask: "Create a new bot for CEO company talks.",
    tool: "create_bot",
    args: { name: "CEO talks", instructions: CEO_INSTRUCTIONS },
    change: ceoChange("private"),
    asks: ASKS,
    state: "waiting",
  },
  {
    id: "call-create-running",
    scene: "bot",
    ask: "Allowed.",
    tool: "create_bot",
    args: { name: "Board prep", instructions: "Prepare board decks." },
    state: "running",
  },
  ran({
    id: "call-create-done",
    scene: "bot",
    ask: "Allowed.",
    tool: "create_bot",
    args: { name: "CEO talks", instructions: CEO_INSTRUCTIONS },
    change: ceoChange("private"),
    output: ceoMade("private", "bot_ceo_talks"),
  }),
  ran({
    id: "call-create-public",
    scene: "bot",
    ask: "Make one everyone can use too.",
    tool: "create_bot",
    args: {
      name: "CEO talks",
      instructions: CEO_INSTRUCTIONS,
      visibility: "public",
    },
    change: ceoChange("public"),
    output: ceoMade("public", "bot_ceo_talks_all"),
  }),
  {
    id: "call-create-refused",
    scene: "bot",
    ask: "Make me a Bot for expenses.",
    tool: "create_bot",
    args: { name: "Expenses" },
    state: "refused",
    result:
      'Refused. An admin has turned off "Use Bots" for you, so that wasn\'t done.',
  },
  {
    id: "call-skill-waiting",
    scene: "skill",
    ask: "Save that as a skill, /weekly-report.",
    tool: "write_skill",
    args: WEEKLY,
    change: WEEKLY_NEW,
    asks: "Writing a skill asks you every time.",
    state: "waiting",
  },
  {
    id: "call-skill-edit-waiting",
    scene: "skill",
    ask: "Have /standup read Linear too.",
    tool: "write_skill",
    args: STANDUP_AFTER,
    change: STANDUP_EDIT,
    asks: "Writing a skill asks you every time.",
    state: "waiting",
  },
  {
    id: "call-skill-running",
    scene: "skill",
    ask: "Allowed.",
    tool: "write_skill",
    args: {
      slug: "triage",
      title: "Triage",
      instructions: "Triage new bugs.",
    },
    state: "running",
  },
  ran({
    id: "call-skill-done",
    scene: "skill",
    ask: "Allowed.",
    tool: "write_skill",
    args: WEEKLY,
    change: WEEKLY_NEW,
    output: {
      kind: "skill",
      action: "create",
      skill: WEEKLY,
      screen: { label: "Weekly report", path: "/skills/weekly-report" },
    },
  }),
  ran({
    id: "call-skill-edit-done",
    scene: "skill",
    ask: "Allowed.",
    tool: "write_skill",
    args: STANDUP_AFTER,
    change: STANDUP_EDIT,
    output: {
      kind: "skill",
      action: "edit",
      skill: STANDUP_AFTER,
      screen: { label: "Standup", path: "/skills/standup" },
    },
  }),
  {
    id: "call-skill-refused",
    scene: "skill",
    ask: "Save it as /onboarding.",
    tool: "write_skill",
    args: {
      slug: "onboarding",
      title: "Onboarding",
      instructions: "Walk a new hire through their first week.",
    },
    state: "refused",
    result:
      "Refused. /onboarding is a skill written for everyone. Choose another command for a skill of your own.",
  },
];

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function waitingRequests(): unknown[] {
  return CALLS.filter((call) => call.state === "waiting").map((call) => ({
    id: `approval-${call.id}`,
    status: "pending",
    createdAt: "2026-12-09T10:00:00.000Z",
    action: {
      botId: "bot_analyst",
      toolRef: `openbot-settings/${call.tool}`,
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
