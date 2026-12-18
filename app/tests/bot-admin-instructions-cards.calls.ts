/**
 * Bot Admin's Instructions & skills and Allowed models tools (`edit_bot_determined_file`,
 * `set_bot_models`), as bot-admin-instructions-layout.fixture.tsx draws them in a conversation, with
 * what the server answers for each: a call waiting on the person (an approval request whose target
 * carries the change), a call that ran (the tool's output and its change), and a call that was
 * refused. The shapes are the server's.
 */
import { ranResult } from "./settings-tool-cards-bots.calls";

export type Scene = "files" | "models";

export type Call = {
  id: string;
  scene: Scene;
  ask: string;
  tool: "edit_bot_determined_file" | "set_bot_models";
  args: Record<string, unknown>;
  change?: {
    summary: string;
    before: unknown;
    after: unknown;
    changes?: { label: string; before: string | null; after: string | null }[];
  };
  output?: Record<string, unknown>;
  state: "waiting" | "done" | "refused";
  asks?: string;
  result?: string;
};

const BOT = { id: "deal-desk", name: "Deal Desk" };
const FILES = {
  label: "Instructions & skills",
  path: "/bots/deal-desk/instructions",
};
const SETTINGS = { label: "Bot settings", path: "/bots/deal-desk/settings" };

export const INSTRUCTIONS_BEFORE =
  "You are Deal Desk, the Sales team's deal assistant.\nLead with the answer, then the evidence.\nKeep it short.\nNever quote a discount above 20% without approval.";
export const INSTRUCTIONS_AFTER =
  "You are Deal Desk, the Sales team's deal assistant.\nLead with the answer, then the evidence.\nKeep it short: five lines at most, with a table for any comparison.\nNever quote a discount above 20% without approval.\nName the deal owner in every answer.";

export const SKILL_BEFORE =
  "---\nname: Review a redline against our MSA\ndescription: Use when a .docx redline arrives.\n---\n\n1. Compare every change to msa-2026.pdf.\n2. Flag anything that moves liability.\n";
export const SKILL_AFTER =
  "---\nname: Review a redline against our MSA\ndescription: Use when a .docx redline arrives.\n---\n\n1. Compare every change to msa-2026.pdf.\n2. Flag anything that moves liability.\n3. Flag any uncapped indemnity, and say who asked for it.\n";

const NEW_SKILL =
  "---\nname: Weekly pipeline review\ndescription: When someone asks for the Monday pipeline review\n---\nPull every open deal over $50k, riskiest first, with the next step and its owner.\n";

const INSTRUCTIONS_CHANGE = {
  summary:
    "Change Deal Desk's INSTRUCTIONS.md. It applies from its next conversation.",
  before: { path: "INSTRUCTIONS.md", text: INSTRUCTIONS_BEFORE },
  after: { path: "INSTRUCTIONS.md", text: INSTRUCTIONS_AFTER },
};

const ADMIN_ASKS = "A change to a Bot everyone uses asks you every time.";

const ran = (call: Omit<Call, "state" | "result">): Call => ({
  ...call,
  state: "done",
  result: ranResult({ ...call.output, ...call.change }),
});

