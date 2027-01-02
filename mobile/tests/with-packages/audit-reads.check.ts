/**
 * What OpenBot Mobile asks the server for, after the 1.2.7 waste audit: each screen's read driven for real (the
 * generated client, the mutator, TanStack Query's own cache where a screen leans on it) against a stand-in deployment
 * that records every request that reaches it.
 *
 * The stand-in plays two servers: one that knows the cheaper reads (#2656: status and botId filters, getRoutine,
 * `after`, a sized screenshot), and one from before them, which ignores what it doesn't know and answers as it always
 * did, as OpenBot Cloud does until its release carries them. On both, each screen shows the same thing.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/query-core";
import appConfig from "../../app.config";

type Seen = { path: string; query: URLSearchParams };
const seen: Seen[] = [];
/** Whether the stand-in knows #2656's reads, or answers as a server from before them. */
let knowsCheaperReads = true;
/** A server that refuses `after` (the message it names went). */
let refusesAfter = false;

const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
const task = (id: string, status: string, minute: number) => ({
  id,
  botId: "ada",
  status,
  title: id,
  createdAt: at(0),
  updatedAt: at(minute),
});
const TASKS = [
  task("working", "working", 1),
  task("question", "needs_input", 2),
  task("done", "done", 3),
  task("review", "ready_for_review", 4),
  task("broke", "failed", 5),
  task("review-older", "ready_for_review", 0),
  task("halted", "stopped", 6),
];
/**
 * Whether the stand-in knows the `stopped` status. A server with the status filter but from before
 * `stopped` refuses a `status` it doesn't know with a 400 for the whole list (the server).
 */
let knowsStopped = true;
const BEFORE_STOPPED = [
  "needs_input",
  "working",
  "resolved",
  "failed",
  "ready_for_review",
];
const ROUTINES = [
  { id: "r_ada_1", botId: "ada", name: "Morning" },
  { id: "r_bob", botId: "bob", name: "Bob's" },
  { id: "r_ada_2", botId: "ada", name: "Evening" },
];
const CHECK_IN_ITEMS = [
  { id: "c_ada", botId: "ada" },
  { id: "c_bob", botId: "bob" },
];
/** A routine that has run 120 times, newest first. */
const RUNS = Array.from({ length: 120 }, (_, index) => ({
  id: `run_${120 - index}`,
}));
const message = (id: string, status = "completed") => ({ id, status });
/** The conversation, newest first. */
let conversation = [message("m3"), message("m2"), message("m1")];

