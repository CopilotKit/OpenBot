import { describe, expect, test } from "bun:test";
import type { WorkEntry } from "@/lib/main-chat/shown-work";
import {
  type Divider,
  dividerRow,
  nextDivider,
} from "@/lib/main-chat/unread-divider";
import { workTagOf } from "@/lib/main-chat/work-tags";

/**
 * The unread line in a Bot's main chat: where it goes when the person comes back, when something
 * arrives while they read further up, and that it holds until they send. Acknowledgements and
 * progress never count as unread.
 */

function message(
  id: string,
  from: "person" | "bot",
  work?: Record<string, unknown>,
): WorkEntry {
  return { id, from, tag: workTagOf(work ? { work } : {}) };
}

const chat: WorkEntry[] = [
  message("ask", "person"),
  message("ack", "bot", { kind: "acknowledgement", taskId: "prs" }),
  message("step", "bot", { kind: "progress", taskId: "prs" }),
  message("found", "bot", { kind: "result", taskId: "prs" }),
  message("more", "bot"),
];

describe("the unread line in the main chat", () => {
  test("coming back, it sits above the first message that needs reading, past acks and progress", () => {
    expect(
      nextDivider(null, { type: "opened", entries: chat, readThrough: "ask" }),
    ).toEqual({ at: "found", label: "since-you-left" });
  });

  test("nothing new that needs reading, or no read position, draws no line", () => {
    const quiet = chat.slice(0, 3);
    expect(
      nextDivider(null, { type: "opened", entries: quiet, readThrough: "ask" }),
    ).toBeNull();
    expect(
      nextDivider(null, { type: "opened", entries: chat, readThrough: null }),
    ).toBeNull();
    expect(
      nextDivider(null, {
        type: "opened",
        entries: chat,
        readThrough: "gone",
      }),
    ).toBeNull();
  });

  test("a question already waiting in the dock is not unread in the transcript", () => {
    const asked = [
      message("ask", "person"),
      message("q", "bot", {
        kind: "request",
        taskId: "prs",
        requestId: "req-1",
      }),
    ];
    expect(
      nextDivider(null, {
        type: "opened",
        entries: asked,
        readThrough: "ask",
        inDock: (id) => id === "req-1",
      }),
    ).toBeNull();
  });

  test("arriving while the person reads further up says New messages; at the end it draws nothing", () => {
    const event = {
      type: "arrived" as const,
      entries: chat,
      arrived: ["step", "found"],
    };
    expect(nextDivider(null, { ...event, atEnd: false })).toEqual({
      at: "found",
      label: "new-messages",
    });
    expect(nextDivider(null, { ...event, atEnd: true })).toBeNull();
    // Only progress arrived: nothing to mark.
    expect(
      nextDivider(null, {
        type: "arrived",
        entries: chat,
        arrived: ["step"],
        atEnd: false,
      }),
    ).toBeNull();
  });

  test("it holds where it is through more arrivals until the person sends", () => {
    let line: Divider | null = nextDivider(null, {
      type: "opened",
      entries: chat,
      readThrough: "ask",
    });
    line = nextDivider(line, {
      type: "arrived",
      entries: [...chat, message("later", "bot")],
      arrived: ["later"],
      atEnd: true,
    });
    expect(line).toEqual({ at: "found", label: "since-you-left" });
    expect(nextDivider(line, { type: "sent" })).toBeNull();
  });

  test("above a hidden message, it is drawn above the next one shown", () => {
    const order = chat.map((entry) => entry.id);
    const shown = (id: string) => id !== "found";
    expect(
      dividerRow({ at: "found", label: "new-messages" }, order, shown),
    ).toBe("more");
    expect(
      dividerRow({ at: "more", label: "new-messages" }, order, () => false),
    ).toBeNull();
  });
});