export const CALLS: Call[] = [
  {
    id: "call-instructions-waiting",
    scene: "files",
    ask: "Tell Deal Desk to keep answers to five lines and always name the deal owner.",
    tool: "edit_bot_determined_file",
    args: {
      action: "write",
      bot: "Deal Desk",
      path: "INSTRUCTIONS.md",
      text: INSTRUCTIONS_AFTER,
    },
    change: INSTRUCTIONS_CHANGE,
    asks: ADMIN_ASKS,
    state: "waiting",
  },
  ran({
    id: "call-instructions-done",
    scene: "files",
    ask: "Allowed.",
    tool: "edit_bot_determined_file",
    args: {
      action: "write",
      bot: "Deal Desk",
      path: "INSTRUCTIONS.md",
      text: INSTRUCTIONS_AFTER,
    },
    change: INSTRUCTIONS_CHANGE,
    output: {
      action: "write",
      bot: BOT,
      path: "INSTRUCTIONS.md",
      text: INSTRUCTIONS_AFTER,
      screen: FILES,
    },
  }),
  ran({
    id: "call-skill-copied",
    scene: "files",
    ask: "Have the redline skill flag uncapped indemnity too.",
    tool: "edit_bot_determined_file",
    args: {
      action: "write",
      bot: "Deal Desk",
      path: "skills/contracts-redline-review/SKILL.md",
      text: SKILL_AFTER,
    },
    change: {
      summary:
        "Change SKILL.md of contracts-redline-review. Two other Bots share it, so Deal Desk gets its own copy.",
      before: {
        path: "skills/contracts-redline-review/SKILL.md",
        text: SKILL_BEFORE,
      },
      after: {
        path: "skills/contracts-redline-review-2/SKILL.md",
        text: SKILL_AFTER,
      },
    },
    output: {
      action: "write",
      bot: BOT,
      path: "skills/contracts-redline-review-2/SKILL.md",
      text: SKILL_AFTER,
      copied: true,
      screen: FILES,
    },
  }),
  ran({
    id: "call-skill-created",
    scene: "files",
    ask: "Write Deal Desk a skill for the Monday pipeline review.",
    tool: "edit_bot_determined_file",
    args: {
      action: "write",
      bot: "Deal Desk",
      path: "skills/weekly-pipeline-review/SKILL.md",
      text: NEW_SKILL,
    },
    change: {
      summary: "Add the skill weekly-pipeline-review to Deal Desk.",
      before: { path: "skills/weekly-pipeline-review/SKILL.md", text: null },
      after: {
        path: "skills/weekly-pipeline-review/SKILL.md",
        text: NEW_SKILL,
      },
    },
    output: {
      action: "write",
      bot: BOT,
      path: "skills/weekly-pipeline-review/SKILL.md",
      text: NEW_SKILL,
      created: true,
      screen: FILES,
    },
  }),
  {
    id: "call-delete-waiting",
    scene: "files",
    ask: "Take the old MSA out of the redline skill.",
    tool: "edit_bot_determined_file",
    args: {
      action: "delete",
      bot: "Deal Desk",
      path: "skills/contracts-redline-review/msa-2025.pdf",
    },
    change: {
      summary:
        "Delete msa-2025.pdf from contracts-redline-review. Deal Desk stops using it from its next conversation.",
      before: {
        path: "skills/contracts-redline-review/msa-2025.pdf",
        present: true,
      },
      after: {
        path: "skills/contracts-redline-review/msa-2025.pdf",
        present: false,
      },
    },
    asks: "Deleting a file asks you every time.",
    state: "waiting",
  },
  ran({
    id: "call-read",
    scene: "files",
    ask: "What are Deal Desk's instructions?",
    tool: "edit_bot_determined_file",
    args: { action: "read", bot: "Deal Desk", path: "INSTRUCTIONS.md" },
    output: {
      action: "read",
      bot: BOT,
      path: "INSTRUCTIONS.md",
      text: INSTRUCTIONS_AFTER,
      screen: FILES,
    },
  }),
  {
    id: "call-refused",
    scene: "files",
    ask: "Delete the redline skill's MSA.",
    tool: "edit_bot_determined_file",
    args: {
      action: "delete",
      bot: "Deal Desk",
      path: "skills/contracts-redline-review/msa-2026.pdf",
    },
    state: "refused",
    result:
      "Refused. Only Deal Desk's admins can change its instructions and skills, and you aren't one.",
  },
  {
    id: "call-models-waiting",
    scene: "models",
    ask: "Only let people use Claude Opus and GPT-6.1 Terra with Deal Desk.",
    tool: "set_bot_models",
    args: {
      action: "set",
      bot: "Deal Desk",
      allowed: "some",
      models: ["anthropic/claude-opus-5-5", "openai/gpt-6.1-terra"],
    },
    change: {
      summary: "People can switch to only 2 models with Deal Desk.",
      before: { allowed: "all", models: [] },
      after: {
        allowed: "some",
        models: ["anthropic/claude-opus-5-5", "openai/gpt-6.1-terra"],
      },
      changes: [
        {
          label: "Models",
          before: "All accessible models",
          after: "anthropic/claude-opus-5-5, openai/gpt-6.1-terra",
        },
      ],
    },
    asks: ADMIN_ASKS,
    state: "waiting",
  },
  ran({
    id: "call-models-done",
    scene: "models",
    ask: "Swap Terra for Pro.",
    tool: "set_bot_models",
    args: {
      action: "set",
      bot: "Deal Desk",
      allowed: "some",
      models: ["anthropic/claude-opus-5-5", "openai/gpt-6.2-sol"],
    },
    change: {
      summary: "People can switch to only 2 models with Deal Desk.",
      before: {
        allowed: "some",
        models: ["anthropic/claude-opus-5-5", "openai/gpt-6.1-terra"],
      },
      after: {
        allowed: "some",
        models: ["anthropic/claude-opus-5-5", "openai/gpt-6.2-sol"],
      },
      changes: [
        {
          label: "Models",
          before: "anthropic/claude-opus-5-5, openai/gpt-6.1-terra",
          after: "anthropic/claude-opus-5-5, openai/gpt-6.2-sol",
        },
      ],
    },
    output: {
      action: "set",
      bot: BOT,
      defaultModel: "anthropic/claude-opus-5-5",
      allowed: "some",
      models: ["anthropic/claude-opus-5-5", "openai/gpt-6.2-sol"],
      chosenHere: true,
      screen: SETTINGS,
    },
  }),
  ran({
    id: "call-models-read",
    scene: "models",
    ask: "Which models can people use with Deal Desk?",
    tool: "set_bot_models",
    args: { action: "read", bot: "Deal Desk" },
    output: {
      action: "read",
      bot: BOT,
      defaultModel: "anthropic/claude-opus-5-5",
      allowed: "some",
      models: ["anthropic/claude-opus-5-5", "openai/gpt-6.2-sol"],
      chosenHere: true,
      screen: SETTINGS,
    },
  }),
];

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function waitingRequests(): unknown[] {
  return CALLS.filter((call) => call.state === "waiting").map((call) => ({
    id: `approval-${call.id}`,
    status: "pending",
    createdAt: "2026-12-16T10:00:00.000Z",
    action: {
      botId: BOT.id,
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