const problem = (status: number, code: string) =>
  Response.json(
    { detail: "Refused.", code, status },
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** Pages `all` as the API does: `limit` at a time from `cursor` (an offset here), nextCursor null at the end. */
const paged = <T>(all: readonly T[], query: URLSearchParams) => {
  const from = Number(query.get("cursor") ?? 0);
  const limit = Number(query.get("limit") ?? 100);
  const page = all.slice(from, from + limit);
  return {
    items: page,
    nextCursor: from + limit < all.length ? String(from + limit) : null,
  };
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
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
    seen.push({ path, query });
    if (path === "/bots")
      return Response.json({ bots: [{ id: "ada" }], nextCursor: null });
    if (path === "/tasks") {
      const status = query.getAll("status");
      if (
        knowsCheaperReads &&
        !knowsStopped &&
        status.some((each) => !BEFORE_STOPPED.includes(each))
      )
        return problem(400, "VALIDATION_ERROR");
      const tasks =
        knowsCheaperReads && status.length > 0
          ? TASKS.filter((each) => status.includes(each.status))
          : TASKS;
      return Response.json({ tasks, nextCursor: null });
    }
    if (path === "/routines") {
      const botId = query.get("botId");
      const routines =
        knowsCheaperReads && botId
          ? ROUTINES.filter((each) => each.botId === botId)
          : ROUTINES;
      return Response.json({ routines, nextCursor: null });
    }
    if (path === "/check-in-items") {
      const botId = query.get("botId");
      const checkInItems =
        knowsCheaperReads && botId
          ? CHECK_IN_ITEMS.filter((each) => each.botId === botId)
          : CHECK_IN_ITEMS;
      return Response.json({ checkInItems, nextCursor: null });
    }
    const one = /^\/routines\/([^/]+)$/.exec(path);
    if (one) {
      // As OpenBot before getRoutine answers it (the server): the address takes PATCH and DELETE.
      if (!knowsCheaperReads) return problem(405, "METHOD_NOT_ALLOWED");
      const routine = ROUTINES.find((each) => each.id === one[1]);
      return routine
        ? Response.json({ routine })
        : problem(404, "ROUTINE_NOT_FOUND");
    }
    if (path === "/routines/r_ada_1/runs") {
      const { items, nextCursor } = paged(RUNS, query);
      return Response.json({ runs: items, nextCursor });
    }
    if (path === "/conversations/c1/messages") {
      const after = query.get("after");
      if (after && knowsCheaperReads) {
        // A server from before reportAfter refuses an after it doesn't hold, whatever is asked.
        if (refusesAfter) return problem(400, "VALIDATION_ERROR");
        const end = conversation.findIndex((each) => each.id === after);
        const report = query.get("reportAfter") === "true";
        // As the server does: not held is a 400, or with reportAfter the newest page said as not found.
        if (end === -1)
          return report
            ? Response.json({
                messages: conversation,
                nextCursor: null,
                after: { messageId: after, found: false },
              })
            : problem(400, "VALIDATION_ERROR");
        return Response.json({
          messages: conversation.slice(0, end),
          nextCursor: null,
          ...(report ? { after: { messageId: after, found: true } } : {}),
        });
      }
      return Response.json({ messages: conversation, nextCursor: null });
    }
    if (path === "/computers/ada/screenshot")
      return Response.json({
        base64: "AAAA",
        width: 2560,
        height: 1600,
        ...(knowsCheaperReads && query.get("format") === "jpeg"
          ? { mediaType: "image/jpeg" }
          : {}),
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
const { KINDS, queries } = await import("../../src/queries");
const { pagesOptions, PAGE_SIZE } = await import("../../src/load-pages");
const { listRoutineRuns } = await import(
  "../../src/api/generated/routines/routines"
);
const { getComputerScreenshot } = await import(
  "../../src/api/generated/computers/computers"
);
const { readNewestPage } = await import("../../src/newest-messages");
const { frameUri, screenshotAsk } = await import("../../src/screenshot-ask");

/** What reached the server, as `path?query`. */
const asked = () =>
  seen.map(({ path, query }) => (query.size ? `${path}?${query}` : path));

beforeEach(() => {
  seen.length = 0;
  knowsCheaperReads = true;
  knowsStopped = true;
  refusesAfter = false;
  conversation = [message("m3"), message("m2"), message("m1")];
  setSignedInPerson("ada");
});
afterAll(() => {
  server.stop(true);
});

/** Both servers: one with #2656's reads, one from before them. */
const SERVERS = [
  ["a server with the cheaper reads", true],
  ["a server from before them", false],
] as const;

describe.each(SERVERS)("on %s", (_name, knows) => {
  beforeEach(() => {
    knowsCheaperReads = knows;
  });

  test("Needs you asks only for the tasks that wait on the person, and shows only those, in its order", async () => {
    const waiting = await queries.waitingTasks().queryFn();
    expect(asked().sort()).toEqual([
      "/tasks?limit=100&status=ready_for_review&status=needs_input&status=failed",
      "/tasks?limit=100&status=stopped",
    ]);
    expect(waiting.map((each) => each.id)).toEqual([
      "review",
      "review-older",
      "question",
      "broke",
      "halted",
    ]);
  });

  /*
   * FOUND FUSING THE RUN GUARD FOLLOW-UP (2026-12-09): asked with `stopped` among the others, a
   * server with the status filter but from before `stopped` refused the whole list, and Needs you
   * showed nothing. `stopped` is asked for on its own, and that refusal means none.
   */
  test("Needs you still shows what waits on the person on a server from before stopped", async () => {
    knowsStopped = false;
    const waiting = await queries.waitingTasks().queryFn();
    expect(waiting.map((each) => each.id)).toEqual(
      knows
        ? ["review", "review-older", "question", "broke"]
        : ["review", "review-older", "question", "broke", "halted"],
    );
  });

  test("a Bot's page asks for that Bot's routines and check-in items, and shows only that Bot's", async () => {
    const routines = await queries.botRoutines("ada").queryFn();
    const items = await queries.botCheckIns("ada").queryFn();
    expect(asked()).toEqual([
      "/routines?limit=100&botId=ada",
      "/check-in-items?limit=100&botId=ada",
    ]);
    expect(routines.map((each) => each.id)).toEqual(["r_ada_1", "r_ada_2"]);
    expect(items.map((each) => each.id)).toEqual(["c_ada"]);
  });

  test("a routine is read on its own, and one that isn't there is null without reading the list", async () => {
    expect((await queries.routine("r_ada_2").queryFn())?.name).toBe("Evening");
    expect(await queries.routine("r_gone").queryFn()).toBeNull();
    expect(asked()).toEqual(
      knows
        ? ["/routines/r_ada_2", "/routines/r_gone"]
        : // An address that takes only PATCH and DELETE: the list, as before getRoutine.
          [
            "/routines/r_ada_2",
            "/routines?limit=100",
            "/routines/r_gone",
            "/routines?limit=100",
          ],
    );
  });

  test("a Bot's screen asks for a JPEG as wide as the phone draws it, and draws the answer in its own type", async () => {
    // An iPhone 15: 393 points wide at 3 pixels a point.
    const frame = await getComputerScreenshot(
      ORGANIZATION_ID,
      "ada",
      screenshotAsk(393, 3),
    );
    expect(asked()).toEqual([
      "/computers/ada/screenshot?format=jpeg&quality=70&maxWidth=1179",
    ]);
    if (!("base64" in frame)) throw new Error("no frame");
    expect(frameUri(frame)).toBe(
      knows ? "data:image/jpeg;base64,AAAA" : "data:image/png;base64,AAAA",
    );
  });
});

test("however wide the phone, the screenshot asked for is 64 to 1920 pixels wide", () => {
  expect(screenshotAsk(1366, 2).maxWidth).toBe(1920);
  expect(screenshotAsk(10, 1).maxWidth).toBe(64);
  expect(screenshotAsk(412, 2.625).maxWidth).toBe(1082);
});

describe("a routine's runs, read a page at a time", () => {
  const runs = () =>
    pagesOptions({
      queryKey: ["routines", "r_ada_1", "runs"],
      readPage: async (page) => {
        const answer = await listRoutineRuns(ORGANIZATION_ID, "r_ada_1", page);
        return { items: answer.runs, nextCursor: answer.nextCursor };
      },
    });

  test("open on the first 50; Load more reads the next 50; a change reads again only the pages shown, never all 120", async () => {
    const client = new QueryClient();
    const observer = new InfiniteQueryObserver(client, runs());
    const stop = observer.subscribe(() => {});
    await client.fetchInfiniteQuery(runs());
    expect(PAGE_SIZE).toBe(50);
    expect(asked()).toEqual(["/routines/r_ada_1/runs?limit=50"]);
    expect(observer.getCurrentResult().hasNextPage).toBe(true);

    seen.length = 0;
    await observer.fetchNextPage();
    expect(asked()).toEqual(["/routines/r_ada_1/runs?limit=50&cursor=50"]);
    expect(
      observer.getCurrentResult().data?.pages.flatMap((p) => p.items),
    ).toHaveLength(100);

    // The socket says the routine changed (./live-updates.ts: readAgain).
    seen.length = 0;
    await client.invalidateQueries({ queryKey: [...KINDS.routines] });
    expect(asked()).toEqual([
      "/routines/r_ada_1/runs?limit=50",
      "/routines/r_ada_1/runs?limit=50&cursor=50",
    ]);
    stop();
    client.clear();
  });
});

describe("the Bots' list, for names and orbs on every screen", () => {
  test("screens opening on it within ten minutes read it once; the socket saying a Bot changed reads it again", async () => {
    const client = new QueryClient();
    for (let screen = 0; screen < 5; screen++)
      await client.fetchQuery(queries.bots());
    expect(asked()).toEqual(["/bots?limit=100"]);

    await client.invalidateQueries({ queryKey: [...KINDS.bots] });
    await client.fetchQuery(queries.bots());
    expect(asked()).toEqual(["/bots?limit=100", "/bots?limit=100"]);
    client.clear();
  });
});

describe("a conversation brought up to date", () => {
  const read = (held?: Awaited<ReturnType<typeof readNewestPage>>) =>
    readNewestPage("c1", { botId: "ada", limit: 50 }, held);

  test("asks only for what was said after the newest settled message, and puts it in front", async () => {
    const held = await read();
    conversation = [message("m5", "streaming"), message("m4"), ...conversation];
    seen.length = 0;
    const now = await read(held);
    expect(asked()).toEqual([
      "/conversations/c1/messages?botId=ada&limit=50&after=m3&reportAfter=true",
    ]);
    expect(now.messages.map((each) => each.id)).toEqual([
      "m5",
      "m4",
      "m3",
      "m2",
      "m1",
    ]);

    // The reply still being written is asked for again, with everything after it: `after` is m4, not m5.
    conversation = [message("m5"), ...conversation.slice(1)];
    seen.length = 0;
    const settled = await read(now);
    expect(asked()).toEqual([
      "/conversations/c1/messages?botId=ada&limit=50&after=m4&reportAfter=true",
    ]);
    expect(settled.messages.find((each) => each.id === "m5")?.status).toBe(
      "completed",
    );
  });

  test("nothing new keeps the very list held, so nothing on screen redraws", async () => {
    const held = await read();
    expect(await read(held)).toBe(held);
  });

  test("a server from before `after` answers the newest page, taken whole, in one read", async () => {
    knowsCheaperReads = false;
    const held = await read();
    conversation = [message("m4"), ...conversation];
    seen.length = 0;
    const now = await read(held);
    expect(asked()).toEqual([
      "/conversations/c1/messages?botId=ada&limit=50&after=m3&reportAfter=true",
    ]);
    expect(now.messages.map((each) => each.id)).toEqual([
      "m4",
      "m3",
      "m2",
      "m1",
    ]);
  });

  test("a server from before reportAfter that refuses `after` gets the newest page read whole", async () => {
    const held = await read();
    refusesAfter = true;
    seen.length = 0;
    await read(held);
    expect(asked()).toEqual([
      "/conversations/c1/messages?botId=ada&limit=50&after=m3&reportAfter=true",
      "/conversations/c1/messages?botId=ada&limit=50",
    ]);
  });

  test("a message the server no longer holds is answered with the newest page, in one read and no refusal", async () => {
    const held = await read();
    // m3, the newest settled message held, was deleted since.
    conversation = [
      message("m4"),
      ...conversation.filter((each) => each.id !== "m3"),
    ];
    seen.length = 0;
    const now = await read(held);
    expect(asked()).toEqual([
      "/conversations/c1/messages?botId=ada&limit=50&after=m3&reportAfter=true",
    ]);
    expect(now.messages.map((each) => each.id)).toEqual(["m4", "m2", "m1"]);
  });
});
