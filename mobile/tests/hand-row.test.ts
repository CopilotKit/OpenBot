/**
 * A BOT'S HAND-OFF ON THE PHONE IS THE DESIGN'S ROW, NOT A COUNT OF ITS TOOL CALLS.
 *
 * SEEN IN REAL USE (1 Jan 2027): General Assistant handed "Find Breakwater's wave code word" to
 * a task, which asked Breakwater, a Bot made after the chat began, untagged. The phone drew the Bot's
 * call as "1 tool", and nothing named the work or the Bot it reached. The design's phone captures of
 * "Delegation in progress" draw one row under the reply: both Bots' orbs and the work's subject.
 *
 * The phone's rules (../src/main-chat/hand-row.ts) on what a main chat really holds, read the way the
 * transcript reads it: the server's work tags from history (`readTags`), which mention is live
 * (`shownWork`), and the task as the server answers it, in the API's shapes.
 */
import { expect, test } from "bun:test";
import type { ConversationMessage, Task } from "../src/api";
import {
  handRowOf,
  handRowState,
  handRowsUnder,
  type RowBot,
} from "../src/main-chat/hand-row";
import { shownWork, type WorkEntry } from "../src/main-chat/shown-work";
import { readTags } from "../src/main-chat/work-history";

const AT = "2027-01-01T10:00:00.000Z";
const JOB = "task-code-word";

const message = (
  id: string,
  role: "person" | "bot",
  over: Partial<ConversationMessage> = {},
): ConversationMessage => ({
  id,
  role,
  personId: role === "person" ? "person-riley" : null,
  botId: role === "bot" ? "general-assistant" : null,
  text: "",
  status: "completed",
  createdAt: AT,
  ...over,
});

/** General Assistant's main chat, as the server reads it back: the ask, the call, its words. */
const HANDED_OUT: ConversationMessage[] = [
  message("m1", "person", {
    text: "Could you get the wave code word from Breakwater?",
  }),
  message("m2", "bot", {
    toolCalls: 1,
    work: { kind: "acknowledgement", taskId: JOB, conversationId: "c-task" },
  }),
  message("m3", "bot", {
    text: "I'll get the code word from Breakwater and report back here.",
    work: { kind: "acknowledgement", taskId: JOB, conversationId: "c-task" },
  }),
];

/** What each message carries under it, as the transcript asks. */
function rowsOf(messages: readonly ConversationMessage[]) {
  const tags = readTags(messages);
  const entries: WorkEntry[] = messages.map((each) => ({
    id: each.id,
    from: each.role === "person" ? "person" : "bot",
    tag: tags.get(each.id) ?? null,
  }));
  const shown = shownWork(
    entries,
    () => true,
    () => false,
  );
  return new Map(
    messages.map((each) => [
      each.id,
      handRowsUnder(each, tags.get(each.id) ?? null, shown.get(each.id)),
    ]),
  );
}

test("the hand-off draws one row under the Bot's words, and its call draws no count", () => {
  const rows = rowsOf(HANDED_OUT);
  expect(rows.get("m1")).toEqual({ jobs: [], noCount: false });
  expect(rows.get("m2")).toEqual({ jobs: [], noCount: true });
  expect(rows.get("m3")).toEqual({ jobs: [JOB], noCount: false });

  // A call the Bot made with no words after it: the row sits under the call, in place of its count.
  const alone = rowsOf(HANDED_OUT.slice(0, 2));
  expect(alone.get("m2")).toEqual({ jobs: [JOB], noCount: true });

  // Once the result is back, the row moves on: the result is the job's latest word.
  const done = rowsOf([
    ...HANDED_OUT,
    message("m4", "bot", {
      text: "Breakwater says the code word is MARIGOLD-17.",
      work: { kind: "result", taskId: JOB },
    }),
  ]);
  expect(done.get("m3")?.jobs).toEqual([]);
  expect(done.get("m4")?.jobs).toEqual([]);

  // A reply that handed nothing out is drawn as it always was, its count included.
  const plain = rowsOf([message("m5", "bot", { toolCalls: 2, text: "" })]);
  expect(plain.get("m5")).toEqual({ jobs: [], noCount: false });
});

const BOTS: Record<string, RowBot> = {
  "general-assistant": {
    id: "general-assistant",
    name: "General Assistant",
    seed: "ga-seed",
    finish: "coral",
  },
  // Made after the chat began.
  breakwater: {
    id: "breakwater",
    name: "Breakwater",
    seed: "bw-seed",
    finish: null,
  },
};
const botOf = (id: string) => BOTS[id];

const TASK: Task = {
  id: JOB,
  botId: "general-assistant",
  conversationId: "c-task",
  threadId: "t-task",
  title: "Find Breakwater's wave code word",
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: "c-main",
  agent: null,
  status: "working",
  failure: null,
  failedAt: null,
  next: null,
  resolvedAt: null,
  createdAt: AT,
  updatedAt: AT,
};

test("the row names the Bot the task reached, untagged and added after the chat began, beside the Bot", () => {
  const row = handRowOf(
    { ...TASK, with: { id: "breakwater", name: "Breakwater" } },
    botOf,
  );
  expect(row.title).toBe("Find Breakwater's wave code word");
  expect(row.lead).toEqual(BOTS["general-assistant"] as RowBot);
  expect(row.partner).toEqual(BOTS.breakwater as RowBot);
  expect(row.said).toBe("General Assistant and Breakwater · Working");
  expect(row.opens).toEqual({
    channelId: "c-task",
    agentId: "general-assistant",
  });
});

test("before it reaches another Bot, and from a server that doesn't say, the row is the Bot's alone; an agent it handed to sits beside it", () => {
  expect(handRowOf({ ...TASK, with: null }, botOf).partner).toBeNull();
  expect(handRowOf(TASK, botOf).said).toBe("General Assistant · Working");
  // An agent is none of the person's Bots: its own name, on the neutral orb.
  const agent = handRowOf(
    { ...TASK, agent: { id: "harbour", name: "Harbour" } },
    botOf,
  );
  expect(agent.partner).toEqual({
    id: "harbour",
    name: "Harbour",
    seed: null,
    finish: null,
  });
  // A Bot the person's list no longer has: its name, never an empty orb's.
  expect(
    handRowOf({ ...TASK, with: { id: "pier", name: "Pier" } }, botOf).said,
  ).toBe("General Assistant and Pier · Working");
});

test("where the work stands: the job's state first, its status otherwise, as the web app reads it", () => {
  expect(handRowState({ status: "working", jobState: "at_work" })).toBe(
    "working",
  );
  expect(
    handRowState({ status: "needs_input", jobState: "waiting_for_you" }),
  ).toBe("needs");
  expect(handRowState({ status: "ready_for_review" })).toBe("done");
  expect(handRowState({ status: "failed", stoppedAt: AT })).toBe("stopped");
  expect(handRowState({ status: "failed" })).toBe("failed");
  // OpenBot stopped it short: a reply carries it on, as the web app reads it, and it says Stopped.
  expect(handRowState({ status: "stopped" })).toBe("stopped_short");
  expect(handRowOf({ ...TASK, status: "stopped" }, botOf).said).toBe(
    "General Assistant · Stopped",
  );
  expect(handRowOf({ ...TASK, status: "needs_input" }, botOf).said).toBe(
    "General Assistant · Needs your input",
  );
  // Taken over by the person (staging, 2 Jan 2027: the phone's row read "Working").
  expect(
    handRowOf({ ...TASK, status: "working", jobState: "held" }, botOf).said,
  ).toBe("General Assistant · You took over");
});
