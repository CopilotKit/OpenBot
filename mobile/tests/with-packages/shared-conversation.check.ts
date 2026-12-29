/**
 * Shared conversations on the phone, through its real reads: the generated client, the mutator, the phone's query
 * cache and the socket's frame handler, against a stand-in server that answers as OpenBot does (the generated
 * client's shapes) and records every request.
 *
 * - Someone the server doesn't offer shared conversations to sees nothing new: a shared conversation opens as a plain
 *   group, as the web app opens it.
 * - Someone offered opens it as shared.
 * - A Bot's turn frame on the socket reads the conversation's lines and what it waits on again.
 * - Brought up to date, a shared conversation's lines are asked for after the newest line below every turn still
 *   running, so a turn people talked under is read again.
 * - A running turn is followed on the gateway for that one run, with a token for its Bot.
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { QueryObserver } from "@tanstack/query-core";
import appConfig from "../../app.config";

type Seen = {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
};
const seen: Seen[] = [];
let offered = false;

const at = (minute: number) =>
  new Date(Date.now() - (30 - minute) * 60_000).toISOString();
const line = (
  id: string,
  status: string,
  minute: number,
  extra: Record<string, unknown> = {},
) => ({
  id,
  role: extra.botId ? "bot" : "person",
  personId: "p_ada",
  botId: null,
  text: id,
  status,
  createdAt: at(minute),
  ...extra,
});
/** The conversation, newest first: a turn still running under what people said after it. */
const LINES = [
  line("m4", "completed", 4),
  line("m3", "running", 3, {
    botId: "b_plan",
    askedBy: "p_grace",
    runId: "run_3",
  }),
  line("m2", "completed", 2),
  line("m1", "completed", 1),
];

