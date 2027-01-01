import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { CONVERSATION_STATES } from "@openbot/shared/conversation-state";
import { cleanup, render } from "@testing-library/react";
import { ConversationStateLine } from "@/components/channels/conversation-state";

/*
 * A CONVERSATION'S STATE ON ITS ROW (listConversations `state`), as the design draws a Bot's Activity:
 * "Working · 10:48 AM". FOUND ON STAGING (1.5): the rows said only a time, so a finished run could not
 * be told from one waiting on the person. The server decides the state; the row says it in the
 * design's words, and says only the time where the server says none or a word this app doesn't know.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:53115/" });
});

afterAll(async () => {
  cleanup();
  await GlobalRegistrator.unregister();
});

function drawn(state: unknown, when: string | null) {
  const { container } = render(
    <ConversationStateLine state={state} when={when} />,
  );
  const line = container.firstElementChild as HTMLElement | null;
  const said = {
    state: line?.dataset.conversationState ?? null,
    text: line?.textContent ?? null,
  };
  cleanup();
  return said;
}

function decided(state: unknown, decision: unknown) {
  const { container } = render(
    <ConversationStateLine decision={decision} state={state} when="10:18 AM" />,
  );
  const line = container.firstElementChild as HTMLElement | null;
  const said = {
    decision: line?.dataset.conversationDecision ?? null,
    text: line?.textContent ?? null,
  };
  cleanup();
  return said;
}

test("how the person answered the newest approval (listConversations `decision`) stands in the state's place once nothing is live", () => {
  expect(decided("done", "approved")).toEqual({
    decision: "approved",
    text: "Approved · 10:18 AM",
  });
  expect(decided("idle", "declined")).toEqual({
    decision: "declined",
    text: "Declined · 10:18 AM",
  });
  // What is live now is never hidden: a wait on the person, or a Bot at work.
  for (const state of ["approval", "input", "working"])
    expect(decided(state, "approved").decision).toBeNull();
  // A decision this app doesn't know, or none, leaves the state's word.
  expect(decided("done", "escalated")).toEqual({
    decision: null,
    text: "Done · 10:18 AM",
  });
  expect(decided("done", undefined).text).toBe("Done · 10:18 AM");
});

test("each state the server says reads in the design's words, before the row's time", () => {
  expect(CONVERSATION_STATES.map((state) => drawn(state, "10:48 AM"))).toEqual([
    { state: "approval", text: "Approval · 10:48 AM" },
    { state: "input", text: "Needs input · 10:48 AM" },
    { state: "working", text: "Working · 10:48 AM" },
    { state: "done", text: "Done · 10:48 AM" },
    { state: "idle", text: "Idle · 10:48 AM" },
  ]);
});

test("no state said, or one this app doesn't know, draws the time alone; no time, the state alone; neither, nothing", () => {
  expect(drawn(undefined, "Yesterday")).toEqual({
    state: null,
    text: "Yesterday",
  });
  expect(drawn("thinking", "Yesterday")).toEqual({
    state: null,
    text: "Yesterday",
  });
  expect(drawn("done", null)).toEqual({ state: "done", text: "Done" });
  expect(drawn(undefined, null)).toEqual({ state: null, text: null });
});
