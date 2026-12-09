import type { Message } from "@ag-ui/core";
import {
  ARTIFACT_CREATE_TOOL,
  ARTIFACT_EDIT_TOOL,
  ARTIFACT_READ_TOOL,
  type ArtifactRef,
} from "@openbot/shared/artifacts/tools";
import { UPDATE_PLAN_TOOL } from "@openbot/shared/plan";

/**
 * Turns in which a Bot drew the same artifact more than once, as a reload or a replay has them.
 *
 * Found in dogfooding (1.2.14, OpenBot Desktop on Cloud): a Bot made a decision brief with
 * `artifact_create`, said "The brief is ready. I'm checking the saved version before handing it
 * over.", read it back with `artifact_read`, ticked its plan and answered. The read drew the brief's
 * card a second time, so the turn showed the same "Document · v1" card twice. `BRIEF_TURN` is that
 * turn's calls in its order, with the brief's words shortened. `EDIT_TURN` is the same class with a
 * change: a Bot makes a plan, then edits it, and the one card shows the version the edit made.
 */

export const BRIEF: ArtifactRef = {
  id: "xvmC6PLI73vE9-lhtltZ3w",
  title: "Pricing decision brief",
  kind: "document",
  version: 1,
  url: "https://artifacts.open.bot/xvmC6PLI73vE9-lhtltZ3w",
  visibility: "private",
};

export const ASK =
  "Review this morning's meetings and tell me what to change on pricing.";
export const SAID_BETWEEN =
  "The brief is ready. I'm checking the saved version before handing it over.";
export const ANSWER_LEAD = "Change the path before changing the price.";

const PLAN_STEPS = (done: boolean) =>
  JSON.stringify({
    steps: [
      { step: "Review the meetings", status: "completed" },
      {
        step: "Write the decision brief",
        status: done ? "completed" : "in_progress",
      },
    ],
  });

/** One assistant message with one call, and the call's stored answer when it has one. */
function call(
  id: string,
  name: string,
  args: unknown,
  answer: unknown,
  content = "",
): Message[] {
  return [
    {
      id: `a-${id}`,
      role: "assistant",
      content,
      toolCalls: [
        {
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    ...(answer === undefined
      ? []
      : [
          {
            id: `t-${id}`,
            role: "tool" as const,
            toolCallId: id,
            content:
              typeof answer === "string" ? answer : JSON.stringify(answer),
          },
        ]),
  ];
}

const CREATED = {
  ok: true,
  artifact: BRIEF,
  excerpt: "# Pricing decision brief",
};

const READ = {
  ok: true,
  artifact: BRIEF,
  currentVersion: 1,
  content: { markdown: "# Pricing decision brief\n\nFix the way in first." },
};

/** Up to the read-back: the brief made, the words, and the read still on its way. */
export const BRIEF_TURN_LIVE: Message[] = [
  { id: "u-brief", role: "user", content: ASK },
  ...call(
    "plan-1",
    UPDATE_PLAN_TOOL,
    JSON.parse(PLAN_STEPS(false)),
    "Plan updated. Carry on.",
  ),
  ...call(
    "create-brief",
    ARTIFACT_CREATE_TOOL,
    {
      kind: "document",
      title: BRIEF.title,
      content: {
        markdown: "# Pricing decision brief\n\nFix the way in first.",
      },
    },
    CREATED,
    "I'm putting the recommended copy and the gaps into one decision brief.",
  ),
  ...call(
    "read-brief",
    ARTIFACT_READ_TOOL,
    { id: BRIEF.id },
    undefined,
    SAID_BETWEEN,
  ),
];

/** The whole turn, as it is stored. */
export const BRIEF_TURN: Message[] = [
  ...BRIEF_TURN_LIVE.slice(0, -1),
  ...call(
    "read-brief",
    ARTIFACT_READ_TOOL,
    { id: BRIEF.id },
    READ,
    SAID_BETWEEN,
  ),
  ...call(
    "plan-2",
    UPDATE_PLAN_TOOL,
    JSON.parse(PLAN_STEPS(true)),
    "Plan updated. Carry on.",
  ),
  {
    id: "answer-brief",
    role: "assistant",
    content: `**${ANSWER_LEAD}** Teams can already sign up and invite coworkers; the Business buttons send them to a waitlist.`,
  },
];

export const PLAN: ArtifactRef = {
  id: "4f9c2a7e1b3d4c5a8e6f0a1b2c3d4e5f",
  title: "Q4 launch plan",
  kind: "document",
  version: 1,
  url: "https://artifacts.open.bot/4f9c2a7e1b3d4c5a8e6f0a1b2c3d4e5f",
  visibility: "private",
};

export const EDIT_NOTE = "Moved the launch to the second week";

/** A plan made, then changed in the same turn: one card, at version 2, saying what changed. */
export const EDIT_TURN: Message[] = [
  {
    id: "u-plan",
    role: "user",
    content: "Make me a Q4 launch plan, launching in week two.",
  },
  ...call(
    "create-plan",
    ARTIFACT_CREATE_TOOL,
    {
      kind: "document",
      title: PLAN.title,
      content: { markdown: "# Q4 launch plan" },
    },
    { ok: true, artifact: PLAN },
  ),
  ...call(
    "edit-plan",
    ARTIFACT_EDIT_TOOL,
    {
      id: PLAN.id,
      if_version: 1,
      edits: [{ old: "week one", new: "week two" }],
      note: EDIT_NOTE,
    },
    { ok: true, artifact: { ...PLAN, version: 2 }, note: EDIT_NOTE },
    "I'll move the launch date.",
  ),
  {
    id: "answer-plan",
    role: "assistant",
    content: "The plan launches in week two.",
  },
];
