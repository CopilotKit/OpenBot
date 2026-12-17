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
      changes: [
        { label: "SKILL.md", before: "Learned text", after: "Your text" },
      ],
      bot: { id: "bot-dealdesk", name: "Deal Desk" },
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
      // Every file, as it now reaches the Bot. The output's skill names no Bot: botName does.
      skill: {
        name: SCORE.name,
        description: SCORE.description,
        scope: SCORE.scope,
        files: [
          { path: "SKILL.md", text: SKILL_AFTER },
          {
            path: "score_deal_risk.ts",
            text: "export function scoreDealRisk(deal: Deal): number {\n  return 0;\n}",
          },
        ],
      },
      botId: "bot-dealdesk",
      botName: "Deal Desk",
      // The change fields, as on the approval card: only the edited files.
      before: {
        skill: { ...SCORE, files: [{ path: "SKILL.md", text: SKILL_BEFORE }] },
      },
      after: {
        skill: { ...SCORE, files: [{ path: "SKILL.md", text: SKILL_AFTER }] },
      },
      changes: [
        { label: "SKILL.md", before: "Learned text", after: "Your text" },
      ],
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
          files: [
            { path: "SKILL.md", binary: false },
            { path: "renewal_dates.ts", binary: false },
          ],
        },
      },
      after: null,
      // A personal skill's change names no Bot and no one else it reaches.
      changes: [
        { label: "Preferences", before: "Learned", after: "Forgotten" },
      ],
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
        scope: "personal",
        botId: "bot-dealdesk",
        changed: true,
      },
      before: {
        skill: {
          name: "Preferences",
          description: "How you like your answers.",
          scope: "personal",
          files: [
            { path: "SKILL.md", binary: false },
            { path: "renewal_dates.ts", binary: false },
          ],
        },
      },
      after: null,
      changes: [
        { label: "Preferences", before: "Learned", after: "Forgotten" },
      ],
      screens: SCREENS,
    }),
  },
];

/**
 * The approval requests waiting on the person, as the approval inbox answers them. Every waiting call
 * here asks every time (a forget, an edit of a global skill), which the server says with `closed`;
 * `{ closed: false }` is a server that leaves it off, as the always-ask bug of 16 Dec did.
 */
export function waitingRequests({ closed = true } = {}): unknown[] {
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
        ...(closed ? { closed: true } : {}),
      },
    },
  }));
}
