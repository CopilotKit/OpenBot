/**
 * The refusals of a conversation's join token, through the phone's real path: the watch the conversation screen starts
 * (../../src/watch-conversation.ts), the generated client and its mutator, over HTTP to a stand-in server that refuses
 * as OpenBot does, with a problem+json of the API's shape.
 *
 * - A group (CONVERSATION_NOT_JOINABLE) is asked for once and never again: not after a message, not when the app comes
 *   back to the front.
 * - A conversation whose Bot hasn't started (CONVERSATION_NOT_STARTED), and one refused with no code (an older server),
 *   is asked for again after a message, and its socket opens once the run is there, from the run's start.
 */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

let asked = 0;
/** What the server answers each ask for a join token with, by how many came before it. */
let answer: (before: number) => Response = () => new Response(null);
/** The joins the gateway heard. */
let joins: unknown[] = [];

const refused = (code?: string) =>
  Response.json(
    {
      type: "https://open.bot/errors/conflict",
      title: "Nothing to join.",
      status: 409,
      detail: "Nothing to join.",
      ...(code ? { code } : {}),
      category: "conflict",
      retryable: false,
      requestId: "req_1",
      traceId: "trace_1",
    },
    { status: 409, headers: { "content-type": "application/problem+json" } },
  );
const joinable = () =>
  Response.json(
    {
      joinToken: "jt_1",
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
      threadId: "t1",
      runId: "run_1",
      realtime: { clientUrl: "/realtime", topic: "thread:t1" },
    },
    { status: 201 },
  );

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, self) {
    const { pathname } = new URL(request.url);
    if (pathname === "/realtime/websocket")
      return self.upgrade(request)
        ? undefined
        : new Response(null, { status: 400 });
    if (pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "org_work",
            slug: "work",
            name: "Work",
            role: "member",
            active: true,
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    if (
      pathname === "/api/v2/organizations/org_work/conversations/c1/join-tokens"
    )
      return answer(asked++);
    return new Response(null, { status: 404 });
  },
  websocket: {
    message(socket, data) {
      const [join, ref, topic, event, payload] = JSON.parse(String(data));
      if (event !== "phx_join") return;
      joins.push(payload);
      const say = (name: string, said: unknown) =>
        socket.send(JSON.stringify([join, ref, topic, name, said]));
      say("phx_reply", { status: "ok", response: {} });
      say("ag_ui_event", {
        type: "RUN_STARTED",
        runId: "run_1",
        metadata: { cpki_event_id: "e1" },
      });
      say("replay_complete", { thread_id: "t1" });
    },
  },
});

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));
const appState = new Set<(state: string) => void>();
mock.module("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: {
    currentState: "active",
    addEventListener(_: "change", listener: (state: string) => void) {
      appState.add(listener);
      return { remove: () => appState.delete(listener) };
    },
  },
}));
// React Native's WebSocket takes the headers third; Bun's takes them in its second argument.
const BunSocket = globalThis.WebSocket;
globalThis.WebSocket = class extends BunSocket {
  constructor(url: string, _: null, options: Bun.WebSocketOptions) {
    super(url, options);
  }
} as unknown as typeof WebSocket;

const { setSignedInPerson } = await import("../../src/api");
const { watchConversationLive } = await import("../../src/watch-conversation");

let events: [string, boolean][] = [];
let watch: ReturnType<typeof watchConversationLive>;
const open = () => {
  watch = watchConversationLive("c1", {
    onEvent: (event, replayed) => events.push([event.type, replayed]),
    onCaughtUp: () => {},
  });
};
const until = async (done: () => boolean) => {
  // The test's own limit ends a wait for what never comes.
  while (!done()) await Bun.sleep(5);
};
/** Longer than the first two waits after a message (300 and 600 ms), so an ask that would come has come. */
const settled = () => Bun.sleep(1_100);

beforeEach(() => {
  asked = 0;
  joins = [];
  events = [];
  setSignedInPerson("p_ada");
});
afterEach(() => watch.stop());
afterAll(() => {
  server.stop(true);
});

test("a group is asked for once, and never again after a message or on coming back to the front", async () => {
  answer = () => refused("CONVERSATION_NOT_JOINABLE");
  open();
  await until(() => asked === 1);
  await Bun.sleep(50);
  watch.reconnect();
  await settled();
  for (const listener of appState) listener("active");
  await Bun.sleep(100);
  expect(asked).toBe(1);
  expect(joins).toEqual([]);
});

for (const code of ["CONVERSATION_NOT_STARTED", undefined])
  test(`a Bot that hasn't started (${code ?? "a server that sends no code"}) is asked for again after a message, and watched from its run's start`, async () => {
    answer = (before) => (before < 3 ? refused(code) : joinable());
    open();
    await until(() => asked === 1);
    await Bun.sleep(50);
    watch.reconnect();
    await until(() => events.length > 0);
    expect(asked).toBe(4);
    // Joined with no last event: the gateway replays the run whole.
    expect(joins).toEqual([{}]);
    expect(events).toEqual([["RUN_STARTED", true]]);
  });
