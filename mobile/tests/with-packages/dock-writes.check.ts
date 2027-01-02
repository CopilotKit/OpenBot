/**
 * The decision dock's writes on the phone, driven for real: the generated client and the phone's one query cache,
 * against a stand-in OpenBot that holds the requests as S2's request record does. An answer goes once however often it
 * is pressed, a refusal as changed or closed shows the request as it stands and keeps the unsent answer, a dropped
 * connection offers Check again and is never sent again by itself, and Later and Bring back decide nothing.
 *
 *   cd mobile && bun test ./tests/with-packages/dock-writes.check.ts
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import appConfig from "../../app.config";

const BASE = "/api/v2/organizations/org_work/people/me/requests";

type Held = {
  id: string;
  version: number;
  state: string;
  later: { at: string } | null;
  receipt: unknown;
};
const request = (id: string, version = 1): Held & Record<string, unknown> => ({
  id,
  version,
  kind: "question",
  state: "open",
  botId: "bot_research",
  askingBotId: "bot_research",
  conversationId: "c_main",
  askedFor: "ada",
  canAnswer: true,
  answeredIn: "dock",
  subject: "Pipeline impact",
  message: "Should I include renewals in the pipeline comparison?",
  options: ["Yes", "No"],
  raisedAt: "2026-12-31T09:12:04Z",
  updatedAt: "2026-12-31T09:12:04Z",
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  source: { kind: "question", id },
  job: null,
  later: null,
  receipt: null,
});

let held = new Map<string, Held & Record<string, unknown>>();
/** Answers the server applied, by Idempotency-Key: a repeat of a key is answered as the first was. */
const applied = new Map<string, unknown>();
const writes: { path: string; key: string | null; body: unknown }[] = [];
/** The next write is applied, then its answer never arrives (the connection drops on the way back). */
let dropNext = false;
/** Hold answers until released, to press again while one is underway. */
let gate: Promise<void> | null = null;
/** How many open requests a page of the list holds. */
let pageSize = 100;
/** While true, every page of the list after the first fails (a 503). */
let laterPagesFail = false;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(incoming) {
    const { pathname, searchParams } = new URL(incoming.url);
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
    if (pathname === BASE && incoming.method === "GET") {
      const open = [...held.values()].filter(
        (one) => one.state === searchParams.get("state"),
      );
      const at = Number(searchParams.get("cursor") ?? "0");
      if (at > 0 && laterPagesFail)
        return Response.json(
          { detail: "OpenBot is busy. Try again." },
          { status: 503 },
        );
      return Response.json({
        requests: open.slice(at, at + pageSize),
        counts: { open: open.length, later: 0 },
        nextCursor: at + pageSize < open.length ? String(at + pageSize) : null,
      });
    }
    const [, id, verb] =
      pathname.slice(BASE.length).match(/^\/([^/]+)(?:\/([a-z-]+))?$/) ?? [];
    const one = id ? held.get(id) : undefined;
    if (!one)
      return Response.json(
        { detail: "Not found.", code: "REQUEST_NOT_FOUND" },
        { status: 404 },
      );
    if (incoming.method === "GET" && !verb) return Response.json(one);
    const key = incoming.headers.get("Idempotency-Key");
    const body =
      incoming.method === "DELETE"
        ? null
        : await incoming.json().catch(() => null);
    writes.push({ path: `${verb}`, key, body });
    if (gate) await gate;
    if (key && applied.has(key)) return Response.json(applied.get(key));
    const version = (body as { version?: number } | null)?.version;
    if (verb === "answer") {
      if (one.state !== "open")
        return Response.json(
          { detail: "This request is closed.", code: "REQUEST_CLOSED" },
          { status: 409 },
        );
      if (version !== one.version)
        return Response.json(
          { detail: "This request changed.", code: "REQUEST_CHANGED" },
          { status: 409 },
        );
      one.state = "answered";
      one.receipt = { closedAt: "2026-12-31T09:30:00Z", outcome: "answered" };
    } else if (verb === "later") {
      one.later =
        incoming.method === "DELETE" ? null : { at: "2026-12-31T09:30:00Z" };
    }
    const answer = { ...one };
    if (key) applied.set(key, answer);
    return Response.json(answer);
  },
});

/**
 * The phone's connection dropping after the server applied a write: React Native's fetch rejects with this TypeError
 * when the answer never comes back, as it does on a lost connection.
 */
const realFetch = globalThis.fetch;
globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
  const response = await realFetch(...args);
  if (dropNext && (args[1]?.method ?? "GET") !== "GET") {
    dropNext = false;
    throw new TypeError("Network request failed");
  }
  return response;
}) as typeof fetch;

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

