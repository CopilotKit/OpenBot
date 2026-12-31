/**
 * Inbox on the phone (src/inbox), driven for real (the generated client, the mutator) against a stand-in OpenBot that
 * holds a long ranked list and records every request that reaches it.
 *
 * - The server's ranking is kept: each page is the server's entries as sent, nothing of the phone's merged in.
 * - A link to a row past the first page reads page after page until it finds it; one that isn't there is said to be
 *   gone only once the list ends, never on page one.
 * - Only a server with no list at all gets the phone's own projection; a failure, or a later page refused, never.
 * - Dismissing sends one write with an Idempotency-Key; Undo restores; a refusal to restore is said in the server's words.
 * - History reads the server's, page by page, where it serves Inbox.
 * - No swipe starts work: every gesture, replayed through the recognizer and the actions the Inbox wires to it, sends
 *   nothing to an item's Work on it.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

type Seen = {
  method: string;
  path: string;
  query: URLSearchParams;
  key: string | null;
};
const seen: Seen[] = [];

const entry = (n: number, over: Record<string, unknown> = {}) => ({
  id: `item:i${n}`,
  kind: "item",
  sourceId: `i${n}`,
  state: "needs_you",
  speed: n % 7 === 0 ? "now" : "today",
  rank: n,
  title: `Found ${n}`,
  detail: null,
  ask: "",
  bots: [{ id: "ada", name: "Ada", avatarSeed: null, role: "holder" }],
  taskId: null,
  conversationId: null,
  raisedAt: "2026-12-31T15:00:00.000Z",
  updatedAt: "2026-12-31T15:00:00.000Z",
  doneAt: null,
  ...over,
});
/** 250 entries ranked 1..250, one far down an approval a link names. */
const LIST = Array.from({ length: 250 }, (_, index) =>
  index === 219
    ? entry(220, {
        id: "approval:ap_far",
        kind: "approval",
        sourceId: "ap_far",
      })
    : entry(index + 1),
);
const DAY = {
  date: "2026-12-31",
  timeZone: "America/New_York",
  startsAt: "2026-12-31T05:00:00.000Z",
  endsAt: "2027-01-01T05:00:00.000Z",
};
const DONE = Array.from({ length: 130 }, (_, index) =>
  entry(1000 + index, {
    id: `task:t${index}`,
    kind: "task",
    sourceId: `t${index}`,
    state: "done",
    doneAt: "2026-12-20T15:00:00.000Z",
    day: "2026-12-20",
  }),
);

/** How the stand-in answers the list: as a server with it, one without it, or one failing. */
let listMode: "served" | "absent" | "failing" | "second-page-refused" =
  "served";
let restorable = true;

