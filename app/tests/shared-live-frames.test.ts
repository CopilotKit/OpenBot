import { describe, expect, test } from "bun:test";
import {
  deliverSharedLive,
  onSharedLive,
  parseSharedLive,
  type SharedLiveFrame,
} from "@/lib/live/shared-live";

const wire = (frame: object) =>
  JSON.stringify({
    conversationId: "channel_1",
    organizationId: "default",
    ...frame,
  });

describe("shared conversation frames on the events socket", () => {
  test("a turn frame is read with its run", () => {
    expect(
      parseSharedLive(
        wire({
          turn: {
            messageId: "m1:bot",
            botId: "bot",
            status: "running",
            runId: "r1",
          },
        }),
        "default",
      ),
    ).toEqual({
      kind: "turn",
      conversationId: "channel_1",
      messageId: "m1:bot",
      botId: "bot",
      status: "running",
      runId: "r1",
    });
    // Queued has no run yet.
    expect(
      parseSharedLive(
        wire({ turn: { messageId: "m1:bot", botId: "bot", status: "queued" } }),
        "default",
      ),
    ).toMatchObject({ kind: "turn", runId: null });
  });

  test("a presence frame carries the whole list", () => {
    expect(
      parseSharedLive(
        wire({
          present: [
            { personId: "u1", name: "Ada" },
            { personId: "u2", name: "Grace" },
          ],
        }),
        "default",
      ),
    ).toEqual({
      kind: "presence",
      conversationId: "channel_1",
      present: [
        { personId: "u1", name: "Ada" },
        { personId: "u2", name: "Grace" },
      ],
    });
    // An empty list is a list: everybody left.
    expect(parseSharedLive(wire({ present: [] }), "default")).toMatchObject({
      kind: "presence",
      present: [],
    });
  });

  test("a typing frame names who", () => {
    expect(
      parseSharedLive(
        wire({ typing: { personId: "u2", name: "Grace" } }),
        "default",
      ),
    ).toEqual({
      kind: "typing",
      conversationId: "channel_1",
      personId: "u2",
      name: "Grace",
    });
  });

  test("a conversation activity frame is not taken for one of these", () => {
    expect(
      parseSharedLive(
        JSON.stringify({ channelId: "channel_1", turn: {}, status: "running" }),
        "default",
      ),
    ).toBeNull();
    expect(parseSharedLive("not json", "default")).toBeNull();
    expect(
      parseSharedLive(wire({ turn: { botId: "b" } }), "default"),
    ).toBeNull();
    expect(
      parseSharedLive(wire({ present: [{ personId: 1 }] }), "default"),
    ).toBeNull();
    // Another organization's frame is not this tab's.
    expect(
      parseSharedLive(wire({ typing: { personId: "u", name: "n" } }), "other"),
    ).toBeNull();
  });

  test("a listener hears only its conversation", () => {
    const heard: SharedLiveFrame[] = [];
    const stop = onSharedLive("channel_1", (frame) => heard.push(frame));
    const typing = (conversationId: string): SharedLiveFrame => ({
      kind: "typing",
      conversationId,
      personId: "u",
      name: "n",
    });
    deliverSharedLive(typing("channel_2"));
    deliverSharedLive(typing("channel_1"));
    stop();
    deliverSharedLive(typing("channel_1"));
    expect(heard).toEqual([typing("channel_1")]);
  });
});
