/**
 * The Bot Admin learned/ settings tools' calls (`edit_learned_skill`, `forget_learned_skill`) drawn in
 * a conversation, with what the server answers for each: a call waiting on the person (an approval
 * request whose target carries the tool's preview, before and after), a call that ran (the tool's
 * structured output, as the server writes it for the model), and one refused.
 */

import { ranResult } from "./settings-tool-cards-skills.calls";

export type Call = {
  id: string;
  scene: "edit" | "forget";
  ask: string;
  tool: "edit_learned_skill" | "forget_learned_skill";
  args: Record<string, unknown>;
  change?: unknown;
  state: "waiting" | "done" | "refused";
  result?: string;
};

const SKILL_BEFORE =
  "Use before a pipeline review, or when someone asks which deals are at risk.\n\nRun score_deal_risk on each open deal.\nExplain the top 3 drivers for any deal above 60.\nNever change a deal in HubSpot.";

const SKILL_AFTER =
  "Use before a pipeline review, or when someone asks which deals are at risk.\n\nRun score_deal_risk on each open deal.\nExplain the top 3 drivers for any deal above 50, as a table.\nNever change a deal in HubSpot.";

const SCORE = {
  name: "Score deal risk",
  description:
    "Use before a pipeline review, or when someone asks which deals are at risk.",
  scope: "global",
  botName: "Deal Desk",
};

const SCREENS = [
  { label: "Instructions and skills", path: "/bots/bot-dealdesk/skills" },
];

const EDIT_ARGS = {
  botId: "bot-dealdesk",
  scope: "global",
  skillName: "Score deal risk",
  files: [{ path: "SKILL.md", text: SKILL_AFTER }],
};

const FORGET_ARGS = {
  botId: "bot-dealdesk",
  scope: "personal",
  skillName: "Preferences",
};

export const CALLS: Call[] = [
  {
    id: "call-learned-edit-waiting",
    scene: "edit",
    ask: "Make Score deal risk flag anything above 50, as a table.",
    tool: "edit_learned_skill",
    args: EDIT_ARGS,
    state: "waiting",
    change: {
      summary: "Edit SKILL.md of Score deal risk, a skill Deal Desk learned",
      before: {
        skill: { ...SCORE, files: [{ path: "SKILL.md", text: SKILL_BEFORE }] },
      },
      after: {
        skill: { ...SCORE, files: [{ path: "SKILL.md", text: SKILL_AFTER }] },
      },
      changes: [],
      affected: "Everyone who uses Deal Desk, from their next conversation",
    },
  },
  {
    id: "call-learned-edit-done",
    scene: "edit",
    ask: "And save it.",
    tool: "edit_learned_skill",
    args: EDIT_ARGS,
    state: "done",
    result: ranResult({
      kind: "learned_skill_edit",
      summary: "Edited SKILL.md of Score deal risk",
      skill: {
        ...SCORE,
        files: [
          { path: "SKILL.md", text: SKILL_AFTER },
          {
            path: "score_deal_risk.ts",
            text: "export function scoreDealRisk(deal: Deal): number {\n  return 0;\n}",
          },
        ],
        source: {
          revision: "17",
          approvedAt: "2026-12-09T10:00:00.000Z",
          approvedBy: { id: "user_maya", name: "Maya Chen" },
          editedAt: "2026-12-16T10:00:00.000Z",
          editedBy: { id: "user_dev", name: "Dev Patel" },
        },
      },
      before: { files: [{ path: "SKILL.md", text: SKILL_BEFORE }] },
      botName: "Deal Desk",
      changes: [],
      affected: "Everyone who uses Deal Desk, from their next conversation",
      screens: SCREENS,
    }),
  },
  {
    id: "call-learned-edit-refused",
    scene: "edit",
    ask: "Empty out the skill.",
    tool: "edit_learned_skill",
    args: {
      ...EDIT_ARGS,
      files: [{ path: "SKILL.md", text: "" }],
    },
    state: "refused",
    result:
      "Refused. SKILL.md can't be emptied. Forget the skill instead if the Bot shouldn't use it.",
  },
  {
    id: "call-learned-forget-waiting",
    scene: "forget",
    ask: "Forget my preferences on Deal Desk.",
    tool: "forget_learned_skill",
    args: FORGET_ARGS,
    state: "waiting",
    change: {
      summary: "Forget Preferences, a skill Deal Desk learned from you",
      before: {
        skill: {
          name: "Preferences",
          description: "How you like your answers.",
          scope: "personal",
          botName: "Deal Desk",
          files: [
            { path: "SKILL.md", binary: false },
            { path: "renewal_dates.ts", binary: false },
          ],
        },
      },
      after: null,
      changes: [],
      affected: "Only you. This can't be undone.",
    },
  },
  {
    id: "call-learned-forget-done",
    scene: "forget",
    ask: "Yes, forget it.",
    tool: "forget_learned_skill",
    args: FORGET_ARGS,
    state: "done",
    result: ranResult({
      kind: "learned_skill_forget",
      summary: "Forgot Preferences",
      forgotten: {
        name: "Preferences",
        description: "How you like your answers.",
        scope: "personal",
        botName: "Deal Desk",
        files: [
          { path: "SKILL.md", binary: false },
          { path: "renewal_dates.ts", binary: false },
        ],
      },
      changes: [],
      affected: "Only you. This can't be undone.",
      screens: SCREENS,
    }),
  },
];

/** The approval requests waiting on the person, as the approval inbox answers them. */
export function waitingRequests(): unknown[] {
  return CALLS.filter((call) => call.state === "waiting").map((call) => ({
    id: `approval-${call.id}`,
    status: "pending",
    createdAt: "2026-12-16T10:00:00.000Z",
    action: {
      botId: "bot-dealdesk",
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
        reason: "Changing what a Bot learned always asks you first.",
        closed: true,
      },
    },
  }));
}
