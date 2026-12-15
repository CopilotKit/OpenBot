import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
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
import userEvent from "@testing-library/user-event";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { queryClock } from "./query-clock";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Enterprise history, against the API's own addresses and answers for listImportSyncs,
 * getImportSync, connectImportSync, pauseImportSync, runImportSync and disconnectImportSync, faked
 * at the fetch boundary. An admin connects Claude Enterprise or ChatGPT Enterprise with a key that
 * is never shown again, sees the last sync in plain words, pauses it, syncs now and disconnects.
 */
const { HistorySyncPage } = await import("@/routes/_authed/admin/history-sync");
const { HistorySyncSourcePage } = await import(
  "@/routes/_authed/admin/history-sync_.$source"
);
const { ADMIN_SECTIONS } = await import("@/components/admin/admin-sections");
const { historySyncBusy } = await import("@/lib/import-sync/queries");

const NativeResponse = globalThis.Response;

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BASE = "/api/v2/organizations/default/import-syncs";
const CLAUDE_KEY = "sk-ant-api01-compliance-not-a-real-key-RxIA";

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

type Source = "claude-enterprise" | "chatgpt-enterprise";

/** The syncs the fake server holds, by source. */
let syncs: Partial<Record<Source, Record<string, unknown>>>;
/** What the next connect answers, when a test wants it refused. */
let connectRefusal: { status: number; body: unknown } | null;
const writes: {
  method: string;
  path: string;
  body: unknown;
  idempotencyKey: string | null;
}[] = [];

function json(status: number, body: unknown) {
  return new NativeResponse(JSON.stringify(body), {
    status,
    headers: {
      "content-type":
        status >= 400 ? "application/problem+json" : "application/json",
    },
  });
}

function problem(status: number, code: string, detail: string) {
  return {
    type: `https://open.bot/errors/${code.toLowerCase()}`,
    title: detail,
    status,
    detail,
    code,
    category: status === 404 ? "not_found" : "conflict",
    retryable: false,
    requestId: "req_test",
    traceId: "trace_test",
  };
}

const NO_COUNTS = {
  people: 0,
  peopleSkipped: 0,
  conversationsAdded: 0,
  conversationsUpdated: 0,
  conversationsUnchanged: 0,
  conversationsSkipped: 0,
  botsAdded: 0,
  botsUpdated: 0,
};

function connected(source: Source, extra: Record<string, unknown> = {}) {
  const minutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  return {
    source,
    state: "active",
    running: false,
    keyHint: "…RxIA",
    workspaceId: source === "chatgpt-enterprise" ? "ws_acme" : null,
    connectedAt: minutesAgo(90),
    nextSyncAt: new Date(Date.now() + 40 * 60_000).toISOString(),
    lastSucceededAt: minutesAgo(20),
    lastSync: {
      startedAt: minutesAgo(21),
      finishedAt: minutesAgo(20),
      outcome: "succeeded",
      error: null,
      counts: {
        ...NO_COUNTS,
        people: 4,
        peopleSkipped: 3,
        conversationsAdded: 12,
        conversationsUpdated: 2,
        botsAdded: 1,
      },
    },
    ...extra,
  };
}

function serving() {
  writes.length = 0;
  connectRefusal = null;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://openbot.invalid");
    const path = url.pathname;
    const method = init?.method ?? "GET";
    if (path === BASE && method === "GET")
      return json(200, {
        syncs: Object.values(syncs),
        nextCursor: null,
      });
    const match = path.match(
      /^\/api\/v2\/organizations\/default\/import-syncs\/([a-z-]+)(\/[a-z]+)?$/,
    );
    if (!match) return json(404, { error: "not served" });
    const source = match[1] as Source;
    const verb = match[2];
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== "GET")
      writes.push({
        method,
        path,
        body,
        idempotencyKey: new Headers(init?.headers).get("Idempotency-Key"),
      });
    const here = syncs[source];
    if (method === "GET" && !verb)
      return here
        ? json(200, here)
        : json(
            404,
            problem(404, "IMPORT_SYNC_NOT_FOUND", "This sync isn't connected."),
          );
    if (method === "PUT" && !verb) {
      if (connectRefusal)
        return json(connectRefusal.status, connectRefusal.body);
      // As the server answers Connect: due now, and not yet running.
      syncs[source] = {
        ...connected(source),
        nextSyncAt: new Date().toISOString(),
        lastSync: null,
        lastSucceededAt: null,
        workspaceId: body.workspaceId ?? null,
      };
      return json(200, syncs[source]);
    }
    if (method === "DELETE" && !verb) {
      delete syncs[source];
      return new NativeResponse(null, { status: 204 });
    }
    if (!here) return json(404, problem(404, "IMPORT_SYNC_NOT_FOUND", "No."));
    if (verb === "/pause") {
      syncs[source] = { ...here, state: "paused", nextSyncAt: null };
      return json(200, syncs[source]);
    }
    if (verb === "/resume") {
      syncs[source] = { ...here, state: "active" };
      return json(200, syncs[source]);
    }
    if (verb === "/runs") {
      syncs[source] = { ...here, running: true };
      return json(202, syncs[source]);
    }
    return json(404, { error: "not served" });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  queryClient.clear();
  setCurrentOrganization("default");
  syncs = {};
  serving();
});