const problem = (status: number, code: string, detail = "Refused.") =>
  Response.json(
    { detail, code, status },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const paged = <T>(all: readonly T[], query: URLSearchParams) => {
  const from = Number(query.get("cursor") ?? 0);
  const limit = Number(query.get("limit") ?? 50);
  return {
    items: all.slice(from, from + limit),
    nextCursor: from + limit < all.length ? String(from + limit) : null,
  };
};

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
    const query = url.searchParams;
    seen.push({
      method: request.method,
      path,
      query,
      key: request.headers.get("idempotency-key"),
    });
    if (path === "/people/me/task-list" && request.method === "GET") {
      if (listMode === "absent") return new Response(null, { status: 404 });
      if (listMode === "failing")
        return problem(503, "UNAVAILABLE", "OpenBot is busy.");
      if (listMode === "second-page-refused" && query.get("cursor"))
        return new Response(null, { status: 404 });
      const { items, nextCursor } = paged(LIST, query);
      return Response.json({
        day: DAY,
        entries: items,
        counts: { needsYou: 250, beingHandled: 0, done: 0, now: 35, later: 0 },
        nextCursor,
      });
    }
    if (path === "/people/me/task-list/history") {
      const { items, nextCursor } = paged(
        query.get("view") === "done" ? DONE : [],
        query,
      );
      return Response.json({ entries: items, nextCursor, day: DAY });
    }
    const dismiss = /^\/people\/me\/task-list\/([^/]+)\/dismiss$/.exec(path);
    if (dismiss && request.method === "POST")
      return Response.json({
        ...entry(1),
        id: decodeURIComponent(dismiss[1] as string),
        state: "dismissed",
      });
    const restore = /^\/people\/me\/task-list\/([^/]+)\/restore$/.exec(path);
    if (restore && request.method === "POST")
      return restorable
        ? Response.json(entry(1))
        : problem(
            409,
            "TASK_LIST_ENTRY_NOT_RESTORABLE",
            "This was finished while it was dismissed, so it can't come back to review.",
          );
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

const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const source = await import("../../src/inbox/inbox-source");
const { searchTarget, entriesIn, NOT_RESTORABLE } = await import(
  "../../src/inbox/inbox-model"
);
const { runSweep, intentOf } = await import("../../src/inbox/sweep");

const noRecords = async () => ({
  approvals: [],
  questions: [],
  items: [],
  tasks: [],
  bots: [],
});
const records = async () => ({
  approvals: [],
  questions: [],
  items: [
    {
      id: "i_old",
      botId: "ada",
      title: "Renewal is due",
      detail: null,
      status: "open" as const,
      createdAt: "2026-12-31T14:00:00.000Z",
      updatedAt: "2026-12-31T14:00:00.000Z",
    },
  ],
  tasks: [],
  bots: [{ id: "ada", name: "Ada" }],
});

beforeEach(() => {
  seen.length = 0;
  listMode = "served";
  restorable = true;
  queryClient.clear();
  setSignedInPerson("ada");
});
afterAll(() => {
  server.stop(true);
});

describe("the server's list, as it ranked it", () => {
  test("each page is the server's entries as sent, 100 at a time, with its day and counts", async () => {
    const first = await source.readListPage(undefined, noRecords);
    expect(first.entries.map((one) => one.id)).toEqual(
      LIST.slice(0, 100).map((one) => one.id),
    );
    expect(first.nextCursor).toBe("100");
    expect(first.day?.timeZone).toBe("America/New_York");
    expect(first.counts?.needsYou).toBe(250);
    expect(first.projected).toBeUndefined();
    expect(seen.map((one) => one.query.get("limit"))).toEqual(["100"]);
    // Ranked: For review keeps the server's order.
    expect(
      entriesIn(first.entries, "review")
        .map((one) => one.rank)
        .slice(0, 5),
    ).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("a link to a row", () => {
  /** What the Inbox does with a link: read the next page while the row isn't found and the list goes on. */
  async function follow(target: { requestId?: string; itemId?: string }) {
    const entries: Awaited<ReturnType<typeof source.readListPage>>["entries"] =
      [];
    let cursor: string | undefined;
    let failed = false;
    const states: string[] = [];
    for (;;) {
      try {
        const page = await source.readListPage(cursor, noRecords);
        entries.push(...page.entries);
        cursor = page.nextCursor ?? undefined;
      } catch {
        failed = true;
      }
      const search = searchTarget(entries, target, {
        more: Boolean(cursor),
        failed,
      });
      states.push(search.state);
      if (search.state !== "searching")
        return { search, states, pages: seen.length };
    }
  }

  test("past the first page: read on until found, every kind of row", async () => {
    const { search, states, pages } = await follow({ requestId: "ap_far" });
    expect(states).toEqual(["searching", "searching", "found"]);
    expect(pages).toBe(3);
    expect(search.state === "found" && search.entry.kind).toBe("approval");
  });

  test("not on the list: said to be gone only once the list ends", async () => {
    const { search, states } = await follow({ itemId: "nowhere" });
    expect(states).toEqual(["searching", "searching", "unavailable"]);
    expect(search).toEqual({ state: "unavailable", reason: "gone" });
  });

  test("a failed read is said as a failure, not as gone", async () => {
    listMode = "failing";
    const { search } = await follow({ itemId: "i5" });
    expect(search).toEqual({ state: "unavailable", reason: "failed" });
  });
});

describe("the phone's own projection, only where the server has no list", () => {
  test("a server without the list: today's records, said to be projected", async () => {
    listMode = "absent";
    const page = await source.readListPage(undefined, records);
    expect(page.projected).toBe(true);
    expect(page.entries.map((one) => one.id)).toEqual(["item:i_old"]);
  });

  test("a failing server never swaps lists", async () => {
    listMode = "failing";
    await expect(source.readListPage(undefined, records)).rejects.toThrow(
      "OpenBot is busy.",
    );
  });

  test("a later page refused never swaps lists", async () => {
    listMode = "second-page-refused";
    await expect(source.readListPage("100", records)).rejects.toThrow();
  });
});

describe("dismiss and Undo", () => {
  test("one write with an Idempotency-Key, then Undo restores it", async () => {
    await source.dismissEntry(
      { id: "item:i3", kind: "item", sourceId: "i3" },
      true,
    );
    await source.restoreEntry("item:i3");
    expect(seen.map((one) => `${one.method} ${one.path}`)).toEqual([
      "POST /people/me/task-list/item%3Ai3/dismiss",
      "POST /people/me/task-list/item%3Ai3/restore",
    ]);
    expect(seen.every((one) => Boolean(one.key))).toBe(true);
  });

  test("a refusal to restore is said in the server's words", async () => {
    restorable = false;
    const refused = await source
      .restoreEntry("item:i3")
      .catch((error: unknown) => error);
    expect((refused as { code?: string }).code).toBe(NOT_RESTORABLE);
    expect(source.failureText(refused, "fallback")).toBe(
      "This was finished while it was dismissed, so it can't come back to review.",
    );
  });
});

describe("history, forever, a page at a time", () => {
  test("Done reads the server's history page by page where it serves Inbox", async () => {
    const first = await source.readHistoryPage(
      "done",
      true,
      undefined,
      async () => ({ items: [], tasks: [] }),
    );
    const second = await source.readHistoryPage(
      "done",
      true,
      first.nextCursor ?? undefined,
      async () => ({
        items: [],
        tasks: [],
      }),
    );
    expect(first.entries).toHaveLength(100);
    expect(second.entries).toHaveLength(30);
    expect(second.nextCursor).toBeNull();
    expect(seen.map((one) => one.query.get("view"))).toEqual(["done", "done"]);
  });
});

describe("no swipe starts work", () => {
  test("every gesture, through the actions the Inbox wires to it, sends nothing to Work on it", async () => {
    const row = {
      width: 378,
      screenWidth: 390,
      canReview: true,
      canDismiss: true,
    };
    const along = (dx: number, dy: number, steps = 10, ms = 40) =>
      Array.from({ length: steps + 1 }, (_, index) => ({
        x: 195 + (dx * index) / steps,
        y: 300 + (dy * index) / steps,
        t: index * ms,
      }));
    const gestures = [
      along(380, 0),
      along(-380, 0),
      along(140, 400),
      along(60, 5, 2, 10),
      along(380, 0, 3, 5),
    ];
    let reviews = 0;
    // The Inbox's wiring (src/inbox/inbox-row.tsx): review opens the row in place; dismiss is the server's dismissal.
    const act = {
      review: async () => {
        reviews += 1;
      },
      dismiss: () =>
        source.dismissEntry(
          { id: "item:i3", kind: "item", sourceId: "i3" },
          true,
        ),
    };
    for (const touches of gestures) {
      const intent = intentOf(runSweep(row, touches).end);
      if (intent) await act[intent]();
    }
    expect(reviews).toBeGreaterThan(0);
    expect(
      seen.filter((one) => /\/work$|\/answer|\/decision/.test(one.path)),
    ).toEqual([]);
    expect(seen.every((one) => one.path.endsWith("/dismiss"))).toBe(true);
  });
});
