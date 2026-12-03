import { describe, expect, test } from "bun:test";
import {
  applyRunEvent,
  EMPTY_REPLY,
  type RunReply,
} from "@/lib/live/run-reply";

const drawn = (...events: Parameters<typeof applyRunEvent>[1][]): RunReply =>
  events.reduce(applyRunEvent, EMPTY_REPLY);

describe("one run's reply, drawn from its events", () => {
  test("words arrive in order and make the reply", () => {
    const reply = drawn(
      { type: "TEXT_MESSAGE_START", messageId: "m1" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "Every " },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "morning" },
    );
    expect(reply.text).toBe("Every morning");
    expect(reply.ended).toBeNull();
  });

  test("a tool call is a step until it ends", () => {
    const started = drawn({
      type: "TOOL_CALL_START",
      toolCallId: "t1",
      toolCallName: "search",
    });
    expect(started.steps).toEqual([{ id: "t1", name: "search", done: false }]);
    const ended = applyRunEvent(started, {
      type: "TOOL_CALL_END",
      toolCallId: "t1",
    });
    expect(ended.steps).toEqual([{ id: "t1", name: "search", done: true }]);
    const second = drawn(
      { type: "TOOL_CALL_START", toolCallId: "t2", toolCallName: "read" },
      { type: "TOOL_CALL_RESULT", toolCallId: "t2", content: "ok" },
    );
    expect(second.steps).toEqual([{ id: "t2", name: "read", done: true }]);
  });

  test("an event already drawn is dropped", () => {
    const event = {
      type: "TEXT_MESSAGE_CONTENT",
      delta: "Hello",
      metadata: { cpki_event_id: "e1" },
    };
    const reply = drawn(event, event);
    expect(reply.text).toBe("Hello");
    expect(reply.lastEventId).toBe("e1");
    expect(reply.seen.has("e1")).toBe(true);
  });

  test("a run that errors says so", () => {
    expect(drawn({ type: "RUN_ERROR", message: "boom" }).ended).toBe("failed");
    expect(drawn({ type: "RUN_FINISHED" }).ended).toBe("finished");
  });

  test("events of other kinds change nothing", () => {
    const reply = drawn(
      { type: "STATE_SNAPSHOT", snapshot: {} },
      { type: "RUN_STARTED", runId: "r1" },
      { type: "CUSTOM", name: "x" },
    );
    expect(reply.text).toBe("");
    expect(reply.steps).toEqual([]);
    expect(reply.ended).toBeNull();
  });
});