async function draw(page: () => React.ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: page }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("Admin lists Enterprise history under the organization's pages", () => {
  const organization = ADMIN_SECTIONS.find(
    (section) => section.title === "Organization",
  );
  expect(organization?.items.map((item) => item.title)).toContain(
    "Enterprise history",
  );
});

test("the list says where each source stands, and opens its own screen", async () => {
  syncs = { "claude-enterprise": connected("claude-enterprise") };
  const view = await draw(HistorySyncPage);
  expect(await view.findByText("Synced 20 minutes ago")).toBeTruthy();
  expect(view.getByText("Not connected")).toBeTruthy();
  const claude = view.getByText("Claude Enterprise").closest("a");
  expect(claude?.getAttribute("href")).toBe(
    "/admin/history-sync/claude-enterprise",
  );
  const chatgpt = view.getByText("ChatGPT Enterprise").closest("a");
  expect(chatgpt?.getAttribute("href")).toBe(
    "/admin/history-sync/chatgpt-enterprise",
  );
});

test("connecting Claude Enterprise sends the key once, with an Idempotency-Key, and never shows it again", async () => {
  const view = await draw(() => (
    <HistorySyncSourcePage source="claude-enterprise" />
  ));
  const connect = await view.findByRole("button", { name: "Connect" });
  // Nothing pasted: said beside the field, and nothing sent.
  fireEvent.click(connect);
  expect(await view.findByText("Paste the key.")).toBeTruthy();
  expect(writes).toHaveLength(0);

  const field = view.getByLabelText(
    "Compliance access key",
  ) as HTMLInputElement;
  expect(field.type).toBe("password");
  await userEvent.setup({ document }).type(field, CLAUDE_KEY);
  fireEvent.click(connect);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PUT",
    path: `${BASE}/claude-enterprise`,
    body: { apiKey: CLAUDE_KEY },
  });
  expect(writes[0]?.idempotencyKey).toMatch(/^[0-9a-f]{32}$/);

  // Connected: the switch, the key's last four characters, and the key nowhere on the page.
  expect(await view.findByText("Sync every hour")).toBeTruthy();
  expect(view.getByText("…RxIA")).toBeTruthy();
  expect(view.getByText("Not yet")).toBeTruthy();
  expect(document.body.innerHTML).not.toContain(CLAUDE_KEY);
  for (const input of Array.from(document.querySelectorAll("input")))
    expect(input.value).not.toContain(CLAUDE_KEY);
});

test("a password manager is told the key isn't a sign-in, and filling the fields sends nothing until the button", async () => {
  // Chrome filled a saved password into the key and the form went off on a later visit.
  const view = await draw(() => (
    <HistorySyncSourcePage source="chatgpt-enterprise" />
  ));
  const key = (await view.findByLabelText(
    "Compliance API key",
  )) as HTMLInputElement;
  const workspace = view.getByLabelText("Workspace ID") as HTMLInputElement;
  // `off` is ignored on a password field; `new-password` isn't filled with a saved one.
  expect(key.getAttribute("autocomplete")).toBe("new-password");
  for (const field of [key, workspace]) {
    expect(field.getAttribute("data-1p-ignore")).toBe("true");
    expect(field.getAttribute("data-lpignore")).toBe("true");
    expect(field.getAttribute("data-bwignore")).toBe("true");
    expect(field.getAttribute("data-form-type")).toBe("other");
  }

  // Both fields filled, and nothing sent until the button. (A browser's own fill, value set and
  // input fired at once, is driven in a real browser in admin-history-sync-layout.test.tsx: in
  // happy-dom only typed input reaches React's onChange.)
  const user = userEvent.setup({ document });
  await user.type(key, "sk-proj-saved-password-not-a-key");
  await user.type(workspace, "9f1c2e3a-0b1d-4c2e-8a3f-1122334455aa");
  await settleReactWork();
  await new Promise((done) => setTimeout(done, 50));
  expect(writes).toHaveLength(0);

  fireEvent.click(view.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PUT",
    path: `${BASE}/chatgpt-enterprise`,
    body: {
      apiKey: "sk-proj-saved-password-not-a-key",
      workspaceId: "9f1c2e3a-0b1d-4c2e-8a3f-1122334455aa",
    },
  });
});

