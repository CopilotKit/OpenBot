import { describe, expect, test } from "bun:test";
import {
  PLAN_SAVED,
  type PlanStepStatus,
  planParameters,
  readPlan,
  UPDATE_PLAN_TOOL,
  UPDATE_PLAN_TOOL_DESCRIPTION,
} from "@openbot/shared/plan";
import { frameFiring } from "@openbot/shared/routine-firing";
import { z } from "zod";
import type { VisibleChatItem } from "@/components/channels/chat-messages";
import { latestPlanPerTurn } from "@/components/channels/plan-turns";
import { groupToolSteps } from "@/components/channels/tool-activity";
import { foldTurnWork, stepsIn } from "@/components/tasks/turn-work";

/**
 * A Bot's plan (`update_plan`) is one checklist per turn: it fills in where it first appeared, and
 * stays in view while the turn runs.
 */

const asked = (id: string): VisibleChatItem => ({
  kind: "text",
  id,
  role: "user",
  text: "Draft replies to the customer emails",
});

const fired = (id: string): VisibleChatItem => ({
  kind: "text",
  id,
  role: "user",
  text: frameFiring("Draft replies to today's customer emails"),
});

/** The person answering a question the Bot asked: stored as `person-response:<question id>`. */
const answered = (id: string): VisibleChatItem => ({
  kind: "text",
  id: `person-response:${id}`,
  role: "user",
  text: "The formal tone",
});

const said = (id: string, text: string): VisibleChatItem => ({
  kind: "text",
  id,
  role: "assistant",
  text,
});

function plan(
  id: string,
  statuses: string[],
  /** `null`: its answer has not come back yet. */
  result: string | null = PLAN_SAVED,
): VisibleChatItem {
  return {
    kind: "tool",
    id,
    toolCall: {
      id: `call-${id}`,
      type: "function",
      function: {
        name: UPDATE_PLAN_TOOL,
        arguments: JSON.stringify({
          steps: statuses.map((status, index) => ({
            step: `Step ${index + 1}`,
            status,
          })),
        }),
      },
    },
    ...(result === null ? {} : { result }),
  };
}

function gmail(id: string): VisibleChatItem {
  return {
    kind: "tool",
    id,
    toolCall: {
      id: `call-${id}`,
      type: "function",
      function: {
        name: "mcp__composio-gmail__GMAIL_FETCH_EMAILS",
        arguments: "{}",
      },
    },
    result: '{"messages":[]}',
  };
}

const statusesOf = (item: VisibleChatItem | undefined) =>
  item?.kind === "tool"
    ? readPlan(item.toolCall.function.arguments)?.map((step) => step.status)
    : undefined;

describe("one plan per turn", () => {
  test("the first plan keeps its place and shows the latest steps", () => {
    const items = latestPlanPerTurn([
      asked("u1"),
      plan("p1", ["in_progress", "pending", "pending"]),
      gmail("g1"),
      plan("p2", ["completed", "in_progress", "pending"]),
      gmail("g2"),
      plan("p3", ["completed", "completed", "in_progress"]),
    ]);
    expect(items.map((item) => item.id)).toEqual(["u1", "p1", "g1", "g2"]);
    expect(statusesOf(items[1])).toEqual([
      "completed",
      "completed",
      "in_progress",
    ]);
  });

  test("an update whose arguments are whole is taken before its answer comes back", () => {
    const items = latestPlanPerTurn([
      asked("u1"),
      plan("p1", ["in_progress", "pending"]),
      plan("p2", ["completed", "in_progress"], null),
    ]);
    expect(statusesOf(items[1])).toEqual(["completed", "in_progress"]);
    expect(items[1]?.kind === "tool" && items[1].result).toBeUndefined();
  });

  test("an update still being written leaves the last whole plan in place", () => {
    const whole = plan("p2", ["completed", "completed", "in_progress"], null);
    const args = whole.kind === "tool" ? whole.toolCall.function.arguments : "";
    // Every cut of the arguments as they stream in, from no steps yet to all but the closing brace.
    for (const cut of [12, 40, args.length - 30, args.length - 1]) {
      const streaming =
        whole.kind === "tool"
          ? {
              ...whole,
              toolCall: {
                ...whole.toolCall,
                function: {
                  ...whole.toolCall.function,
                  arguments: args.slice(0, cut),
                },
              },
            }
          : whole;
      const items = latestPlanPerTurn([
        asked("u1"),
        plan("p1", ["completed", "in_progress", "pending"]),
        streaming,
      ]);
      expect(statusesOf(items[1])).toEqual([
        "completed",
        "in_progress",
        "pending",
      ]);
      expect(items[1]?.kind === "tool" && items[1].result).toBe(PLAN_SAVED);
    }
  });

  test("an update the server refused leaves the last plan it took", () => {
    const items = latestPlanPerTurn([
      asked("u1"),
      plan("p1", ["in_progress", "pending"]),
      plan("p2", ["completed"], "Send the whole plan: 2 to 8 steps."),
    ]);
    expect(statusesOf(items[1])).toEqual(["in_progress", "pending"]);
  });

  test("each turn has a plan of its own", () => {
    const items = latestPlanPerTurn([
      asked("u1"),
      plan("p1", ["completed", "completed"]),
      said("a1", "Done."),
      asked("u2"),
      plan("p2", ["in_progress", "pending"]),
    ]);
    expect(items.map((item) => item.id)).toEqual([
      "u1",
      "p1",
      "a1",
      "u2",
      "p2",
    ]);
  });
});

