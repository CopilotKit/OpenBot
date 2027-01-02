/**
 * Following one Bot's run in a shared conversation, on the phone and in the web app, held to each other: the same
 * gateway script is played to both, and each must hand on the same events and end the same way, once.
 *
 * The web app speaks to the gateway through phoenix.js (its `transport` seam stands in for the socket here); the phone
 * speaks Phoenix Channels v2 frames on its own WebSocket (`open` stands in for it). Each script is said once, in the
 * gateway's terms, and each side's stand-in turns it into what that side's socket would see.
 *
 * Not held here, because neither side can be driven to it without a clock: the web app ends a join the gateway never
 * answers after ten seconds (`closed`); the phone has no such limit (see the phonecopies report).
 */
import { describe, expect, test } from "bun:test";
import type { AgUiFrameEvent } from "../../app/src/lib/live/run-reply";
import {
  CONVERSATION_GONE_CLOSE_CODE,
  followRun as webFollowRun,
  type LiveChannel,
  type LivePush,
  type LiveSocket,
} from "../../app/src/lib/live/run-stream";
import {
  CLOSED_AS_GONE,
  followRun as phoneFollowRun,
  type RunSocket,
} from "../src/shared-conversation/run-follow";

const TOPIC = "thread:t-1";
const RUN = "run_1";
const CLIENT_URL = "wss://gateway.example.com/client";

/** What the gateway does, in its own terms. */
type Step =
  | { kind: "event"; payload: unknown }
  | { kind: "joinRefused" }
  | { kind: "pushed"; name: "expired" | "replay_failed" }
  | { kind: "channelError" }
  | { kind: "channelClose" }
  | { kind: "socketClose"; code: number }
  | { kind: "socketError" }
  | { kind: "leave" };

type Seen = { events: unknown[]; ends: string[]; join: unknown };

/** The web app's follower, played the script through its transport seam. */
function webPlays(script: readonly Step[]): Seen {
  const handlers = new Map<string, (payload: unknown) => void>();
  const on: {
    socketClose?: (event?: { code?: number }) => void;
    socketError?: () => void;
    channelClose?: () => void;
    channelError?: (reason?: unknown) => void;
    refused?: () => void;
  } = {};
  let join: unknown;
  const push: LivePush = {
    receive(status, callback) {
      if (status === "error") on.refused = () => callback({ reason: "denied" });
      return push;
    },
  };
  const channel: LiveChannel = {
    join: () => push,
    leave: () => {},
    on: (event, callback) => {
      handlers.set(event, callback);
      return handlers.size;
    },
    onClose: (callback) => {
      on.channelClose = callback;
    },
    onError: (callback) => {
      on.channelError = callback;
    },
  };
  const socket: LiveSocket = {
    connect: () => {},
    disconnect: () => {},
    channel: (topic, payload) => {
      join = { topic, payload };
      return channel;
    },
    onClose: (callback) => {
      on.socketClose = callback;
    },
    onError: (callback) => {
      on.socketError = callback;
    },
  };
  const seen: Seen = { events: [], ends: [], join: undefined };
  const leave = webFollowRun({
    clientUrl: CLIENT_URL,
    joinToken: "jt",
    topic: TOPIC,
    runId: RUN,
    lastEventId: null,
    onEvent: (event: AgUiFrameEvent) => seen.events.push(event),
    onEnd: (why) => seen.ends.push(why),
    transport: () => socket,
  });
  seen.join = join;
  for (const step of script) {
    if (step.kind === "event") handlers.get("ag_ui_event")?.(step.payload);
    if (step.kind === "joinRefused") on.refused?.();
    if (step.kind === "pushed") handlers.get(step.name)?.({});
    if (step.kind === "channelError") on.channelError?.({ reason: "crashed" });
    if (step.kind === "channelClose") on.channelClose?.();
    // phoenix.js errors the channel as its socket's own drop first, then tells the socket's callbacks.
    if (step.kind === "socketClose") {
      on.channelError?.({ source: "transport" });
      on.socketClose?.({ code: step.code });
    }
    if (step.kind === "socketError") {
      on.channelError?.({ source: "transport" });
      on.socketError?.();
    }
    if (step.kind === "leave") leave();
  }
  return seen;
}

