/**
 * The conversation's socket (api/asyncapi.yaml, threadStream): it joins the topic the join token names, hands on each
 * event once, opens again with a new token after a drop from the last event drawn, and gives up quietly on a server
 * that has no join tokens.
 */
import { beforeEach, expect, test } from "bun:test";
import {
  type LiveDeps,
  socketAddress,
  watchConversation,
} from "../src/live-thread";

class FakeApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

type Sent = unknown[];
class FakeSocket {
  static opened: FakeSocket[] = [];
  sent: Sent[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(
    readonly url: string,
    _protocols: null,
    readonly options: { headers: Record<string, string> },
  ) {
    FakeSocket.opened.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  frame(event: string, payload: unknown, topic = "thread:t1") {
    this.onmessage?.({
      data: JSON.stringify(["1", null, topic, event, payload]),
    });
  }
}

const token = (
  runId: string | null = null,
  lastRun?: { id: string; outcome: string | null; endedAt: string | null },
) => ({
  ...(lastRun ? { lastRun } : {}),
  joinToken: "jt",
  expiresAt: "2026-11-26T10:00:30.000Z",
  threadId: "t1",
  runId,
  realtime: {
    clientUrl: "/api/v2/organizations/o1/realtime",
    topic: "thread:t1",
  },
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  FakeSocket.opened = [];
});

function watch(
  joinToken: () => Promise<ReturnType<typeof token>>,
  more: Partial<LiveDeps> = {},
) {
  const events: [string, boolean][] = [];
  const caught: (string | null)[] = [];
  const failed: [string, string][] = [];
  const watcher = watchConversation(
    "c1",
    {
      onEvent: (event, replayed) => events.push([event.type, replayed]),
      onCaughtUp: (runId) => caught.push(runId),
      onLastRunFailed: (runId, said) => failed.push([runId, said]),
    },
    {
      joinToken: joinToken as never,
      open: (url, headers) => new FakeSocket(url, null, { headers }),
      accessToken: async () => "access",
      clientHeaders: () => ({ "OpenBot-Client": "mobile/test" }),
      server: "https://api.example.test",
      inFront: () => true,
      onInFront: () => () => {},
      ...more,
    },
  );
  return { events, caught, failed, watcher };
}

test("the socket is the token's address on this server, with the token, and the access token on the upgrade", () => {
  expect(socketAddress(token(), "https://api.example.test")).toEqual({
    url: "wss://api.example.test/api/v2/organizations/o1/realtime/websocket?join_token=jt&vsn=2.0.0",
    ours: true,
  });
  expect(
    socketAddress(
      {
        ...token(),
        realtime: {
          clientUrl: "wss://gateway.test/client/",
          topic: "thread:t1",
        },
      },
      "https://api.example.test",
    ),
  ).toEqual({
    url: "wss://gateway.test/client/websocket?join_token=jt&vsn=2.0.0",
    ours: false,
  });
});

test("it joins the token's topic, and hands on replayed and live events once each", async () => {
  const { events, caught, watcher } = watch(async () => token("r1"));
  await tick();
  await tick();
  const [socket] = FakeSocket.opened;
  expect(socket.options.headers.Authorization).toBe("Bearer access");
  socket.onopen?.();
  expect(socket.sent[0]).toEqual(["1", "1", "thread:t1", "phx_join", {}]);
  const event = (type: string, id: string) => ({
    type,
    metadata: { cpki_event_id: id },
  });
  socket.frame("ag_ui_event", event("RUN_STARTED", "e1"));
  socket.frame("ag_ui_event", event("RUN_STARTED", "e1"));
  socket.frame("replay_complete", { thread_id: "t1" });
  socket.frame("ag_ui_event", event("TEXT_MESSAGE_CONTENT", "e2"));
  // Another topic's frame is not this conversation's.
  socket.frame("ag_ui_event", event("RUN_FINISHED", "e3"), "thread:other");
  expect(events).toEqual([
    ["RUN_STARTED", true],
    ["TEXT_MESSAGE_CONTENT", false],
  ]);
  expect(caught).toEqual(["r1"]);
  watcher.stop();
  expect(socket.closed).toBe(true);
});

test("after a drop it opens again with a new token, from the last event drawn", async () => {
  let tokens = 0;
  const { events, watcher } = watch(async () => {
    tokens += 1;
    return token();
  });
  await tick();
  await tick();
  const first = FakeSocket.opened[0];
  first.onopen?.();
  first.frame("ag_ui_event", {
    type: "RUN_STARTED",
    metadata: { cpki_event_id: "e1" },
  });
  first.frame("expired", { reason: "time" });
  expect(first.closed).toBe(true);
  // A drop waits a second before opening again.
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  await tick();
  const second = FakeSocket.opened[1];
  expect(tokens).toBe(2);
  second.onopen?.();
  expect(second.sent[0]).toEqual([
    "2",
    "2",
    "thread:t1",
    "phx_join",
    { last_seen_event_id: "e1" },
  ]);
  second.frame("ag_ui_event", {
    type: "RUN_STARTED",
    metadata: { cpki_event_id: "e1" },
  });
  expect(events).toHaveLength(1);
  watcher.stop();
});

test("a server with no join tokens is given up on, and nothing is opened", async () => {
  let asked = 0;
  const { watcher } = watch(async () => {
    asked += 1;
    throw new FakeApiError("Not found", 404);
  });
  await tick();
  watcher.reconnect();
  await tick();
  expect(FakeSocket.opened).toHaveLength(0);
  expect(asked).toBe(1);
  watcher.stop();
});

test("a conversation no Bot has run in yet opens once a message gives it something to join", async () => {
  let ready = false;
  const { watcher } = watch(async () => {
    if (!ready) throw new FakeApiError("Nothing to join", 409);
    return token();
  });
  await tick();
  expect(FakeSocket.opened).toHaveLength(0);
  ready = true;
  watcher.reconnect();
  await tick();
  await tick();
  expect(FakeSocket.opened).toHaveLength(1);
  watcher.stop();
});

test("a token refused just after a message is sent is asked for again until the run has started", async () => {
  // The run starts a moment after the message is taken: the first asks still find nothing to join.
  let asked = 0;
  const { watcher } = watch(
    async () => {
      asked += 1;
      if (asked < 4) throw new FakeApiError("Nothing to join", 409);
      return token();
    },
    { joinSoonMs: [1, 1, 1, 1] },
  );
  await tick();
  // Opening the conversation asks once, and waits: nothing was sent, so nothing is coming.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(asked).toBe(1);
  expect(FakeSocket.opened).toHaveLength(0);
  watcher.reconnect();
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(asked).toBe(4);
  expect(FakeSocket.opened).toHaveLength(1);
  watcher.stop();
});

/**
 * FOUND ON STAGING (1.5, 351 and 358): a join token asked for before any Bot has run is refused (409), and the
 * refusal is logged as an error. The phone asked on opening every conversation nobody had written in yet, and again
 * just after the first message, before its run began. The run status answers "no run yet" as an ordinary answer.
 */
test("a conversation no Bot has run in yet reads its run status, and asks for no token until a run has begun", async () => {
  let begun = false;
  let reads = 0;
  let refused = 0;
  const { watcher } = watch(
    async () => {
      if (!begun) {
        refused += 1;
        throw new FakeApiError(
          "Nothing to join",
          409,
          "CONVERSATION_NOT_STARTED",
        );
      }
      return token("r1");
    },
    {
      joinSoonMs: [1, 1, 1, 1],
      runStatus: async () => {
        reads += 1;
        if (reads >= 4) begun = true;
        return { runId: begun ? "r1" : null, lastRun: null };
      },
    },
  );
  await tick();
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Opened with nothing sent: read once, and nothing asked for.
  expect(reads).toBe(1);
  expect(FakeSocket.opened).toHaveLength(0);
  watcher.reconnect();
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(FakeSocket.opened).toHaveLength(1);
  expect(refused).toBe(0);
  watcher.stop();
});

test("a server that doesn't serve the run status is asked for the token as before", async () => {
  let asked = 0;
  const { watcher } = watch(
    async () => {
      asked += 1;
      return token();
    },
    {
      runStatus: async () => {
        throw new FakeApiError("Not found", 404);
      },
    },
  );
  await tick();
  await tick();
  await tick();
  expect(asked).toBe(1);
  expect(FakeSocket.opened).toHaveLength(1);
  watcher.stop();
});

test("a conversation whose run never starts is not asked about for ever", async () => {
  let asked = 0;
  const { watcher } = watch(
    async () => {
      asked += 1;
      throw new FakeApiError("Nothing to join", 409);
    },
    { joinSoonMs: [1, 1] },
  );
  await tick();
  watcher.reconnect();
  await new Promise((resolve) => setTimeout(resolve, 40));
  // Once on opening, once on the send, and once for each wait after it.
  expect(asked).toBe(4);
  expect(FakeSocket.opened).toHaveLength(0);
  watcher.stop();
});

test("a group is given up on for good: not asked for after a message, or on coming back to the front", async () => {
  let asked = 0;
  let front: (inFront: boolean) => void = () => {};
  const { watcher } = watch(
    async () => {
      asked += 1;
      throw new FakeApiError(
        "This conversation has no single thread to join.",
        409,
        "CONVERSATION_NOT_JOINABLE",
      );
    },
    {
      joinSoonMs: [1, 1, 1],
      onInFront(listener) {
        front = listener;
        return () => {};
      },
    },
  );
  await tick();
  expect(asked).toBe(1);
  watcher.reconnect();
  await new Promise((resolve) => setTimeout(resolve, 40));
  front(false);
  front(true);
  await tick();
  expect(asked).toBe(1);
  expect(FakeSocket.opened).toHaveLength(0);
  watcher.stop();
});

test("a conversation whose Bot hasn't started is still asked for again, by its code", async () => {
  let asked = 0;
  const { watcher } = watch(
    async () => {
      asked += 1;
      if (asked < 4)
        throw new FakeApiError(
          "No Bot has run in this conversation yet.",
          409,
          "CONVERSATION_NOT_STARTED",
        );
      return token("r1");
    },
    { joinSoonMs: [1, 1, 1, 1] },
  );
  await tick();
  watcher.reconnect();
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(asked).toBe(4);
  FakeSocket.opened[0]?.onopen?.();
  // From the run's start: no last event is named.
  expect(FakeSocket.opened[0]?.sent[0]?.[4]).toEqual({});
  watcher.stop();
});

const ENDED = "2026-12-22T10:00:00.000Z";
const REFUSED =
  "Claude couldn't read this conversation. Start a new conversation to keep going.";

test("a conversation opened after its last run failed says why, once, however often the socket opens again", async () => {
  const asked: string[] = [];
  const { failed, watcher } = watch(
    async () => token(null, { id: "r1", outcome: "failed", endedAt: ENDED }),
    {
      whyFailed: async (_conversation, runId) => {
        asked.push(runId);
        return REFUSED;
      },
    },
  );
  await tick();
  await tick();
  expect(failed).toEqual([["r1", REFUSED]]);
  FakeSocket.opened[0].frame("expired", { reason: "time" });
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  await tick();
  expect(FakeSocket.opened).toHaveLength(2);
  expect(asked).toEqual(["r1"]);
  watcher.stop();
});

test("nothing is said of a run that didn't fail, one the server gives no reason for, or while another is going", async () => {
  for (const [answer, why] of [
    [token(null, { id: "r1", outcome: "succeeded", endedAt: ENDED }), REFUSED],
    [token(null, { id: "r1", outcome: "cancelled", endedAt: ENDED }), REFUSED],
    [token("r2", { id: "r1", outcome: "failed", endedAt: ENDED }), REFUSED],
    [token(null, { id: "r1", outcome: "failed", endedAt: ENDED }), null],
    [token(null), REFUSED],
  ] as const) {
    const { failed, watcher } = watch(async () => answer, {
      whyFailed: async () => why,
    });
    await tick();
    await tick();
    expect(failed).toEqual([]);
    watcher.stop();
  }
});

test("why an old run failed, answered after the person sent again, is not said", async () => {
  let answer: (said: string) => void = () => {};
  const { failed, watcher } = watch(
    async () => token(null, { id: "r1", outcome: "failed", endedAt: ENDED }),
    { whyFailed: () => new Promise((resolve) => (answer = resolve)) },
  );
  await tick();
  await tick();
  watcher.reconnect();
  answer(REFUSED);
  await tick();
  expect(failed).toEqual([]);
  watcher.stop();
});