const { setSignedInPerson } = await import("../../src/api");
const { openReadFailed, queries } = await import("../../src/queries");
const { queryClient } = await import("../../src/query-client");
const writesModule = await import("../../src/dock/request-writes");
const { answer, bringBack, checkAgain, later } = writesModule;

async function until(ready: () => boolean) {
  for (let tries = 0; tries < 400 && !ready(); tries++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  if (!ready()) throw new Error("never ready");
}

/** The dock's read, with the dock on screen. */
async function dock() {
  const observer = new QueryObserver(queryClient, {
    ...queries.openRequests("bot_research", null),
    retry: false,
  });
  const close = observer.subscribe(() => {});
  await until(() => !observer.getCurrentResult().isPending);
  return {
    shown: () =>
      (observer.getCurrentResult().data?.requests ?? []) as {
        id: string;
        version: number;
        later: unknown;
      }[],
    /** Whether the dock says it couldn't load them all (its load line, with Retry). */
    saysMissing: () => openReadFailed(observer.getCurrentResult()),
    refetch: () => observer.refetch(),
    close,
  };
}

beforeEach(() => {
  queryClient.clear();
  setSignedInPerson("ada");
  held = new Map([
    ["req_renewals", request("req_renewals")],
    ["req_post", request("req_post")],
  ]);
  applied.clear();
  writes.length = 0;
  dropNext = false;
  gate = null;
  pageSize = 100;
  laterPagesFail = false;
});
afterAll(() => {
  server.stop(true);
});

const shownRequest = (id: string) => {
  const one = held.get(id);
  if (!one) throw new Error(id);
  return structuredClone(one) as never;
};

test("an answer pressed twice is one write, and the request leaves the dock", async () => {
  const { shown, close } = await dock();
  expect(
    shown()
      .map((one) => one.id)
      .sort(),
  ).toEqual(["req_post", "req_renewals"]);
  let release = () => {};
  gate = new Promise((resolve) => {
    release = resolve;
  });
  const seen = shownRequest("req_renewals");
  const first = answer(queryClient, seen, { response: "Yes" });
  const second = answer(queryClient, seen, { response: "Yes" });
  expect(writesModule.writing("answer", seen)).toBe(true);
  await until(() => writes.length === 1);
  release();
  const [one, two] = await Promise.all([first, second]);
  expect(one.kind).toBe("done");
  expect(two).toBe(one);
  expect(writes).toHaveLength(1);
  expect(writes[0]?.body).toEqual({ version: 1, response: "Yes" });
  expect(writes[0]?.key).toBeTruthy();
  expect(shown().map((request) => request.id)).toEqual(["req_post"]);
  close();
});

test("refused as changed: the request as it stands now, and the unsent answer kept", async () => {
  const { shown, close } = await dock();
  const seen = shownRequest("req_renewals");
  const now = held.get("req_renewals");
  if (now) now.version = 2;
  const outcome = await answer(queryClient, seen, { response: "Yes" });
  expect(outcome).toMatchObject({
    kind: "conflict",
    code: "REQUEST_CHANGED",
    request: { id: "req_renewals", version: 2 },
    unsent: { response: "Yes" },
  });
  // Nothing applied, and the dock shows the new version.
  expect(held.get("req_renewals")?.state).toBe("open");
  expect(shown().find((one) => one.id === "req_renewals")?.version).toBe(2);
  close();
});

test("refused as closed: answered elsewhere, it leaves the dock and the answer is kept to copy", async () => {
  const { shown, close } = await dock();
  const seen = shownRequest("req_post");
  const now = held.get("req_post");
  if (now) now.state = "answered";
  const outcome = await answer(queryClient, seen, { response: "No" });
  expect(outcome).toMatchObject({
    kind: "conflict",
    code: "REQUEST_CLOSED",
    unsent: { response: "No" },
  });
  await until(() => !shown().some((one) => one.id === "req_post"));
  close();
});

test("a dropped connection offers Check again and is never sent again by itself", async () => {
  const { shown, close } = await dock();
  const seen = shownRequest("req_renewals");
  dropNext = true;
  expect((await answer(queryClient, seen, { response: "Yes" })).kind).toBe(
    "lost",
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(writes).toHaveLength(1);
  // It did arrive: checking says the request moved on, and the dock lets it go.
  expect((await checkAgain(queryClient, seen)).kind).toBe("moved");
  await until(() => !shown().some((one) => one.id === "req_renewals"));
  close();
});

test("an answer sent again after a drop is the same write: the server applies it once", async () => {
  const seen = shownRequest("req_post");
  dropNext = true;
  expect((await answer(queryClient, seen, { response: "No" })).kind).toBe(
    "lost",
  );
  expect((await answer(queryClient, seen, { response: "No" })).kind).toBe(
    "done",
  );
  expect(writes).toHaveLength(2);
  expect(writes[1]?.key).toBe(writes[0]?.key ?? "missing");
  expect(applied.size).toBe(1);
  // A new answer to a new version is a new write.
  held.set("req_post", request("req_post", 2));
  await answer(queryClient, shownRequest("req_post"), { response: "No" });
  expect(writes[2]?.key).not.toBe(writes[0]?.key);
});

/*
 * Every way a request ends takes it out of the dock, the same way, and the dock closes when the last one ends (the
 * design: "With none, it closes"). Found on the web on staging (build 345, 1 Jan 2027), where ended requests stayed in
 * the dock as receipts; the phone's dock holds only what its read of open requests holds, and this keeps it so.
 */
test("every way a request ends takes it out of the dock, and the dock closes after the last", async () => {
  const { dockReducer, EMPTY_DOCK } = await import("../../src/dock/dock-order");
  const endings: [string, string, Record<string, unknown>][] = [
    ["q-answered", "answered", { via: "slack", outcome: "done" }],
    ["a-approved", "answered", { via: "app", outcome: "done" }],
    ["a-denied", "answered", { via: "teams", outcome: "nothing_done" }],
    ["q-moved-on", "withdrawn", { reason: "moved_on", outcome: "unknown" }],
    ["q-timed-out", "expired", { outcome: "unknown" }],
    ["q-job-ended", "withdrawn", { reason: "stopped", outcome: "unknown" }],
    ["q-bot-removed", "withdrawn", { reason: "deleted", outcome: "unknown" }],
    ["q-withdrawn", "withdrawn", { reason: "changed", outcome: "unknown" }],
  ];
  held = new Map([
    ["q-still", request("q-still")],
    ...endings.map(([id]) => [id, request(id)] as const),
  ]);
  const { shown, close } = await dock();
  // The dock as request-dock.tsx keeps it: ordered from what the read holds, every time it says so.
  let state = EMPTY_DOCK;
  const sync = () => {
    state = dockReducer(state, {
      type: "sync",
      items: shown().map((one) => ({
        id: one.id,
        version: String(one.version),
        at: 0,
        later: one.later !== null,
        here: true,
        botDriven: false,
      })),
    });
  };
  sync();
  expect(state.order).toHaveLength(endings.length + 1);

  // Each ends somewhere else, as the server records it; the socket says requests changed.
  for (const [id, ended, receipt] of endings) {
    const one = held.get(id);
    if (!one) throw new Error(id);
    one.state = ended;
    one.receipt = { closedAt: "2026-12-31T09:40:00Z", ...receipt };
  }
  await queryClient.invalidateQueries({ queryKey: ["requests", "open"] });
  await until(() => shown().length === 1);
  sync();
  expect(state.order).toEqual(["q-still"]);

  // The last one ends: nothing is left, so the dock draws nothing.
  const last = held.get("q-still");
  if (last) last.state = "withdrawn";
  await queryClient.invalidateQueries({ queryKey: ["requests", "open"] });
  await until(() => shown().length === 0);
  sync();
  expect(state.order).toEqual([]);
  expect(state.selectedId).toBeNull();
  close();
});

test("a later page that fails keeps the first page's requests with those known, and the dock says some may be missing until Retry reads it whole (R49)", async () => {
  pageSize = 1;
  const { shown, saysMissing, refetch, close } = await dock();
  expect(shown().map((one) => one.id)).toEqual(["req_renewals", "req_post"]);
  expect(saysMissing()).toBe(false);
  // A new request on the first page, and the second page fails.
  held = new Map([["req_new", request("req_new")], ...held]);
  laterPagesFail = true;
  await refetch();
  expect(shown().map((one) => one.id)).toEqual([
    "req_new",
    "req_renewals",
    "req_post",
  ]);
  expect(saysMissing()).toBe(true);
  // Retry reads every page again, and the list is the server's.
  laterPagesFail = false;
  held.delete("req_post");
  await refetch();
  expect(shown().map((one) => one.id)).toEqual(["req_new", "req_renewals"]);
  expect(saysMissing()).toBe(false);
  close();
});

test("Later and Bring back decide nothing", async () => {
  const { shown, close } = await dock();
  const seen = shownRequest("req_post");
  expect((await later(queryClient, seen)).kind).toBe("done");
  expect(held.get("req_post")?.state).toBe("open");
  expect(shown().find((one) => one.id === "req_post")?.later).not.toBeNull();
  expect((await bringBack(queryClient, shownRequest("req_post"))).kind).toBe(
    "done",
  );
  expect(shown().find((one) => one.id === "req_post")?.later).toBeNull();
  expect(writes.map((one) => one.body)).toEqual([{ version: 1 }, null]);
  close();
});
