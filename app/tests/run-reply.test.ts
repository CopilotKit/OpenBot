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
    expect(started.steps).toEqual([
      { id: "t1", name: "search", done: false, arguments: "" },
    ]);
    const ended = applyRunEvent(started, {
      type: "TOOL_CALL_END",
      toolCallId: "t1",
    });
    expect(ended.steps).toEqual([
      { id: "t1", name: "search", done: true, arguments: "" },
    ]);
    const second = drawn(
      { type: "TOOL_CALL_START", toolCallId: "t2", toolCallName: "read" },
      { type: "TOOL_CALL_RESULT", toolCallId: "t2", content: "ok" },
    );
    expect(second.steps).toEqual([
      { id: "t2", name: "read", done: true, arguments: "", result: "ok" },
    ]);
  });

  /*
   * A shared line draws each call as a conversation of one does, so it needs what the call was given
   * and what it answered, not only its name: a chart drawn from "{}" is "There is no data to chart".
   */
  test("a call's arguments are joined as they stream, and its answer is kept", () => {
    const reply = drawn(
      {
        type: "TOOL_CALL_START",
        toolCallId: "c1",
        toolCallName: "showBarChart",
        metadata: { cpki_event_id: "e1" },
      },
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: "c1",
        delta: '{"title":"Sales",',
        metadata: { cpki_event_id: "e2" },
      },
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: "c1",
        delta: '"points":[{"label":"North","value":12}]}',
        metadata: { cpki_event_id: "e3" },
      },
      // The same delta again on one connection is drawn once.
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: "c1",
        delta: '"points":[{"label":"North","value":12}]}',
        metadata: { cpki_event_id: "e3" },
      },
      { type: "TOOL_CALL_END", toolCallId: "c1" },
      {
        type: "TOOL_CALL_RESULT",
        toolCallId: "c1",
        content: "It is now on screen for the person.",
      },
    );
    expect(reply.steps).toEqual([
      {
        id: "c1",
        name: "showBarChart",
        done: true,
        arguments: '{"title":"Sales","points":[{"label":"North","value":12}]}',
        result: "It is now on screen for the person.",
      },
    ]);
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