test("after Connect, the first sync's result arrives on the open page without a reload", async () => {
  // TanStack's timers on a clock this test moves, so a poll's pace is what is tested.
  const clock = queryClock();
  focusManager.setFocused(true);
  try {
    const view = await draw(() => (
      <HistorySyncSourcePage source="claude-enterprise" />
    ));
    const connect = await view.findByRole("button", { name: "Connect" });
    await userEvent
      .setup({ document })
      .type(view.getByLabelText("Compliance access key"), CLAUDE_KEY);
    fireEvent.click(connect);
    expect(await view.findByText("Not yet")).toBeTruthy();
    // The server ran the first sync a moment after answering Connect.
    syncs["claude-enterprise"] = connected("claude-enterprise", {
      nextSyncAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    });
    // Followed while due, as a running sync is: this sat at "Not yet" until the page was reloaded.
    await clock.pass(3_000);
    expect(
      view.getByText(
        /^12 new conversations and 2 updated ones, for 4 people\.$/,
      ),
    ).toBeTruthy();
  } finally {
    clock.stop();
    focusManager.setFocused(undefined);
  }
});

test("a sync is followed closely while it runs or is just due, and at the idle pace otherwise", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const at = (minutes: number) =>
    new Date(now + minutes * 60_000).toISOString();
  const sync = (extra: Record<string, unknown>) =>
    connected("claude-enterprise", extra) as unknown as Parameters<
      typeof historySyncBusy
    >[0];
  expect(historySyncBusy(sync({ running: true }), now)).toBe(true);
  // Just connected, or asked to sync now: due, about to start.
  expect(historySyncBusy(sync({ nextSyncAt: at(0) }), now)).toBe(true);
  expect(historySyncBusy(sync({ nextSyncAt: at(-1) }), now)).toBe(true);
  // Due long ago and still not started: back to the idle pace, not every few seconds forever.
  expect(historySyncBusy(sync({ nextSyncAt: at(-10) }), now)).toBe(false);
  expect(historySyncBusy(sync({ nextSyncAt: at(40) }), now)).toBe(false);
  expect(
    historySyncBusy(sync({ state: "paused", nextSyncAt: null }), now),
  ).toBe(false);
});

test("while a sync runs, the switch says so, not a next-sync time", async () => {
  // As a run's answer once read: the run's 30-minute lease in nextSyncAt.
  syncs = {
    "claude-enterprise": connected("claude-enterprise", {
      running: true,
      nextSyncAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    }),
  };
  const view = await draw(() => (
    <HistorySyncSourcePage source="claude-enterprise" />
  ));
  expect(
    await view.findByText(
      "Syncing now. The next sync starts an hour after this one ends.",
    ),
  ).toBeTruthy();
  expect(view.queryByText(/The next sync starts in/)).toBeNull();

  // Once it ends, the schedule's time again.
  cleanup();
  queryClient.clear();
  syncs = {
    "claude-enterprise": connected("claude-enterprise", {
      nextSyncAt: new Date(Date.now() + 60 * 60_000 + 30_000).toISOString(),
    }),
  };
  const after = await draw(() => (
    <HistorySyncSourcePage source="claude-enterprise" />
  ));
  expect(
    await after.findByText(/^The next sync starts in (1 hour|60 minutes)\.$/),
  ).toBeTruthy();
});

test("ChatGPT Enterprise asks for the workspace ID too, and sends it with the key", async () => {
  const view = await draw(() => (
    <HistorySyncSourcePage source="chatgpt-enterprise" />
  ));
  const connect = await view.findByRole("button", { name: "Connect" });
  const user = userEvent.setup({ document });
  await user.type(
    view.getByLabelText("Compliance API key"),
    "sk-proj-compliance-not-a-real-key",
  );
  await user.type(view.getByLabelText("Workspace ID"), "ws acme");
  fireEvent.click(connect);
  expect(
    await view.findByText(
      "Use the ID as the admin console shows it: letters, numbers, - and _.",
    ),
  ).toBeTruthy();
  expect(writes).toHaveLength(0);

  await user.clear(view.getByLabelText("Workspace ID"));
  await user.type(view.getByLabelText("Workspace ID"), "ws_acme");
  fireEvent.click(connect);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toEqual({
    apiKey: "sk-proj-compliance-not-a-real-key",
    workspaceId: "ws_acme",
  });
  expect(await view.findByText("ws_acme")).toBeTruthy();
});