const problem = (status: number, code: string) =>
  Response.json(
    { detail: "Refused.", code, status },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/v2/people/me/organizations")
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
    const inOrg = /^\/api\/v2\/organizations\/org_work(\/.*)$/.exec(
      url.pathname,
    );
    if (!inOrg) return problem(404, "NOT_FOUND");
    const path = inOrg[1] as string;
    const body =
      request.method === "GET"
        ? undefined
        : await request.json().catch(() => undefined);
    seen.push({ method: request.method, path, query: url.searchParams, body });
    if (path === "/deployment")
      return Response.json({
        authProvider: "openbot",
        ...(offered ? { sharedConversations: true } : {}),
      });
    if (path === "/conversations/c_shared")
      return Response.json({
        conversation: {
          id: "c_shared",
          name: "Launch",
          botIds: ["b_plan"],
          threadId: "t_shared",
          active: true,
          lastMessageAt: at(4),
          shared: true,
        },
      });
    if (path === "/conversations/c_shared/messages") {
      const after = url.searchParams.get("after");
      if (after) {
        const from = LINES.findIndex((one) => one.id === after);
        return Response.json({
          messages: LINES.slice(0, from),
          nextCursor: null,
        });
      }
      return Response.json({ messages: LINES, nextCursor: null });
    }
    if (path === "/conversations/c_shared/waits")
      return Response.json({ waits: [], nextCursor: null });
    if (path === "/conversations/c_shared/join-tokens")
      return Response.json({
        joinToken: "jt_1",
        expiresAt: at(40),
        threadId: "t_plan",
        runId: "run_3",
        realtime: { clientUrl: "/realtime", topic: "thread:t_plan" },
      });
    return problem(404, "NOT_FOUND");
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

const { setSignedInPerson, ORGANIZATION_ID } = await import("../../src/api");
const { getConversation, createConversationJoinToken, listConversationWaits } =
  await import("../../src/api/generated/conversations/conversations");
const { queries } = await import("../../src/queries");
const { queryClient } = await import("../../src/query-client");
const { heardShared } = await import("../../src/conversation-activity");
const { readNewestPage } = await import("../../src/newest-messages");
const { clientHeaders } = await import("../../src/release");
const { followRun } = await import("../../src/shared-conversation/run-follow");
const { applyRunEvent, EMPTY_REPLY } = await import(
  "../../src/shared-conversation/run-reply"
);
const { opensAs, sharedOffered } = await import(
  "../../src/shared-conversation/offered"
);

beforeEach(() => {
  seen.length = 0;
  queryClient.clear();
  setSignedInPerson("p_ada");
});
afterAll(() => {
  server.stop(true);
});

const reads = (path: string) =>
  seen.filter((one) => one.method === "GET" && one.path === path);

test("someone not offered shared conversations sees nothing new: a shared one opens as a plain group", async () => {
  offered = false;
  const deployment = await queries.deployment().queryFn();
  const { conversation } = await getConversation(ORGANIZATION_ID, "c_shared");
  expect(sharedOffered(deployment)).toBe(false);
  expect(opensAs(conversation, sharedOffered(deployment))).toBe("group");
  // A one-Bot conversation that isn't shared stays a chat with its Bot, offered or not.
  expect(opensAs({ botIds: ["b_plan"] }, false)).toBe("one");
  expect(opensAs({ botIds: ["b_plan"] }, true)).toBe("one");
});

test("someone offered opens a shared conversation as shared, and every request says the phone reads them", async () => {
  offered = true;
  const deployment = await queries.deployment().queryFn();
  const { conversation } = await getConversation(ORGANIZATION_ID, "c_shared");
  expect(opensAs(conversation, sharedOffered(deployment))).toBe("shared");
  expect(clientHeaders()["OpenBot-Capabilities"]?.split(" ")).toContain(
    "shared-conversations",
  );
});

test("a Bot's turn on the socket reads the conversation's lines and what it waits on again", async () => {
  const lines = new QueryObserver(queryClient, {
    queryKey: ["conversations", "c_shared", "messages", null],
    queryFn: () => readNewestPage("c_shared", { limit: 100 }, undefined),
  });
  const waits = new QueryObserver(queryClient, {
    queryKey: ["conversations", "c_shared", "waits"],
    queryFn: async () =>
      (await listConversationWaits(ORGANIZATION_ID, "c_shared", { limit: 100 }))
        .waits,
  });
  const stopLines = lines.subscribe(() => {});
  const stopWaits = waits.subscribe(() => {});
  await Promise.all([lines.refetch(), waits.refetch()]);
  const linesBefore = reads("/conversations/c_shared/messages").length;
  const waitsBefore = reads("/conversations/c_shared/waits").length;
  heardShared({
    kind: "turn",
    conversationId: "c_shared",
    messageId: "m3",
    botId: "b_plan",
    status: "completed",
    runId: "run_3",
  });
  // Read again on the cache's own time; the test's limit ends a read that never comes.
  while (
    reads("/conversations/c_shared/messages").length === linesBefore ||
    reads("/conversations/c_shared/waits").length === waitsBefore
  )
    await Bun.sleep(10);
  expect(reads("/conversations/c_shared/messages").length).toBe(
    linesBefore + 1,
  );
  expect(reads("/conversations/c_shared/waits").length).toBe(waitsBefore + 1);
  stopLines();
  stopWaits();
});

test("brought up to date, a turn still running under newer lines is asked for again", async () => {
  const held = await readNewestPage("c_shared", { limit: 100 }, undefined);
  seen.length = 0;
  await readNewestPage("c_shared", { limit: 100 }, held);
  const asked = reads("/conversations/c_shared/messages");
  expect(asked).toHaveLength(1);
  // m2 is the newest line below the running m3: m3 and everything after it come back.
  expect(asked[0]?.query.get("after")).toBe("m2");
});

test("a running turn is followed for that one run, with a token for its Bot, and its words fold in", async () => {
  const token = await createConversationJoinToken(ORGANIZATION_ID, "c_shared", {
    botId: "b_plan",
  });
  expect(
    seen.find((one) => one.path === "/conversations/c_shared/join-tokens")
      ?.body,
  ).toEqual({ botId: "b_plan" });
  type Fake = {
    url: string;
    headers: Record<string, string>;
    sent: unknown[];
    send(data: string): void;
    close(): void;
    onopen: (() => void) | null;
    onmessage: ((message: { data: unknown }) => void) | null;
    onerror: (() => void) | null;
    onclose: (() => void) | null;
  };
  let socket: Fake | undefined;
  let reply = EMPTY_REPLY;
  const ends: string[] = [];
  followRun(
    {
      token,
      runId: "run_3",
      onEvent: (event) => {
        reply = applyRunEvent(reply, event);
      },
      onEnd: (why) => ends.push(why),
    },
    {
      open(url, headers) {
        socket = {
          url,
          headers,
          sent: [],
          send(data) {
            this.sent.push(JSON.parse(data));
          },
          close() {},
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
        };
        return socket;
      },
      accessToken: async () => "oba_signed-in",
      clientHeaders: () => ({ "OpenBot-Client": "mobile/1.2.0" }),
      server: `http://127.0.0.1:${server.port}`,
    },
  );
  // The socket opens once the access token is read; the test's limit ends a socket that never opens.
  while (!socket) await Bun.sleep(5);
  if (!socket) throw new Error("No socket opened.");
  const opened: Fake = socket;
  expect(opened.url).toBe(
    `ws://127.0.0.1:${server.port}/realtime/websocket?join_token=jt_1&vsn=2.0.0`,
  );
  // The gateway is on the API's own address: the phone signs the upgrade.
  expect(opened.headers.Authorization).toBe("Bearer oba_signed-in");
  opened.onopen?.();
  expect(opened.sent[0]).toEqual([
    "1",
    "1",
    "thread:t_plan",
    "phx_join",
    { stream_mode: "run", run_id: "run_3", last_seen_event_id: null },
  ]);
  const hear = (event: string, payload: unknown) =>
    opened.onmessage?.({
      data: JSON.stringify([null, null, "thread:t_plan", event, payload]),
    });
  hear("phx_reply", { status: "ok" });
  hear("ag_ui_event", {
    type: "TEXT_MESSAGE_CONTENT",
    delta: "On it",
    metadata: { cpki_event_id: "e1" },
  });
  hear("ag_ui_event", {
    type: "RUN_FINISHED",
    metadata: { cpki_event_id: "e2" },
  });
  expect(reply.text).toBe("On it");
  expect(ends).toEqual(["finished"]);
});