/*
 * FOUND IN THE PARITY RUNS (11 Dec 2026): 16 of the main thread's model calls were a last plan tick
 * sent on its own just before the answer. A job over on the Bot's answer is drawn done by the app, so
 * that tick costs no model call.
 */
describe("a job that ended on the Bot's answer", () => {
  test("shows every open step done, and a failed one still failed", () => {
    const items = latestPlanPerTurn(
      [
        asked("u1"),
        plan("p1", ["in_progress", "pending", "pending", "pending"]),
        gmail("g1"),
        plan("p2", ["completed", "failed", "in_progress", "pending"]),
        gmail("g2"),
        said("a1", "Four drafts are in Gmail; one thread had no address."),
      ],
      false,
    );
    expect(items.map((item) => item.id)).toEqual([
      "u1",
      "p1",
      "g1",
      "g2",
      "a1",
    ]);
    expect(statusesOf(items[1])).toEqual([
      "completed",
      "failed",
      "completed",
      "completed",
    ]);
  });

  test("an earlier job is drawn done once the next one starts", () => {
    const items = latestPlanPerTurn(
      [
        asked("u1"),
        plan("p1", ["completed", "in_progress"]),
        said("a1", "Done."),
        asked("u2"),
        plan("p2", ["in_progress", "pending"]),
        gmail("g1"),
      ],
      true,
    );
    expect(statusesOf(items[1])).toEqual(["completed", "completed"]);
    // The job still running keeps its plan as the Bot left it.
    expect(statusesOf(items[4])).toEqual(["in_progress", "pending"]);
  });

  /*
   * A turn that ends asking the person waits for their reply: its job is not over, so its open steps
   * stay open, whether the question was put on a card or in plain words.
   */
  test("a job waiting on the person's reply keeps the plan as the Bot left it, however it asked", () => {
    const askedOnACard: VisibleChatItem = {
      kind: "tool",
      id: "ask1",
      toolCall: {
        id: "call-ask1",
        type: "function",
        function: {
          name: "ask_person",
          arguments: JSON.stringify({ question: "Formal or casual tone?" }),
        },
      },
      result: '{"waiting":true}',
    };
    const onACard = latestPlanPerTurn(
      [
        asked("u1"),
        plan("p1", ["completed", "in_progress", "pending"]),
        gmail("g1"),
        askedOnACard,
      ],
      false,
    );
    expect(statusesOf(onACard[1])).toEqual([
      "completed",
      "in_progress",
      "pending",
    ]);
    for (const question of [
      "I found 4 threads that need a reply. Should the drafts be formal or casual?",
      "Which of the two **Acme** accounts did you mean (East or West)?",
      'Do you want me to use the "Q4 pricing" sheet?”',
      "Formal or casual？",
    ]) {
      const inWords = latestPlanPerTurn(
        [
          asked("u1"),
          plan("p1", ["completed", "in_progress", "pending"]),
          gmail("g1"),
          said("q1", question),
        ],
        false,
      );
      expect(statusesOf(inWords[1])).toEqual([
        "completed",
        "in_progress",
        "pending",
      ]);
    }
    // And once the person replies and a new job starts, the old one still is not drawn done.
    const replied = latestPlanPerTurn(
      [
        asked("u1"),
        plan("p1", ["completed", "in_progress", "pending"]),
        said("q1", "Should the drafts be formal or casual?"),
        asked("u2"),
      ],
      false,
    );
    expect(statusesOf(replied[1])).toEqual([
      "completed",
      "in_progress",
      "pending",
    ]);
  });

  test("a job still running, stopped, or ended on a step keeps the plan as the Bot left it", () => {
    const running = latestPlanPerTurn(
      [
        asked("u1"),
        plan("p1", ["completed", "in_progress"]),
        said("a1", "Reading the second inbox now."),
      ],
      true,
    );
    expect(statusesOf(running[1])).toEqual(["completed", "in_progress"]);
    const endedOnStep = latestPlanPerTurn(
      [
        asked("u1"),
        plan("p1", ["completed", "in_progress"]),
        gmail("g1"),
        asked("u2"),
      ],
      false,
    );
    expect(statusesOf(endedOnStep[1])).toEqual(["completed", "in_progress"]);
  });
});