test("a key the vendor refuses is said in the server's own words", async () => {
  connectRefusal = {
    status: 409,
    body: problem(
      409,
      "IMPORT_SYNC_KEY_REFUSED",
      "Claude didn't accept this key. Check it's a Compliance access key, then try again.",
    ),
  };
  const view = await draw(() => (
    <HistorySyncSourcePage source="claude-enterprise" />
  ));
  const connect = await view.findByRole("button", { name: "Connect" });
  await userEvent
    .setup({ document })
    .type(view.getByLabelText("Compliance access key"), "not-a-key");
  fireEvent.click(connect);
  expect(
    await view.findByText(
      "Claude didn't accept this key. Check it's a Compliance access key, then try again.",
    ),
  ).toBeTruthy();
  expect(view.queryByText("Sync every hour")).toBeNull();
});

test("the last sync's counts and a failure's sentence are shown in plain words", async () => {
  syncs = {
    "claude-enterprise": connected("claude-enterprise", {
      lastSync: {
        ...connected("claude-enterprise").lastSync,
        outcome: "failed",
        error:
          "Claude Enterprise refused the key. Connect again with a new key to keep syncing.",
      },
    }),
  };
  const view = await draw(() => (
    <HistorySyncSourcePage source="claude-enterprise" />
  ));
  expect(
    await view.findByText(
      "Claude Enterprise refused the key. Connect again with a new key to keep syncing.",
    ),
  ).toBeTruthy();
  expect(view.getByText("Members without an OpenBot account")).toBeTruthy();
  expect(view.getByText("12")).toBeTruthy();
  expect(view.getByText("Projects brought in as Bots")).toBeTruthy();
});

test("the switch pauses and resumes, Sync now starts one, and Disconnect deletes it", async () => {
  syncs = { "claude-enterprise": connected("claude-enterprise") };
  const view = await draw(() => (
    <HistorySyncSourcePage source="claude-enterprise" />
  ));
  expect(
    await view.findByText(
      "12 new conversations and 2 updated ones, for 4 people.",
    ),
  ).toBeTruthy();

  fireEvent.click(view.getByRole("switch", { name: "Sync every hour" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "POST",
    path: `${BASE}/claude-enterprise/pause`,
  });
  expect(
    await view.findByText(
      "Paused. Nothing is brought in until you turn it back on.",
    ),
  ).toBeTruthy();
  // Paused: nothing to sync now.
  expect(
    (view.getByRole("button", { name: "Sync now" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);

  fireEvent.click(view.getByRole("switch", { name: "Sync every hour" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]?.path).toBe(`${BASE}/claude-enterprise/resume`);
  await waitFor(() =>
    expect(
      (view.getByRole("button", { name: "Sync now" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );

  fireEvent.click(view.getByRole("button", { name: "Sync now" }));
  await waitFor(() => expect(writes).toHaveLength(3));
  expect(writes[2]).toMatchObject({
    method: "POST",
    path: `${BASE}/claude-enterprise/runs`,
  });
  expect(await view.findByRole("button", { name: "Syncing…" })).toBeTruthy();

  // Disconnect deletes the key, so the press only asks; keeping it sends nothing.
  fireEvent.click(view.getByRole("button", { name: "Disconnect" }));
  const asked = await view.findByRole("dialog");
  expect(within(asked).getByText("Disconnect Claude Enterprise?")).toBeTruthy();
  fireEvent.click(within(asked).getByRole("button", { name: "Keep syncing" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await settleReactWork();
  expect(writes).toHaveLength(3);

  fireEvent.click(view.getByRole("button", { name: "Disconnect" }));
  fireEvent.click(
    within(await view.findByRole("dialog")).getByRole("button", {
      name: "Disconnect",
    }),
  );
  await waitFor(() => expect(writes).toHaveLength(4));
  await settleReactWork();
  expect(writes.filter((write) => write.method === "DELETE")).toHaveLength(1);
  expect(writes[3]).toMatchObject({
    method: "DELETE",
    path: `${BASE}/claude-enterprise`,
  });
  for (const write of writes)
    expect(write.idempotencyKey).toMatch(/^[0-9a-f]{32}$/);
});
