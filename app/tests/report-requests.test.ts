import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  jest,
  test,
} from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { channelQueryOptions } from "@/lib/channels/queries";
import { REQUESTS_AT_ONCE } from "@/lib/client";
import { recordResultAction } from "@/lib/product-telemetry";
import { queryClient } from "@/query-client";

/**
 * A REPORT NOBODY WAITS ON NEVER HOLDS THE PAGE'S READS, AND IS SENT ONCE.
 *
 * SEEN IN REAL USE (2 Jan 2027): reloading a job's conversation with its Computer open, the "answer
 * viewed" report (product-events) got no answer for 60 seconds. It held one of the page's
 * `REQUESTS_AT_ONCE` places all that time, so the screen's reads went out three at a time (the
 * conversation list took 8 seconds), and the page never went quiet. Every report the app sends
 * (answer viewed or copied, the app opened, onboarding steps, app errors, nudges, a Desktop
 * installation) went the same way: no time limit, and a 409 "still in progress" asked again for up
 * to a minute.
 *
 * How analytics SDKs send theirs (read 2 Jan 2027): never waited on, each send given up after a few
 * seconds (posthog-js-lite 10 s, Segment analytics-next 5 s), and not asked again by the page.
 *
 * Through the app's real senders, its client and request limiter, to a stand-in server that answers
 * only when told and, like a real fetch, gives a request up when its signal is aborted.
 */

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
const ORGANIZATION = "/api/v2/organizations/default";
const EVENTS = `${ORGANIZATION}/product-events`;
/** How long a report may go unanswered once sent (`REPORT_TIME_LIMIT_MS`, lib/api/request.ts). */
const REPORT_TIME_LIMIT_MS = 10_000;

type Sent = {
  method: string;
  path: string;
  priority: RequestInit["priority"];
  keepalive: boolean | undefined;
};

/**
 * Reads answered only when told; every POST to `EVENTS` answered by `events` (undefined: never). A
 * request in flight is given up when its signal is aborted, as `fetch` gives it up.
 */
function server(events?: () => Response) {
  const sent: Sent[] = [];
  const held: { path: string; answer: () => void }[] = [];
  let inFlight = 0;
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      sent.push({
        method,
        path,
        priority: init?.priority,
        keepalive: init?.keepalive,
      });
      inFlight += 1;
      return new Promise<Response>((resolve, reject) => {
        const done = (settle: () => void) => {
          inFlight -= 1;
          settle();
        };
        init?.signal?.addEventListener(
          "abort",
          () => done(() => reject(init.signal?.reason)),
          { once: true },
        );
        if (method === "POST" && path === EVENTS) {
          if (events) done(() => resolve(events()));
          return;
        }
        held.push({
          path,
          answer: () =>
            done(() =>
              resolve(
                NativeResponse.json(
                  { conversation: { id: path.split("/").at(-1) } },
                  { status: 200 },
                ),
              ),
            ),
        });
      });
    },
    { preconnect: () => undefined },
  );
  return {
    sent,
    /** Requests reaching the server that are still unanswered. */
    inFlight: () => inFlight,
    /** Reads (anything but the report) reaching the server that are still unanswered. */
    readsInFlight: () => held.length,
    async answerAll() {
      for (const one of held.splice(0)) one.answer();
      await settle();
    },
  };
}

async function settle() {
  for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
}

/** A read asked as a screen asks it: through the app's client, its failure kept to itself. */
function ask(id: string) {
  void queryClient
    .fetchQuery({ ...channelQueryOptions(id), retry: false })
    .catch(() => undefined);
}

const viewed = { threadId: "thread_seen", messageId: "message_seen" };

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
  queryClient.clear();
});
afterAll(() => GlobalRegistrator.unregister());

test("a report that gets no answer frees its place by its time limit, and the screen's reads go on at the page's full width", async () => {
  const stand = server();
  // The answer on screen is reported the moment it shows, before the screen's reads are asked.
  void recordResultAction("result_viewed", viewed);
  await settle();
  expect(stand.sent.map((one) => one.path)).toEqual([EVENTS]);

  // More of the screen's reads than the page sends at once.
  for (const id of ["a", "b", "c", "d", "e", "f"]) ask(`channel_${id}`);
  await settle();
  // The report holds one place while it waits for its answer.
  expect(stand.readsInFlight()).toBe(REQUESTS_AT_ONCE - 1);

  // Past the report's time limit it is given up, and its place goes to the screen.
  jest.advanceTimersByTime(REPORT_TIME_LIMIT_MS);
  await settle();
  expect(stand.readsInFlight()).toBe(REQUESTS_AT_ONCE);
  expect(stand.inFlight()).toBe(REQUESTS_AT_ONCE);

  // Sent once: given up, it is not asked again.
  jest.advanceTimersByTime(60_000);
  await settle();
  expect(stand.sent.filter((one) => one.path === EVENTS)).toHaveLength(1);
  await stand.answerAll();
  await stand.answerAll();
});

test("a report goes after what the screen shows, with keepalive, and is not asked again while the server says it is in progress", async () => {
  // The same write still being made, as the server says for a repeated Idempotency-Key.
  const stand = server(() =>
    NativeResponse.json(
      {
        type: "about:blank",
        status: 409,
        code: "IDEMPOTENCY_IN_PROGRESS",
        detail: "This write is still being made.",
      },
      { status: 409, headers: { "retry-after": "1" } },
    ),
  );
  void recordResultAction("result_copied", viewed);
  await settle();
  // A minute of the waits a write still in progress is asked again after.
  for (let second = 0; second < 60; second += 1) {
    jest.advanceTimersByTime(1_000);
    await settle();
  }
  const reports = stand.sent.filter((one) => one.path === EVENTS);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toMatchObject({ priority: "low", keepalive: true });
});

/*
 * EVERY REPORT OPERATION IS SENT AS A REPORT. The generated report operations (api/openapi.yaml's
 * product events, lib/api/generated/product-events) are found here from the generated file itself, so
 * one added later is held to the same rule; each call of one in the app's source must say
 * `report: true` (`sendReport`, lib/api/request.ts).
 */
const SOURCE = join(import.meta.dir, "..", "src");
const GENERATED = join(SOURCE, "lib", "api", "generated");

function sourceFiles(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (path === GENERATED) return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** The text of a call's arguments, from its opening parenthesis to the one that closes it. */
function argumentsAt(text: string, open: number): string {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === "(") depth += 1;
    else if (text[at] === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(open, at + 1);
    }
  }
  return text.slice(open);
}

test("every call of a report operation in the app sends it as a report", () => {
  const generated = readFileSync(
    join(GENERATED, "product-events", "product-events.ts"),
    "utf8",
  );
  const operations = [
    ...generated.matchAll(/export const (record\w+) = async/g),
  ].map((match) => match[1] ?? "");
  expect(operations.length).toBeGreaterThan(0);

  const calls: string[] = [];
  const notReports: string[] = [];
  for (const file of sourceFiles(SOURCE)) {
    const text = readFileSync(file, "utf8");
    for (const operation of operations)
      for (const match of text.matchAll(
        new RegExp(`\\b${operation}\\s*\\(`, "g"),
      )) {
        const place = `${file.slice(SOURCE.length + 1)} ${operation}`;
        calls.push(place);
        const open = (match.index ?? 0) + match[0].length - 1;
        if (!/\breport:\s*true\b/.test(argumentsAt(text, open)))
          notReports.push(place);
      }
  }
  // The app sends reports: this scan finds them.
  expect(calls.length).toBeGreaterThan(0);
  expect(notReports).toEqual([]);
});
