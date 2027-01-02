import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { MutationObserver, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { InboxRow } from "@/components/inbox/row";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import type {
  BotRequest,
  BotRequestReceipt,
  TaskListEntry,
} from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { inboxKeys, useInbox } from "@/lib/inbox/queries";
import {
  applyEveryHint,
  applyHint,
  parseDataChanged,
} from "@/lib/live/apply-hints";
import { takeOverMutationOptions } from "@/lib/main-chat/mutations";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { answeredHere } from "@/lib/requests/answered-here";
import {
  answerRequestMutationOptions,
  giveFileMutationOptions,
} from "@/lib/requests/mutations";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";
import { SIGNED_IN, signedInForEachTest } from "./signed-in";

/**
 * A CLOSED REQUEST SAYS HOW IT CLOSED, WHEREVER IT SHOWED.
 *
 * The server writes a receipt on every request when it stops waiting: who answered, where, when, what
 * came of it, and, where a late answer from the app changed the outcome after the work was stopped,
 * when it was corrected. The app never drew it: a request answered on a phone, in Slack or by the
 * server after a stop vanished from the dock, and Inbox said only "answered somewhere else".
 *
 * Real: the dock, Inbox's reads and rows, the generated client, the query cache, the hint that reads
 * requests again (`applyHint`, and `applyEveryHint` as a reconnect does). The server is faked at the
 * HTTP boundary, answering as the API says it does (api/openapi/requests.yaml).
 */
const ORG = "*/api/v2/organizations/:organizationId";
const BOT = "ledger";
const HERE = "conv-here";
const ME = "sam";
signedInForEachTest({ ...SIGNED_IN, id: ME });

let open: BotRequest[] = [];
let closed: BotRequest[] = [];
let entries: TaskListEntry[] = [];
const written: string[] = [];

const server = setupServer(
  http.get(`${ORG}/people/me/requests`, ({ request }) => {
    const state = new URL(request.url).searchParams.get("state");
    const requests = state === "closed" ? closed : open;
    return HttpResponse.json({
      requests,
      counts: { open: open.length, later: 0 },
      nextCursor: null,
    });
  }),
  http.get(`${ORG}/people/me/requests/:id`, ({ params }) => {
    const found = [...open, ...closed].find((one) => one.id === params.id);
    return found
      ? HttpResponse.json(found)
      : HttpResponse.json(
          { type: "about:blank", title: "Not found", status: 404 },
          { status: 404 },
        );
  }),
  http.post(`${ORG}/people/me/requests/:id/answer`, ({ params }) => {
    written.push(String(params.id));
    const was = open.find((one) => one.id === params.id);
    if (!was) return new HttpResponse(null, { status: 404 });
    const answered = closedCopy(was, {
      closedAt: "2026-12-31T10:30:00.000Z",
      answeredBy: ME,
      via: "app",
      answer: { response: "Yes" },
      version: 1,
      reason: null,
      outcome: "done",
      message: null,
    });
    open = open.filter((one) => one.id !== was.id);
    closed = [answered, ...closed];
    return HttpResponse.json(answered);
  }),
  http.get(`${ORG}/people/me/task-list`, () =>
    HttpResponse.json({
      entries,
      counts: { needsYou: 0, beingHandled: 0, done: entries.length, now: 0 },
      unavailable: [],
      day: null,
      nextCursor: null,
    }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  server.listen({ onUnhandledRequest: "bypass" });
});
beforeEach(() => {
  open = [];
  closed = [];
  entries = [];
  written.length = 0;
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  queryClient.clear();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function request(over: Partial<BotRequest> & { id: string }): BotRequest {
  return {
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT,
    askingBotId: BOT,
    conversationId: HERE,
    askedFor: ME,
    canAnswer: true,
    answeredIn: "here",
    subject: "Include drafts?",
    message: null,
    options: ["Yes", "No"],
    raisedAt: "2026-12-31T10:00:00.000Z",
    updatedAt: "2026-12-31T10:00:00.000Z",
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id: over.id },
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

/** The request as the server has it once it closed, with the receipt it wrote. */
function closedCopy(
  was: BotRequest,
  receipt: BotRequestReceipt,
  state: BotRequest["state"] = "answered",
): BotRequest {
  return {
    ...was,
    state,
    canAnswer: false,
    options: [],
    updatedAt: receipt.closedAt,
    receipt,
  };
}

test("an answer's receipt and retry key belong to the person who sent it", async () => {
  const asking = request({ id: "shared", toolCallId: "call-1" });
  const keys: (string | null)[] = [];
  const pending = Promise.withResolvers<void>();
  server.use(
    http.post(`${ORG}/people/me/requests/:id/answer`, async ({ request }) => {
      keys.push(request.headers.get("Idempotency-Key"));
      await pending.promise;
      return HttpResponse.json({ ...asking, state: "answered" });
    }),
  );
  const answer = () =>
    new MutationObserver(queryClient, answerRequestMutationOptions(queryClient))
      .mutate({ request: asking, answer: { response: "Yes" } })
      .catch(() => undefined);
  const attempts: Promise<unknown>[] = [];
  try {
    attempts.push(answer(), answer());
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(answeredHere(asking)).toBe(true);

    queryClient.setQueryData(authKeys.currentUser(), {
      ...SIGNED_IN,
      id: "ben",
    });
    const alreadyAnswered = answeredHere(asking);
    attempts.push(answer());
    await waitFor(() => expect(keys).toHaveLength(3));
    expect({ alreadyAnswered, reusedKey: keys[2] === keys[0] }).toEqual({
      alreadyAnswered: false,
      reusedKey: false,
    });
    expect(keys[2]).toBeTruthy();
    expect(answeredHere(asking)).toBe(true);
    // The gate reads the same person again while their answer is going through.
    queryClient.setQueryData(authKeys.currentUser(), {
      ...SIGNED_IN,
      id: "ben",
      name: "Ben Ito",
    });
    pending.resolve();
    expect(await attempts[2]).toMatchObject({
      id: asking.id,
      state: "answered",
    });
  } finally {
    pending.resolve();
    await Promise.all(attempts);
  }
});

test("a late answer cannot replace a later person's read of the same request", async () => {
  const asking = request({ id: "shared" });
  const pending = Promise.withResolvers<void>();
  server.use(
    http.post(`${ORG}/people/me/requests/:id/answer`, async () => {
      written.push(asking.id);
      await pending.promise;
      return HttpResponse.json({ ...asking, state: "answered" });
    }),
  );
  const result = new MutationObserver(
    queryClient,
    answerRequestMutationOptions(queryClient),
  )
    .mutate({ request: asking, answer: { response: "Yes" } })
    .catch(() => undefined);
  try {
    await waitFor(() => expect(written).toEqual([asking.id]));
    // What the first person read of it is on the page as another person signs in.
    queryClient.setQueryData(requestKeys.one(asking.id), asking);
    queryClient.setQueryData(authKeys.currentUser(), {
      ...SIGNED_IN,
      id: "ben",
    });
    // The switch forgets every cached answer of the first person's: the next person reads it afresh.
    await waitFor(() =>
      expect(
        queryClient.getQueryData<BotRequest>(requestKeys.one(asking.id)),
      ).toBeUndefined(),
    );
    const fresh = { ...asking, version: 2, askedFor: "ben" };
    queryClient.setQueryData(requestKeys.one(asking.id), fresh);
    pending.resolve();
    await result;
    // The first person's late answer never takes the place of the next person's own read.
    expect(
      queryClient.getQueryData<BotRequest>(requestKeys.one(asking.id)),
    ).toEqual(fresh);
  } finally {
    pending.resolve();
    await result;
  }
});

for (const [move, back] of [
  ["organization", false],
  ["organization", true],
  ["account", false],
  ["account", true],
] as const) {
  test(`leaving a file request during upload never answers in a later ${move} visit (back: ${back})`, async () => {
    const before = currentOrganizationId();
    const upload = Promise.withResolvers<void>();
    const here = request({
      id: "board-deck",
      subject: "Which deck?",
      options: [],
      question: {
        id: "board-deck",
        botId: BOT,
        conversationBotId: BOT,
        threadId: "thread",
        question: "Which deck?",
        wants: "file",
        createdAt: "2026-12-31T10:00:00.000Z",
      },
    });
    open = [here];
    const uploads: string[] = [];
    server.use(
      http.post(
        `${ORG}/conversations/:channelId/attachments`,
        async ({ params }) => {
          uploads.push(String(params.organizationId));
          await upload.promise;
          return HttpResponse.json(
            {
              id: "deck",
              name: "board.txt",
              mimeType: "text/plain",
              sizeBytes: 5,
            },
            { status: 201 },
          );
        },
      ),
    );
    try {
      setCurrentOrganization("east");
      const given = new MutationObserver(
        queryClient,
        giveFileMutationOptions(queryClient),
      )
        .mutate({
          request: here,
          file: new File(["Board"], "board.txt", { type: "text/plain" }),
        })
        .then(
          () => "answered",
          () => "stopped",
        );
      await waitFor(() => expect(uploads).toEqual(["east"]));
      if (move === "organization") {
        setCurrentOrganization("west");
        if (back) setCurrentOrganization("east");
      } else {
        queryClient.setQueryData(authKeys.currentUser(), {
          ...SIGNED_IN,
          id: "ben",
        });
        if (back)
          queryClient.setQueryData(authKeys.currentUser(), {
            ...SIGNED_IN,
            id: ME,
          });
      }
      upload.resolve();
      const result = await given;
      expect(written).toEqual([]);
      expect(result).toBe("stopped");
      expect(
        queryClient.getQueryData(requestKeys.one(here.id)),
      ).toBeUndefined();
    } finally {
      upload.resolve();
      setCurrentOrganization(before);
    }
  });
}

test("a late answer cannot replace a fresh read after leaving and returning", async () => {
  const before = currentOrganizationId();
  const decision = Promise.withResolvers<void>();
  const asking = request({ id: "reports" });
  server.use(
    http.post(`${ORG}/people/me/requests/:id/answer`, async ({ params }) => {
      written.push(String(params.organizationId));
      await decision.promise;
      return HttpResponse.json({
        ...asking,
        state: "answered",
        canAnswer: false,
      });
    }),
  );
  try {
    setCurrentOrganization("east");
    const reply = new MutationObserver(
      queryClient,
      answerRequestMutationOptions(queryClient),
    )
      .mutate({ request: asking, answer: { response: "Yes" } })
      .catch(() => undefined);
    await waitFor(() => expect(written).toEqual(["east"]));
    setCurrentOrganization("west");
    setCurrentOrganization("east");
    const fresh = { ...asking, version: 2 };
    queryClient.setQueryData(requestKeys.one(asking.id), fresh);
    decision.resolve();
    await reply;
    expect(
      queryClient.getQueryData<BotRequest>(requestKeys.one(asking.id)),
    ).toEqual(fresh);
  } finally {
    decision.resolve();
    setCurrentOrganization(before);
  }
});

function drawAt(page: () => ReactNode) {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  queryClient.setQueryData(inboxKeys.offers(organization), {
    inbox: true,
    later: true,
    restore: true,
  });
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: page,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/channel/${HERE}`] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** A conversation's dock, as channel-chat.tsx draws it. */
function Dock() {
  const dock = useRequestDock({
    conversationId: HERE,
    botId: BOT,
    botName: "Ledger",
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
  });
  return <div>{dock.dock}</div>;
}

/** Inbox's rows, as inbox-page.tsx draws them: each with the closed request behind it. */
function InboxRows({ open: openRow }: { open?: string }) {
  const inbox = useInbox({ receipts: true });
  const rows = inbox.list.data?.entries ?? [];
  return (
    <>
      {rows.map((entry) => (
        <InboxRow
          closed={inbox.closedOf.get(entry.id)}
          entry={entry}
          expanded={entry.id === openRow}
          key={entry.id}
          onCollapse={() => {}}
          onToggle={() => {}}
          request={inbox.requestOf.get(entry.id)}
        />
      ))}
    </>
  );
}

function receiptIn(scope: HTMLElement, requestId: string): HTMLElement {
  const found = within(scope)
    .getAllByRole("group")
    .find(
      (one) =>
        one.getAttribute("data-slot") === "request-receipt" &&
        one.getAttribute("data-request-id") === requestId,
    );
  if (!found) throw new Error(`no receipt for ${requestId}`);
  return found;
}

test("a request answered somewhere else leaves the dock with its receipt: who, where, when, what came of it", async () => {
  const first = request({ id: "q-first", subject: "Include drafts?" });
  const second = request({ id: "q-second", subject: "Which quarter?" });
  open = [first, second];
  const view = drawAt(() => <Dock />);
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await within(dock).findByRole("heading", { name: "Include drafts?" });

  // Answered in Slack; the server says requests changed.
  const receipt: BotRequestReceipt = {
    closedAt: "2026-12-31T10:20:00.000Z",
    answeredBy: ME,
    via: "slack",
    answer: { response: "Yes" },
    version: 1,
    reason: null,
    outcome: "done",
    message: null,
    organizationId: "org",
    botId: BOT,
    taskId: null,
    runId: null,
  };
  open = [second];
  closed = [closedCopy(first, receipt)];
  act(() => applyHint(queryClient, { changed: ["requests"] }));

  const shown = await waitFor(() => receiptIn(dock, "q-first"));
  expect(shown.getAttribute("data-state")).toBe("answered");
  expect(shown.getAttribute("data-via")).toBe("slack");
  expect(shown.getAttribute("data-outcome")).toBe("done");
  expect(shown.hasAttribute("data-corrected")).toBe(false);
  expect(shown.querySelector("time")?.getAttribute("dateTime")).toBe(
    receipt.closedAt,
  );
  // What still waits is still there to answer.
  within(dock).getByRole("heading", { name: "Which quarter?" });

  // Put away, it is gone; the other request stays.
  const strip = shown.closest<HTMLElement>("[data-slot='request-receipts']");
  if (!strip) throw new Error("no receipts strip");
  await userEvent
    .setup({ document })
    .click(within(strip).getByRole("button", { name: "Dismiss receipt" }));
  await waitFor(() =>
    expect(dock.querySelector("[data-slot='request-receipt']")).toBeNull(),
  );
  within(dock).getByRole("heading", { name: "Which quarter?" });
});

/*
 * A REQUEST OPENBOT CLOSED SAYS WHY, NEVER "DISMISSED · OUTCOME UNKNOWN". People taking over a job
 * saw its question leave the dock as "Dismissed", a put-down they never made, with "Outcome unknown"
 * under it, though nobody answered it. Each reason OpenBot closes a request for has its own words,
 * and one nobody answered has no outcome line.
 */
test("a request OpenBot closed leaves the dock saying why, with no outcome line", async () => {
  const reasons = {
    taken_over: "Closed when you took over",
    run_ended: "Closed when its work ended",
    changed: "Closed when you changed its work",
  } as const;
  const asked = Object.keys(reasons).map((reason) =>
    request({ id: `q-${reason}`, subject: `Which stage for ${reason}?` }),
  );
  const waiting = request({ id: "q-waiting", subject: "Which quarter?" });
  open = [waiting, ...asked];
  const view = drawAt(() => <Dock />);
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await within(dock).findByRole("heading", { name: "Which quarter?" });

  open = [waiting];
  closed = asked.map((one, index) =>
    closedCopy(
      one,
      {
        closedAt: `2026-12-31T10:2${index}:00.000Z`,
        answeredBy: null,
        via: null,
        version: null,
        reason: Object.keys(reasons)[index] as keyof typeof reasons,
        outcome: "unknown",
        message: null,
      },
      "withdrawn",
    ),
  );
  act(() => applyHint(queryClient, { changed: ["requests"] }));

  for (const [reason, words] of Object.entries(reasons)) {
    const shown = await waitFor(() => receiptIn(dock, `q-${reason}`));
    expect({
      state: shown.getAttribute("data-state"),
      via: shown.getAttribute("data-via"),
      name: shown.getAttribute("aria-label"),
    }).toEqual({ state: "withdrawn", via: "none", name: words });
    expect(shown.textContent).not.toContain("Outcome unknown");
    expect(shown.textContent).not.toContain("Dismissed");
  }
});

/*
 * LIVE, NOT ON A RELOAD (staging, 2 Jan 2027: after Take over, the job's question stayed in the dock
 * with its chips and Stop until a reload). The take over is this tab's own write, and what closes the
 * question is the server's, heard as the frame the person's live stream sends once it has closed it
 * (server-wiring.integration.test.ts in the backend proves the server sends it). Read through the
 * socket's own parse (`parseDataChanged`), with the take over's answer landing beside it: the card
 * leaves and the receipt says it closed when they took over, without a reload.
 */
test("a job's question the person took over leaves the dock live, on the live stream's word, saying they took over", async () => {
  const asked = request({
    id: "q-venue",
    subject: "Lisbon or Porto?",
    options: ["Lisbon", "Porto"],
  });
  open = [asked];
  let run = 0;
  server.use(
    http.post(`${ORG}/conversations/:id/take-over`, ({ params }) => {
      run += 1;
      return HttpResponse.json({
        conversationId: String(params.id),
        driver: "person",
        tookOver: true,
        run,
      });
    }),
  );
  const view = drawAt(() => <Dock />);
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await within(dock).findByRole("heading", { name: "Lisbon or Porto?" });

  // The take over answers once the server has closed the question, as it does (channels/drivers.ts).
  open = [];
  closed = [
    closedCopy(
      asked,
      {
        closedAt: "2026-12-31T10:20:00.000Z",
        answeredBy: null,
        via: null,
        version: null,
        reason: "taken_over",
        outcome: "unknown",
        message: null,
      },
      "withdrawn",
    ),
  ];
  await act(() =>
    new MutationObserver(
      queryClient,
      takeOverMutationOptions(queryClient),
    ).mutate({ conversationId: HERE, expectedRun: 0 }),
  );
  // The frame the live stream sends for it (channels/data-changed.ts `announceInboxChanged`).
  const hint = parseDataChanged(
    JSON.stringify({
      changed: ["approvals", "needsYou", "activity", "requests"],
      organizationId: currentOrganizationId(),
    }),
    currentOrganizationId(),
  );
  expect(hint).not.toBeNull();
  act(() => {
    if (hint) applyHint(queryClient, hint);
  });

  // The dock is drawn anew once nothing waits in it: read it again.
  const now = () => view.getByRole("region", { name: "Pending requests" });
  const shown = await waitFor(() => receiptIn(now(), "q-venue"));
  expect({
    asking: within(now()).queryByRole("heading", { name: "Lisbon or Porto?" }),
    state: shown.getAttribute("data-state"),
    name: shown.getAttribute("aria-label"),
  }).toEqual({
    asking: null,
    state: "withdrawn",
    name: "Closed when you took over",
  });
  expect(shown.textContent).not.toContain("Dismissed");
});

test("a request answered in this dock folds away without a receipt of its own", async () => {
  open = [
    request({ id: "q-mine", subject: "Include drafts?" }),
    request({ id: "q-other", subject: "Which quarter?" }),
  ];
  const view = drawAt(() => <Dock />);
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await within(dock).findByRole("heading", { name: "Include drafts?" });
  await userEvent
    .setup({ document })
    .click(within(dock).getByRole("button", { name: "Yes" }));
  await waitFor(() => expect(written).toEqual(["q-mine"]));
  act(() => applyHint(queryClient, { changed: ["requests"] }));
  await within(dock).findByRole("heading", { name: "Which quarter?" });
  await act(() => settleReactWork());
  expect(dock.querySelector("[data-slot='request-receipt']")).toBeNull();
});

test("an outcome the app corrected after the work was stopped says so, read again on reconnect", async () => {
  const approval = request({
    id: "a-send",
    kind: "approval",
    subject: "Send the invoice to Acme",
    options: [],
    allowedDecisions: ["allow_once", "deny"],
    source: { kind: "approval", id: "a-send" },
  });
  open = [approval, request({ id: "q-left" })];
  const view = drawAt(() => <Dock />);
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await within(dock).findByRole("heading", {
    name: "Send the invoice to Acme",
  });

  // Allowed on the phone; the work was stopped while it ran, and the app said later that it went out.
  // Written while this tab's socket was down: it arrives with the reconnect's read of everything.
  const receipt: BotRequestReceipt = {
    closedAt: "2026-12-31T10:05:00.000Z",
    answeredBy: ME,
    via: "app",
    answer: { decision: "allow_once" },
    version: 1,
    reason: null,
    outcome: "done",
    message: "The invoice went out after the work was stopped.",
    actionId: "act-1",
    correctedAt: "2026-12-31T10:09:00.000Z",
  };
  open = [request({ id: "q-left" })];
  closed = [closedCopy(approval, receipt)];
  act(() => applyEveryHint(queryClient));

  const shown = await waitFor(() => receiptIn(dock, "a-send"));
  expect(shown.getAttribute("data-outcome")).toBe("done");
  expect(shown.getAttribute("data-via")).toBe("app");
  expect(shown.hasAttribute("data-corrected")).toBe(true);
  const times = [...shown.querySelectorAll("time")].map((one) =>
    one.getAttribute("dateTime"),
  );
  expect(times).toEqual([receipt.closedAt, receipt.correctedAt ?? ""]);
});

test("Inbox draws how each closed row closed, on the row and in what opens under it", async () => {
  const entry = (
    id: string,
    kind: "approval" | "question",
    state: TaskListEntry["state"],
  ) =>
    ({
      id: `${kind}:${id}`,
      kind,
      sourceId: id,
      state,
      speed: "today",
      rank: 0,
      title: `Row ${id}`,
      detail: null,
      ask: kind,
      bots: [],
      taskId: null,
      conversationId: null,
      link: null,
      sourceApp: null,
      waitingOn: null,
      looksDone: null,
      returnedAt: null,
      raisedAt: "2026-12-31T09:00:00.000Z",
      updatedAt: "2026-12-31T10:00:00.000Z",
      doneAt: "2026-12-31T10:00:00.000Z",
      pausedRun: null,
      feedback: null,
    }) as TaskListEntry;
  entries = [
    entry("appr-teams", "approval", "done"),
    entry("q-stopped", "question", "needs_you"),
  ];
  closed = [
    closedCopy(
      request({
        id: "r-teams",
        kind: "approval",
        source: { kind: "approval", id: "appr-teams" },
      }),
      {
        closedAt: "2026-12-31T09:40:00.000Z",
        answeredBy: ME,
        via: "teams",
        answer: { decision: "allow_once" },
        version: 1,
        reason: null,
        outcome: "not_done",
        message: "Acme's mailbox refused it.",
      },
    ),
    closedCopy(
      request({
        id: "r-stopped",
        source: { kind: "question", id: "q-stopped" },
      }),
      {
        closedAt: "2026-12-31T09:50:00.000Z",
        answeredBy: null,
        via: null,
        version: null,
        reason: "stopped",
        outcome: "unknown",
        message: null,
      },
      "withdrawn",
    ),
  ];

  const view = drawAt(() => <InboxRows open="question:q-stopped" />);
  const row = await view.findByRole("article", { name: "Row appr-teams" });
  const onRow = await waitFor(() => receiptIn(row, "r-teams"));
  expect(onRow.getAttribute("data-variant")).toBe("line");
  expect(onRow.getAttribute("data-via")).toBe("teams");
  expect(onRow.getAttribute("data-outcome")).toBe("not_done");
  expect(onRow.querySelector("time")?.getAttribute("dateTime")).toBe(
    "2026-12-31T09:40:00.000Z",
  );

  // A row still listed as waiting whose request the server closed when its work stopped: what opens
  // under it says so, and offers no answer.
  const stale = view.getByRole("article", { name: "Row q-stopped" });
  const opened = within(stale).getByRole("group", {
    name: "Answer · Row q-stopped",
  });
  const inPlace = await waitFor(() => receiptIn(opened, "r-stopped"));
  expect(inPlace.getAttribute("data-variant")).toBe("full");
  expect(inPlace.getAttribute("data-state")).toBe("withdrawn");
  expect(inPlace.getAttribute("data-via")).toBe("none");
  expect(within(opened).queryByRole("textbox")).toBeNull();
});

/**
 * A HELPER'S REQUEST SAYS WHO ASKS, THROUGH WHOM, AND AS WHICH ACCOUNT.
 *
 * Work a Bot handed to another comes back through the Bot the person talks to, to its dock and to
 * Inbox. The server says both Bots (`askingBotId`, `botId`) and, in its subject, the account where the
 * person holds several. The dock named only the conversation's own Bot, as if it asked, and Inbox named
 * only the Bot asking.
 */
test("a helper's request names the Bot asking and the Bot it came through, in the dock and on Inbox, with the account in what it asks", async () => {
  const HELPER = "designer";
  const HOME = "dana.home@gmail.example";
  const subject = `Send email from ${HOME} on Gmail`;
  // The person's Bots, as their roster lists them.
  const bot = (id: string, name: string) => ({ id, name }) as AgentProfile;
  queryClient.setQueryData(agentKeys.list(false), [
    bot(BOT, "Ledger"),
    bot(HELPER, "Designer"),
  ]);
  queryClient.setQueryData(agentKeys.list(true), []);
  // No Chief of Staff: every row names its own Bot.
  queryClient.setQueryData(chiefOfStaffQueryOptions().queryKey, {
    chiefOfStaff: null,
  } as never);
  const asked = request({
    id: "r-helper",
    kind: "approval",
    botId: BOT,
    askingBotId: HELPER,
    subject,
    options: [],
    allowedDecisions: ["allow_once", "deny"],
    source: { kind: "approval", id: "appr-helper" },
  });
  open = [asked];
  entries = [
    {
      id: "approval:appr-helper",
      kind: "approval",
      sourceId: "appr-helper",
      state: "needs_you",
      speed: "now",
      rank: 0,
      title: subject,
      detail: null,
      ask: "approval",
      bots: [{ id: HELPER, name: "Designer", role: "holder" }],
      taskId: null,
      conversationId: HERE,
      link: null,
      sourceApp: null,
      waitingOn: null,
      looksDone: null,
      returnedAt: null,
      raisedAt: "2026-12-31T10:00:00.000Z",
      updatedAt: "2026-12-31T10:00:00.000Z",
      doneAt: null,
      pausedRun: null,
      feedback: null,
    } as TaskListEntry,
  ];

  const view = drawAt(() => (
    <>
      <Dock />
      <InboxRows />
    </>
  ));
  const dock = await view.findByRole("region", { name: "Pending requests" });
  // The card, by what it asks: the account it acts as is in it.
  const card = await within(dock).findByRole("article", { name: subject });
  expect(within(card).getByRole("heading").textContent).toContain(HOME);
  // Above it, the Bot asking and the Bot it came through, by their ids and their names.
  const source = await waitFor(() => {
    const found = card.querySelector<HTMLElement>(
      "[data-slot='request-source']",
    );
    expect(found?.textContent).toContain("Designer");
    return found as HTMLElement;
  });
  expect(source.getAttribute("data-asking-bot")).toBe(HELPER);
  expect(source.getAttribute("data-through-bot")).toBe(BOT);
  expect(source.textContent).toContain("Ledger");
  // It can be answered here: the person is the one it waits on.
  expect(within(card).getAllByRole("button").length).toBeGreaterThan(0);

  // Inbox's row says the same: the Bot asking, through the Bot the person talks to.
  const row = await waitFor(() => {
    const found = view
      .getAllByRole("article", { name: subject })
      .find((one) => one.hasAttribute("data-entry-key"));
    expect(found).toBeDefined();
    return found as HTMLElement;
  });
  const said = await waitFor(() => {
    const meta = row.querySelector<HTMLElement>("[data-through-bot]");
    expect(meta).not.toBeNull();
    return meta as HTMLElement;
  });
  expect(said.getAttribute("data-asking-bot")).toBe(HELPER);
  expect(said.getAttribute("data-through-bot")).toBe(BOT);
  expect(said.textContent).toContain("Designer");
  expect(said.textContent).toContain("Ledger");
});
