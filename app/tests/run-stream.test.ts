import { describe, expect, test } from "bun:test";
import type { AgUiFrameEvent } from "@/lib/live/run-reply";
import {
  followRun,
  type LiveChannel,
  type LivePush,
  type LiveSocket,
  type SocketFactory,
} from "@/lib/live/run-stream";

/** A fake gateway: records what was asked for and lets a test push frames and outcomes. */
function fakeGateway() {
  const seen = {
    url: "",
    params: {} as Record<string, string>,
    topic: "",
    joinPayload: {} as object,
    connected: 0,
    disconnected: 0,
    left: 0,
  };
  const handlers = new Map<string, (payload: unknown) => void>();
  const socketHandlers: {
    close?: (event?: { code?: number }) => void;
    error?: () => void;
  } = {};
  const channelHandlers: {
    close?: () => void;
    error?: (reason?: unknown) => void;
  } = {};
  const joinOutcome: {
    ok?: (r?: unknown) => void;
    error?: (r?: unknown) => void;
  } = {};
  const push: LivePush = {
    receive(status, callback) {
      if (status === "ok") joinOutcome.ok = callback;
      if (status === "error") joinOutcome.error = callback;
      return push;
    },
  };
  const channel: LiveChannel = {
    join: () => push,
    leave: () => {
      seen.left += 1;
    },
    on: (event, callback) => {
      handlers.set(event, callback);
      return handlers.size;
    },
    onClose: (callback) => {
      channelHandlers.close = callback;
    },
    onError: (callback) => {
      channelHandlers.error = callback;
    },
  };
  const socket: LiveSocket = {
    connect: () => {
      seen.connected += 1;
    },
    disconnect: () => {
      seen.disconnected += 1;
    },
    channel: (topic, payload) => {
      seen.topic = topic;
      seen.joinPayload = payload;
      return channel;
    },
    onClose: (callback) => {
      socketHandlers.close = callback;
    },
    onError: (callback) => {
      socketHandlers.error = callback;
    },
  };
  const transport: SocketFactory = (url, params) => {
    seen.url = url;
    seen.params = params;
    return socket;
  };
  return {
    seen,
    transport,
    joined: () => joinOutcome.ok?.({}),
    refused: () => joinOutcome.error?.({ reason: "unauthorized" }),
    event: (event: AgUiFrameEvent) => handlers.get("ag_ui_event")?.(event),
    close: (event?: { code?: number }) => socketHandlers.close?.(event),
    error: () => socketHandlers.error?.(),
    channelClose: () => channelHandlers.close?.(),
    channelError: (reason?: unknown) => channelHandlers.error?.(reason),
    push: (name: string) => handlers.get(name)?.({}),
  };
}

function follow(gateway: ReturnType<typeof fakeGateway>) {
  const events: AgUiFrameEvent[] = [];
  const ends: string[] = [];
  const leave = followRun({
    clientUrl: "wss://gateway.example/client",
    joinToken: "tok",
    topic: "thread:t1",
    runId: "r1",
    lastEventId: "e7",
    onEvent: (event) => events.push(event),
    onEnd: (why) => ends.push(why),
    transport: gateway.transport,
  });
  return { events, ends, leave };
}

describe("following one run on the gateway", () => {
  test("it joins the run only, from the last event it drew", () => {
    const gateway = fakeGateway();
    follow(gateway);
    expect(gateway.seen.url).toBe("wss://gateway.example/client");
    expect(gateway.seen.params).toEqual({ join_token: "tok" });
    expect(gateway.seen.connected).toBe(1);
    expect(gateway.seen.topic).toBe("thread:t1");
    expect(gateway.seen.joinPayload).toEqual({
      stream_mode: "run",
      run_id: "r1",
      last_seen_event_id: "e7",
    });
  });

  test("each event reaches onEvent", () => {
    const gateway = fakeGateway();
    const { events } = follow(gateway);
    gateway.joined();
    gateway.event({ type: "TEXT_MESSAGE_CONTENT", delta: "a" });
    gateway.event({ type: "TEXT_MESSAGE_CONTENT", delta: "b" });
    expect(events.map((event) => event.delta)).toEqual(["a", "b"]);
  });

  test("the run's end is said once", () => {
    const gateway = fakeGateway();
    const { ends } = follow(gateway);
    gateway.joined();
    gateway.event({ type: "RUN_FINISHED" });
    // Leaving after the end closes the socket: that is not a second end.
    gateway.close();
    gateway.event({ type: "RUN_ERROR" });
    expect(ends).toEqual(["finished"]);
    expect(gateway.seen.disconnected).toBe(1);
  });

  test("a socket that drops is said as closed", () => {
    const gateway = fakeGateway();
    const { ends } = follow(gateway);
    gateway.joined();
    gateway.error();
    gateway.close();
    expect(ends).toEqual(["closed"]);
  });

  test("a channel the gateway errors or closes is said as closed, so phoenix does not join it again by itself", () => {
    for (const drop of ["channelError", "channelClose"] as const) {
      const gateway = fakeGateway();
      const { ends } = follow(gateway);
      gateway.joined();
      gateway[drop]();
      expect(ends).toEqual(["closed"]);
      expect(gateway.seen.disconnected).toBe(1);
    }
  });

  test("the gateway giving up on the run (expired, replay_failed) is said as closed", () => {
    for (const name of ["expired", "replay_failed"]) {
      const gateway = fakeGateway();
      const { ends } = follow(gateway);
      gateway.joined();
      gateway.push(name);
      expect(ends).toEqual(["closed"]);
      expect(gateway.seen.disconnected).toBe(1);
    }
  });

  /*
   * Taken out of the conversation while its reply streams, the server closes the socket with 4404
   * (CONVERSATION_NOT_FOUND). phoenix.js errors the channel first, for the socket's own drop, then
   * tells the close with its code: that is the end, said as gone, so nothing joins again.
   */
  test("the server's 4404 close is said as gone, not as a drop to rejoin", () => {
    const gateway = fakeGateway();
    const { ends } = follow(gateway);
    gateway.joined();
    gateway.channelError({ source: "transport", reason: "connection_closed" });
    gateway.close({ code: 4404 });
    expect(ends).toEqual(["gone"]);
    expect(gateway.seen.disconnected).toBe(1);
  });

  test("any other close is still a drop, said as closed", () => {
    const gateway = fakeGateway();
    const { ends } = follow(gateway);
    gateway.joined();
    gateway.channelError({ source: "transport", reason: "connection_closed" });
    gateway.close({ code: 1006 });
    expect(ends).toEqual(["closed"]);
  });

  test("a refused join is said as refused", () => {
    const gateway = fakeGateway();
    const { ends } = follow(gateway);
    gateway.refused();
    expect(ends).toEqual(["refused"]);
    expect(gateway.seen.disconnected).toBe(1);
  });

  test("leaving disconnects", () => {
    const gateway = fakeGateway();
    const { ends, leave } = follow(gateway);
    gateway.joined();
    leave();
    gateway.close();
    expect(gateway.seen.left).toBe(1);
    expect(gateway.seen.disconnected).toBe(1);
    // Whoever left knows: nothing is said to them.
    expect(ends).toEqual([]);
  });
});
