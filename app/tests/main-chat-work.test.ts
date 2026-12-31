import { describe, expect, test } from "bun:test";
import {
  type ShownWork,
  shownWork,
  type WorkEntry,
} from "@/lib/main-chat/shown-work";
import { workFromEvent, workTagOf } from "@/lib/main-chat/work-tags";

/**
 * A Bot's main chat shows each piece of work once (`shownWork`). The conversations here are the
 * handoff's own main-chat stories, tagged as the server tags them (`ConversationMessage.work`): the
 * person asks, the Bot acknowledges and starts a subthread, reports progress, asks, is answered,
 * reports back. Each case says what the person sees, by message id, never by wording.
 */

/** A message as history gives it: its id, who sent it, and the server's `work`. */
function message(
  id: string,
  from: "person" | "bot",
  work?: Record<string, unknown>,
): WorkEntry {
  return { id, from, tag: workTagOf(work ? { id, work } : { id }) };
}

function view(
  entries: WorkEntry[],
  open: string[],
  answered: string[] = [],
): Record<string, Partial<ShownWork> | "hidden"> {
  const shown = shownWork(
    entries,
    (job) => open.includes(job),
    (request) => answered.includes(request),
  );
  const out: Record<string, Partial<ShownWork> | "hidden"> = {};
  for (const [id, work] of shown) {
    if (work.hidden) out[id] = "hidden";
    else {
      const parts: Partial<ShownWork> = {};
      if (work.live.length) parts.live = work.live;
      if (work.cited.length) parts.cited = work.cited;
      if (work.historic) parts.historic = true;
      if (work.controls) parts.controls = true;
      out[id] = parts;
    }
  }
  return out;
}

const ack = (taskId: string) => ({ kind: "acknowledgement", taskId });
const progress = (taskId: string) => ({ kind: "progress", taskId });
const result = (taskId: string) => ({ kind: "result", taskId });
const request = (taskId: string, requestId?: string) => ({
  kind: "request",
  taskId,
  ...(requestId ? { requestId } : {}),
});

describe("each piece of work shows once in the main chat", () => {
  test("only the latest mention of open work is a live link", () => {
    const chat = [
      message("ask", "person"),
      message("ack", "bot", ack("prs")),
      message("step", "bot", progress("prs")),
    ];
    expect(view(chat, ["prs"])).toEqual({
      ask: {},
      // The acknowledgement keeps its words; the link moved on to the newer mention.
      ack: {},
      step: { live: ["prs"] },
    });
  });

  test("a stale progress line is hidden once a newer word on the same job arrives", () => {
    const chat = [
      message("ack", "bot", ack("prs")),
      message("step-1", "bot", progress("prs")),
      message("step-2", "bot", progress("prs")),
      message("done", "bot", result("prs")),
    ];
    expect(view(chat, [])).toEqual({
      ack: {},
      "step-1": "hidden",
      "step-2": "hidden",
      // A result is a source, never a live link.
      done: { cited: ["prs"] },
    });
  });

  test("progress on one job is untouched by news on another", () => {
    const chat = [
      message("signup", "bot", progress("signup")),
      message("billing", "bot", progress("billing")),
    ];
    expect(view(chat, ["signup", "billing"])).toEqual({
      signup: { live: ["signup"] },
      billing: { live: ["billing"] },
    });
  });

  test("a superseded question nobody answered is hidden", () => {
    const chat = [
      message("q", "bot", request("prs", "req-1")),
      message("step", "bot", progress("prs")),
    ];
    expect(view(chat, ["prs"])).toEqual({
      q: "hidden",
      step: { live: ["prs"] },
    });
  });

  test("an answered question stays as history", () => {
    const chat = [
      message("q", "bot", request("prs", "req-1")),
      message("step", "bot", progress("prs")),
    ];
    expect(view(chat, ["prs"], ["req-1"]).q).toEqual({
      cited: ["prs"],
      historic: true,
    });
  });

  test("a scoped reply keeps its question in view, but never decides it", () => {
    const superseded = [
      message("q", "bot", request("prs", "req-1")),
      message("reply", "person", { requestId: "req-1" }),
      message("step", "bot", progress("prs")),
    ];
    expect(view(superseded, ["prs"])).toEqual({
      q: { cited: ["prs"], historic: true },
      reply: {},
      step: { live: ["prs"] },
    });

    // Still the latest word on the job, and still undecided: its controls stay.
    const stillOpen = [
      message("q", "bot", request("prs", "req-1")),
      message("reply", "person", { requestId: "req-1" }),
    ];
    expect(view(stillOpen, ["prs"]).q).toEqual({
      live: ["prs"],
      controls: true,
    });
  });

  test("the current question carries the live link and its controls while the job waits", () => {
    const chat = [
      message("ack", "bot", ack("prs")),
      message("q", "bot", request("prs", "req-1")),
    ];
    expect(view(chat, ["prs"])).toEqual({
      ack: {},
      q: { live: ["prs"], controls: true },
    });
  });

  test("a question answered elsewhere keeps no controls even while it is the latest mention", () => {
    const chat = [message("q", "bot", request("prs", "req-1"))];
    expect(view(chat, ["prs"], ["req-1"]).q).toEqual({
      live: ["prs"],
      historic: true,
    });
  });

  test("a superseded question with no request id stays, as history: its answer can't be known", () => {
    const chat = [
      message("q", "bot", request("prs")),
      message("step", "bot", progress("prs")),
    ];
    expect(view(chat, ["prs"]).q).toEqual({ cited: ["prs"], historic: true });
  });

  test("work taken over by the person is no longer open: its mention is a citation, not a link", () => {
    const chat = [message("q", "bot", request("prs", "req-1"))];
    expect(view(chat, []).q).toEqual({ cited: ["prs"] });
  });

  test("one combined report of several jobs from one ask cites them all, once", () => {
    const chat = [
      message("ask", "person"),
      message("ack-drop", "bot", ack("drop")),
      message("ack-pipeline", "bot", ack("pipeline")),
      message("both", "bot", {
        kind: "result",
        taskIds: ["drop", "pipeline"],
      }),
    ];
    expect(view(chat, [])).toEqual({
      ask: {},
      "ack-drop": {},
      "ack-pipeline": {},
      both: { cited: ["drop", "pipeline"] },
    });
  });

  test("anything untagged is always shown, and an unknown or malformed tag is read as none", () => {
    const chat = [
      message("hello", "bot"),
      message("later", "bot", { kind: "summary", taskId: "prs" }),
      { id: "odd", from: "bot", tag: workTagOf({ work: { kind: 7 } }) },
      message("you", "person"),
    ] satisfies WorkEntry[];
    expect(view(chat, ["prs"])).toEqual({
      hello: {},
      later: {},
      odd: {},
      you: {},
    });
  });

  test("a live message's tag arrives in the openbot.message-work event", () => {
    expect(
      workFromEvent("openbot.message-work", {
        messageId: "m1",
        kind: "progress",
        taskId: "prs",
        conversationId: "sub-1",
      }),
    ).toEqual({
      messageId: "m1",
      tag: { kind: "progress", jobIds: ["prs"], subthreadId: "sub-1" },
    });
    expect(workFromEvent("other", { messageId: "m1" })).toBeNull();
    expect(
      workFromEvent("openbot.message-work", { kind: "progress" }),
    ).toBeNull();
  });
});
