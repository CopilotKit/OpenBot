import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { MotionGlobalConfig } from "motion/react";
import { ChiefOfStaffTasks } from "@/components/chief-of-staff/tasks-tab";
import type {
  PausedRunAnswer,
  PausedRunAnsweredProblem,
  TaskListEntry,
  TaskListPage,
} from "@/lib/api/generated/model";
import { lookRunning, lookWaitsOnYou } from "@/lib/tasks-list/paused-run";
import { queryClient } from "@/query-client";
import { problemResponse, type SentRequest, sentRequest } from "./bots-api";
import { ORGANIZATION_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * EVERY PAUSED RUN LANDS IN NEEDS YOU WITH A WAY TO ANSWER. A run nobody was watching that paused at its
 * limit (a scheduled check, a Chief of Staff's look, a routine, a goal) is a card on the Tasks list with
 * its run (`pausedRun`). A scheduled check has no conversation to open, so before this its card's row
 * had no way to answer at all (FOUND 2026-12-11: its Answer button opened a conversation that doesn't
 * exist, so it drew nothing). Now Answer opens the run's own card under the row, and Keep going and Stop
 * here call answerPausedRun (api/openapi/tasks.yaml). The server is faked at the HTTP edge with the
 * shapes the spec gives; assertions are on roles, aria state, the request sent and the card's state.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  // The card folds its answers away as it settles: at once here, so what is left is what is drawn.
  MotionGlobalConfig.skipAnimations = true;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  MotionGlobalConfig.skipAnimations = false;
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const LIST = `${ORGANIZATION_PATH}/people/me/task-list`;
const RUN = "3f0c9a7e2b5d41c8a6e91d04b7f2c853";
const ANSWER = `${ORGANIZATION_PATH}/paused-runs/${RUN}/answer`;

/** A scheduled check that paused at its step limit, still getting somewhere, with no conversation. */
function pausedCard(given: Partial<TaskListEntry> = {}): TaskListEntry {
  return {
    id: "card:thread_7d2e:call_5b1f",
    kind: "card",
    sourceId: "thread_7d2e:call_5b1f",
    state: "needs_you",
    speed: "now",
    rank: 1,
    title: "Keep going?",
    detail: "Read 40 of the 120 renewal emails.",
    ask: "decision",
    bots: [{ id: "sales", name: "Sales", avatarSeed: null, role: "holder" }],
    taskId: null,
    conversationId: null,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: "2026-12-11T09:12:00Z",
    updatedAt: "2026-12-11T09:12:00Z",
    doneAt: null,
    pausedRun: {
      id: RUN,
      reason: "step_limit",
      verdict: "progressing",
      steps: 100,
      host: { kind: "check-in", title: "Renewals due this month" },
      summary: "Read 40 of the 120 renewal emails and drafted replies to 12.",
      found: null,
      repeated: null,
    },
    ...given,
  };
}

function page(entries: TaskListEntry[]): TaskListPage {
  return {
    entries,
    counts: { needsYou: entries.length, beingHandled: 0, done: 0, now: 1 },
    nextCursor: null,
  };
}

/**
 * The server: the Tasks list with `entries`, and the answer as `answer` says, held until `release` is
 * called so the press can be seen in flight. Every request is recorded.
 */
function serving(entries: TaskListEntry[], answer: () => Response) {
  const sent: SentRequest[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = sentRequest(input, init);
    sent.push(request);
    const path = request.path.split("?")[0];
    if (path === LIST) return Response.json(page(entries));
    if (path === ANSWER && request.method === "POST") {
      await held;
      return answer();
    }
    return problemResponse(404, "not served");
  }) as typeof fetch;
  return { sent, release };
}

function taken(choice: "keep_going" | "stop"): Response {
  return Response.json(
    {
      id: RUN,
      choice,
      answeredAt: "2026-12-11T09:20:00Z",
      conversationId: null,
    } satisfies PausedRunAnswer,
    { status: 202 },
  );
}

function refused(
  status: 409 | 410,
  code: string,
  extra: Partial<PausedRunAnsweredProblem> = {},
): Response {
  return Response.json(
    {
      type: `https://open.bot/errors/${code.toLowerCase().replaceAll("_", "-")}`,
      title: "Refused",
      status,
      detail: "Refused.",
      code,
      category: status === 409 ? "conflict" : "not_found",
      retryable: false,
      requestId: "req_test",
      traceId: "trace_test",
      ...extra,
    } satisfies PausedRunAnsweredProblem,
    {
      status,
      headers: { "content-type": "application/problem+json" },
    },
  );
}

async function draw() {
  const rootRoute = createRootRoute({
    component: () => (
      <ChiefOfStaffTasks page={{ chiefOfStaff: null, off: null }} />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** The paused run's row, opened with Answer: its card, the answers and the button that sends. */
async function openRow() {
  const view = await draw();
  const row = await waitFor(() => {
    const found = view.container.querySelector<HTMLElement>(
      `[data-paused-run="${RUN}"]`,
    );
    if (!found) throw new Error("no paused row yet");
    return found;
  });
  const answer = within(row).getByRole("button", { name: /^Answer/ });
  expect(answer.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(answer);
  expect(answer.getAttribute("aria-expanded")).toBe("true");
  const card = await waitFor(() => {
    const found = row.querySelector<HTMLElement>(
      '[data-slot="run-paused-card"]',
    );
    if (!found) throw new Error("card not open");
    return found;
  });
  // The panel Answer opens is the card's.
  const panel = document.getElementById(
    answer.getAttribute("aria-controls") ?? "",
  );
  expect(panel?.contains(card)).toBe(true);
  return { view, row, card };
}

const posts = (sent: SentRequest[]) =>
  sent.filter((request) => request.path.split("?")[0] === ANSWER);
const listReads = (sent: SentRequest[]) =>
  sent.filter((request) => request.path.split("?")[0] === LIST).length;

test("a paused check with no conversation is answered from its row: Keep going is sent once, busy while it goes, and the card settles as kept going", async () => {
  const server = serving([pausedCard()], () => taken("keep_going"));
  const { row, card } = await openRow();
  // No conversation to look at.
  expect(within(row).queryByRole("button", { name: "Look at it" })).toBeNull();
  // Still getting somewhere: Keep going is picked to start with, Stop here offered beside it.
  const keep = within(card).getByRole("radio", { name: "Keep going" });
  const stop = within(card).getByRole("radio", { name: "Stop here" });
  expect((keep as HTMLInputElement).checked).toBe(true);
  expect((stop as HTMLInputElement).checked).toBe(false);
  const send = within(card).getByRole("button", { name: "Keep going" });
  const readsBefore = listReads(server.sent);

  fireEvent.click(send);
  // In flight: the button says so to assistive tech and nothing can be pressed twice.
  await waitFor(() => expect(send.getAttribute("aria-busy")).toBe("true"));
  expect((send as HTMLButtonElement).disabled).toBe(true);
  expect((keep as HTMLInputElement).disabled).toBe(true);
  expect((stop as HTMLInputElement).disabled).toBe(true);

  server.release();
  await waitFor(() =>
    expect(card.getAttribute("data-answered")).toBe("keep_going"),
  );
  // The answers are gone: it is answered.
  await waitFor(() =>
    expect(within(card).queryAllByRole("radio")).toHaveLength(0),
  );
  // One answer, with its own key, saying Keep going.
  const sent = posts(server.sent);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.method).toBe("POST");
  expect(sent[0]?.body).toEqual({ choice: "keep_going" });
  expect(sent[0]?.key).toBeTruthy();
  // And the list is read again, so the row leaves Needs you.
  await waitFor(() =>
    expect(listReads(server.sent)).toBeGreaterThan(readsBefore),
  );
});

test("Stop here sends stop", async () => {
  const server = serving([pausedCard()], () => taken("stop"));
  const { card } = await openRow();
  fireEvent.click(within(card).getByRole("radio", { name: "Stop here" }));
  fireEvent.click(within(card).getByRole("button", { name: "Stop here" }));
  server.release();
  await waitFor(() => expect(card.getAttribute("data-answered")).toBe("stop"));
  expect(posts(server.sent)[0]?.body).toEqual({ choice: "stop" });
});

test("answered somewhere else first: a 409 settles the card as answered already, never as a failure, and reads the list again", async () => {
  const server = serving([pausedCard()], () =>
    refused(409, "PAUSED_RUN_ANSWERED", { choice: "keep_going" }),
  );
  const { card } = await openRow();
  const readsBefore = listReads(server.sent);
  fireEvent.click(within(card).getByRole("button", { name: "Keep going" }));
  server.release();
  await waitFor(() =>
    expect(card.getAttribute("data-answered")).toBe("before"),
  );
  await waitFor(() =>
    expect(within(card).queryAllByRole("radio")).toHaveLength(0),
  );
  expect(within(card).queryByRole("alert")).toBeNull();
  await waitFor(() =>
    expect(listReads(server.sent)).toBeGreaterThan(readsBefore),
  );
});

test("nothing left to carry on: a 410 settles the card as gone", async () => {
  const server = serving([pausedCard()], () => refused(410, "PAUSED_RUN_GONE"));
  const { card } = await openRow();
  fireEvent.click(within(card).getByRole("button", { name: "Keep going" }));
  server.release();
  await waitFor(() => expect(card.getAttribute("data-answered")).toBe("gone"));
  expect(within(card).queryByRole("alert")).toBeNull();
});

test("any other refusal keeps the answers and says why, to try again", async () => {
  const server = serving([pausedCard()], () => problemResponse(500, "Broke."));
  const { card } = await openRow();
  fireEvent.click(within(card).getByRole("button", { name: "Keep going" }));
  server.release();
  await waitFor(() => expect(within(card).getByRole("alert")).toBeTruthy());
  expect(card.getAttribute("data-answered")).toBeNull();
  expect(within(card).getAllByRole("radio")).toHaveLength(2);
});

test("a paused routine with a conversation also has Look at it, to its conversation", async () => {
  serving([pausedCard({ conversationId: "conv_renewals" })], () =>
    taken("keep_going"),
  );
  const { card } = await openRow();
  const look = within(card).getByRole("button", { name: "Look at it" });
  expect(look.getAttribute("href")).toBe("/channel/conv_renewals");
});

test("a check paused at its limit reads running with its id: it waits on the person and is not a look under way", () => {
  const paused = { outcome: "running", pausedRunId: RUN };
  expect(lookWaitsOnYou(paused)).toBe(true);
  expect(lookRunning(paused)).toBe(false);
  // A look under way, and one from a server before the id.
  for (const running of [
    { outcome: "running", pausedRunId: null },
    { outcome: "running" },
  ]) {
    expect(lookWaitsOnYou(running)).toBe(false);
    expect(lookRunning(running)).toBe(true);
  }
  expect(lookWaitsOnYou({ outcome: "quiet", pausedRunId: RUN })).toBe(false);
});

test("a card from a server before pausedRun still opens its conversation to answer", async () => {
  serving(
    [
      pausedCard({
        pausedRun: undefined,
        ask: "question",
        conversationId: "conv_scan",
      }),
    ],
    () => taken("keep_going"),
  );
  const view = await draw();
  const link = await view.findByRole("button", { name: /^Answer/ });
  expect(link.getAttribute("href")).toBe("/channel/conv_scan");
  expect(view.container.querySelector("[data-paused-run]")).toBeNull();
});