describe("where a job's plan starts", () => {
  test("each firing of a routine has a plan of its own", () => {
    const items = latestPlanPerTurn([
      fired("f1"),
      plan("p1", ["completed", "completed"]),
      said("a1", "Four drafts are in Gmail."),
      fired("f2"),
      plan("p2", ["in_progress", "pending"]),
    ]);
    expect(items.map((item) => item.id)).toEqual([
      "f1",
      "p1",
      "a1",
      "f2",
      "p2",
    ]);
    expect(statusesOf(items[1])).toEqual(["completed", "completed"]);
    expect(statusesOf(items[4])).toEqual(["in_progress", "pending"]);
  });

  test("the person's answer to the Bot's question carries the same plan on", () => {
    const items = latestPlanPerTurn([
      asked("u1"),
      plan("p1", ["completed", "in_progress", "pending"]),
      said("q1", "Formal or casual?"),
      answered("q1"),
      plan("p2", ["completed", "completed", "in_progress"]),
    ]);
    expect(items.map((item) => item.id)).toEqual([
      "u1",
      "p1",
      "q1",
      "person-response:q1",
    ]);
    expect(statusesOf(items[1])).toEqual([
      "completed",
      "completed",
      "in_progress",
    ]);
  });
});

describe("the plan in a turn's fold", () => {
  // As the transcript has them: a call drawn as a plain line is a run of lines; the plan is a card.
  const rows = (items: VisibleChatItem[]) =>
    groupToolSteps(items, (name) => name === UPDATE_PLAN_TOOL);

  test("stays in view while a task's turn runs", () => {
    const items = rows(
      latestPlanPerTurn([
        asked("u1"),
        plan("p1", ["completed", "in_progress"]),
        gmail("g1"),
      ]),
    );
    const folds = foldTurnWork(items, true);
    expect(folds.inside.has("p1")).toBe(false);
    expect(folds.inside.has("group:g1")).toBe(true);
  });

  test("folds with the work once the answer is in, and is not counted as a step", () => {
    const items = rows(
      latestPlanPerTurn([
        asked("u1"),
        plan("p1", ["completed", "completed"]),
        gmail("g1"),
        said("a1", "Four drafts are in Gmail."),
      ]),
    );
    const folds = foldTurnWork(items, false, new Set(), "conversation");
    expect(folds.inside.has("p1")).toBe(true);
    const work = folds.at.get("p1");
    expect(work && stepsIn(work)).toBe(1);
  });
});