/** The phone's follower, played the same script as Phoenix v2 frames on its own socket. */
async function phonePlays(script: readonly Step[]): Promise<Seen> {
  const sent: string[] = [];
  const held: { socket?: RunSocket } = {};
  const seen: Seen = { events: [], ends: [], join: undefined };
  const leave = phoneFollowRun(
    {
      token: {
        joinToken: "jt",
        expiresAt: "2026-12-01T10:00:00.000Z",
        threadId: "t-1",
        runId: RUN,
        realtime: { clientUrl: CLIENT_URL, topic: TOPIC },
      },
      runId: RUN,
      onEvent: (event) => seen.events.push(event),
      onEnd: (why) => seen.ends.push(why),
    },
    {
      open: () => {
        const socket: RunSocket = {
          send: (data) => sent.push(data),
          close: () => {},
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
        };
        held.socket = socket;
        return socket;
      },
      accessToken: async () => null,
      clientHeaders: () => ({}),
      server: "https://api.example.com",
    },
  );
  // The socket is opened once the sign-in is read.
  while (!held.socket) await Promise.resolve();
  const opened = held.socket;
  opened.onopen?.();
  const joinFrame = JSON.parse(sent[0] ?? "null") as unknown[] | null;
  seen.join = { topic: joinFrame?.[2], payload: joinFrame?.[4] };
  const frame = (event: string, payload: unknown) =>
    opened.onmessage?.({
      data: JSON.stringify(["1", "2", TOPIC, event, payload]),
    });
  for (const step of script) {
    if (step.kind === "event") frame("ag_ui_event", step.payload);
    if (step.kind === "joinRefused")
      frame("phx_reply", { status: "error", response: { reason: "denied" } });
    if (step.kind === "pushed") frame(step.name, {});
    if (step.kind === "channelError") frame("phx_error", {});
    if (step.kind === "channelClose") frame("phx_close", {});
    if (step.kind === "socketClose") opened.onclose?.({ code: step.code });
    if (step.kind === "socketError") opened.onerror?.();
    if (step.kind === "leave") leave();
  }
  return seen;
}

const text = (delta: string) => ({
  kind: "event" as const,
  payload: { type: "TEXT_MESSAGE_CONTENT", delta },
});

const SCRIPTS: Record<string, Step[]> = {
  "the run finishes, and nothing after counts": [
    text("Here is "),
    text("the plan."),
    { kind: "event", payload: { type: "RUN_FINISHED" } },
    text("late"),
    { kind: "socketClose", code: 1000 },
  ],
  "the run fails": [
    text("Partly"),
    { kind: "event", payload: { type: "RUN_ERROR", message: "Stopped." } },
  ],
  "the join is refused": [{ kind: "joinRefused" }, text("never")],
  "the person is taken out mid-reply": [
    text("Half"),
    { kind: "socketClose", code: 4404 },
  ],
  "the socket drops": [text("Half"), { kind: "socketClose", code: 1006 }],
  "the socket errors": [{ kind: "socketError" }],
  "the run's token expires": [{ kind: "pushed", name: "expired" }],
  "the replay fails": [{ kind: "pushed", name: "replay_failed" }],
  "the channel errors": [{ kind: "channelError" }],
  "the channel closes": [{ kind: "channelClose" }],
  "the person leaves first": [
    text("Half"),
    { kind: "leave" },
    text("after"),
    { kind: "event", payload: { type: "RUN_FINISHED" } },
    { kind: "socketClose", code: 1000 },
  ],
  "an empty payload": [
    { kind: "event", payload: null },
    { kind: "event", payload: { type: "RUN_FINISHED" } },
  ],
};

describe("following a Bot's run", () => {
  test("the close code for a person taken out is the web app's", () => {
    expect(CLOSED_AS_GONE).toBe(CONVERSATION_GONE_CLOSE_CODE);
  });

  for (const [name, script] of Object.entries(SCRIPTS))
    test(`${name}: the phone hands on and ends as the web app does`, async () => {
      expect(await phonePlays(script)).toEqual(webPlays(script));
    });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing("an event with no type is handed on, as the web app hands it on", async () => {
    const script: Step[] = [{ kind: "event", payload: { delta: "no type" } }];
    expect(await phonePlays(script)).toEqual(webPlays(script));
  });
});