/*
 * HOW A PLAN ENDS. FOUND IN THE PARITY RUNS (PX-51, staging, 2026-12-12): the Bot posted the six
 * messages it was asked for, then sent this as its last plan, the step it had done marked failed
 * because five recordings had no usable transcript. The checklist read "2 of 3 done" with a red cross
 * on a step that was done. These are its real arguments, as the run's events hold them.
 */
const PX51_STEPS = [
  "Find recordings and destination channel",
  "Read transcripts and select meetings",
  "Post company questions with meeting links",
];
const px51 = (
  id: string,
  statuses: string[],
  result: string | null = PLAN_SAVED,
): VisibleChatItem => ({
  kind: "tool",
  id,
  toolCall: {
    id: `call-${id}`,
    type: "function",
    function: {
      name: UPDATE_PLAN_TOOL,
      arguments: JSON.stringify({
        steps: PX51_STEPS.map((step, index) => ({
          step,
          status: statuses[index],
        })),
      }),
    },
  },
  ...(result === null ? {} : { result }),
});
const PX51_LAST: PlanStepStatus[] = ["completed", "failed", "completed"];

describe("a plan at the end of its turn", () => {
  test("a Bot is offered the statuses the leaders' checklists have, and failed is not one", () => {
    // What every Bot is sent, a connected one included: the tool's schema as JSON.
    const schema = z.toJSONSchema(planParameters) as unknown as {
      properties: {
        steps: { items: { properties: { status: { enum: string[] } } } };
      };
    };
    expect(schema.properties.steps.items.properties.status.enum).toEqual([
      "pending",
      "in_progress",
      "completed",
      "cancelled",
    ]);
    expect(UPDATE_PLAN_TOOL_DESCRIPTION).not.toContain("failed");
  });

  test("the plan PX-51 ended on is refused, so the Bot sends what happened", () => {
    const last = px51("p4", PX51_LAST);
    const args =
      last.kind === "tool" ? JSON.parse(last.toolCall.function.arguments) : {};
    expect(planParameters.safeParse(args).success).toBe(false);
    // The same steps, done, are taken.
    expect(
      planParameters.safeParse({
        steps: PX51_STEPS.map((step) => ({ step, status: "completed" })),
      }).success,
    ).toBe(true);
  });

  test("refused, it is passed over and the Bot's next plan is drawn: every step done", () => {
    const items = latestPlanPerTurn([
      asked("u1"),
      px51("p1", ["in_progress", "pending", "pending"]),
      px51("p2", ["completed", "in_progress", "pending"]),
      px51("p3", ["completed", "completed", "in_progress"]),
      px51(
        "p4",
        PX51_LAST,
        "Send the whole plan: 2 to 8 steps, each with a few words and a status: pending, in_progress or completed.",
      ),
      px51("p5", ["completed", "completed", "completed"]),
      said("a1", "Posted six messages in #bot-parity-testing."),
    ]);
    expect(statusesOf(items[1])).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
  });

  test("once the Bot has answered, its open steps show done and a step it cancelled stays not done", () => {
    const items = latestPlanPerTurn(
      [
        asked("u1"),
        px51("p1", ["in_progress", "pending", "pending"]),
        px51("p2", ["completed", "cancelled", "in_progress"]),
        said("a1", "Posted six messages; the Maersk call had no recording."),
      ],
      false,
    );
    expect(statusesOf(items[1])).toEqual([
      "completed",
      "cancelled",
      "completed",
    ]);
  });

  test("a conversation that already holds a failed step still draws it as it was sent", () => {
    const items = latestPlanPerTurn([
      asked("u1"),
      px51("p1", ["in_progress", "pending", "pending"]),
      px51("p3", ["completed", "completed", "in_progress"]),
      px51("p4", PX51_LAST),
      said("a1", "Posted six messages in #bot-parity-testing."),
    ]);
    expect(statusesOf(items[1])).toEqual(PX51_LAST);
  });
});

describe("reading a plan", () => {
  test("is tolerant of a plan still arriving", () => {
    expect(readPlan('{"steps":[{"step":"Read')).toBeNull();
    expect(
      readPlan({ steps: [{ step: "Read the emails" }, { status: "pending" }] }),
    ).toEqual([{ step: "Read the emails", status: "pending" }]);
  });
});
