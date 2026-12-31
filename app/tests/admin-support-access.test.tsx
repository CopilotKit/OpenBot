import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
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
import userEvent from "@testing-library/user-event";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { localInput, whenWords } from "@/lib/support-access/words";
import { queryClient } from "@/query-client";
import { deploymentBody } from "./admin-settings-api";
import { recordStorageWrites } from "./refused-storage";
import {
  ACCESS_OFF,
  ACCESS_ON,
  RECENT_GRANTS,
  SUPPORT_REFUSAL,
} from "./settings-tool-cards-support.calls";
import { settleReactWork } from "./settle-react-work";

/*
 * Support access, through the API's own addresses and answers (getSupportAccess, turnOnSupportAccess,
 * turnOffSupportAccess, getSupportSession, exitSupportSession), faked at the fetch boundary:
 *
 * - an admin turns support access on until the date and time they picked, inside the window the
 *   server said, and off again;
 * - Admin lists Support access only where Bot admin is offered;
 * - a tab the server's support entry sent here shows the support session's bar, and Exit ends the
 *   session and goes to the ended page; a session that ends by itself goes there too; a tab nobody
 *   entered from never asks;
 * - a support session refused something (403 SUPPORT_SESSION_REFUSED) says the server's reason, on a
 *   screen's failure line and on the error page, never a blank.
 */
const { SupportAccessPage } = await import(
  "@/routes/_authed/admin/support-access"
);
const { SupportSessionBanner, supportEndedDeps } = await import(
  "@/components/layout/support-session-banner"
);
const { useAdminSections } = await import("@/components/admin/admin-sections");
const { ReportedErrorComponent } = await import("@/lib/error-reporting");
const { supportAccessQueryOptions } = await import(
  "@/lib/support-access/queries"
);
const { noteSupportEntry, noteSupportSessionLive, forgetSupportSession } =
  await import("@/lib/support-access/session-memory");

const NativeResponse = globalThis.Response;

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ORG = "/api/v2/organizations/default";
const ACCESS = `${ORG}/support-access`;
const SESSION = `${ORG}/support-session`;

const SESSION_BODY = {
  organizationId: "default",
  organizationName: "Northwind Freight",
  staffName: "Priya Raman",
  staffEmail: "priya@copilotkit.ai",
  enteredAt: new Date(Date.now() - 3_600_000).toISOString(),
  expiresAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
};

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
    category: status === 404 ? "not_found" : "forbidden",
    retryable: false,
    requestId: "req_test",
    traceId: "trace_test",
  };
}

/** What the fake server holds and answers. */
let access: Record<string, unknown>;
let botAdmin: boolean;
let session: Record<string, unknown> | null;
let accessRefused: boolean;
const asked: { method: string; path: string }[] = [];
const writes: {
  method: string;
  path: string;
  body: unknown;
  idempotencyKey: string | null;
}[] = [];

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function serving() {
  asked.length = 0;
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const path = url.pathname;
    const method = init?.method ?? "GET";
    asked.push({ method, path });
    if (method !== "GET")
      writes.push({
        method,
        path,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        idempotencyKey: new Headers(init?.headers).get("Idempotency-Key"),
      });
    if (path === `${ORG}/deployment`)
      return json(200, { ...deploymentBody(), botAdmin });
    if (path === ACCESS) {
      if (!botAdmin)
        return json(
          403,
          problem(403, "BOT_ADMIN_OFF", "Bot admin isn't offered here."),
        );
      if (accessRefused)
        return json(
          403,
          problem(403, "SUPPORT_SESSION_REFUSED", SUPPORT_REFUSAL),
        );
      if (method === "GET") return json(200, access);
      if (method === "PUT") {
        access = ACCESS_ON;
        return json(200, access);
      }
      if (method === "DELETE") {
        access = ACCESS_OFF;
        return new NativeResponse(null, { status: 204 });
      }
    }
    if (path === SESSION) {
      if (method === "DELETE") {
        session = null;
        return new NativeResponse(null, { status: 204 });
      }
      return session
        ? json(200, session)
        : json(
            404,
            problem(404, "SUPPORT_SESSION_NONE", "You're not in a session."),
          );
    }
    return json(404, problem(404, "NOT_SERVED", "Not served."));
  }) as unknown as typeof fetch;
}

let went: string[];

beforeEach(() => {
  queryClient.clear();
  setCurrentOrganization("default");
  forgetSupportSession();
  access = ACCESS_OFF;
  botAdmin = true;
  session = null;
  accessRefused = false;
  went = [];
  supportEndedDeps.go = (path) => {
    went.push(path);
  };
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

/** The Ends field, a date and time in this browser's own time. */
const endsField = (view: ReturnType<typeof render>) =>
  view.findByLabelText("Ends") as Promise<HTMLInputElement>;

test("an admin turns support access on until the date and time they picked, then off", async () => {
  const opened = Date.now();
  const view = await draw(SupportAccessPage);
  const ends = await endsField(view);
  const seen = Date.now();
  // 24 hours from when the page opened is filled in, to the minute, held to the server's window.
  expect(ends.type).toBe("datetime-local");
  const offered = new Date(ends.value).getTime();
  expect(offered).toBeGreaterThanOrEqual(opened + 24 * HOUR - 60_000);
  expect(offered).toBeLessThanOrEqual(seen + 24 * HOUR);
  expect(ends.min).toBe(localInput(new Date(ACCESS_OFF.earliestExpiresAt)));
  expect(ends.max).toBe(localInput(new Date(ACCESS_OFF.latestExpiresAt)));

  // Past the latest end: said under the field, and Turn on sends nothing.
  const person = userEvent.setup({ document });
  await person.clear(ends);
  await person.type(ends, localInput(new Date(Date.now() + 100 * DAY)));
  await waitFor(() => expect(ends.getAttribute("aria-invalid")).toBe("true"));
  expect(
    view.getByRole("button", { name: "Turn on" }).hasAttribute("disabled"),
  ).toBeTrue();

  // The admin picks three days ahead.
  const picked = localInput(new Date(Date.now() + 3 * DAY));
  await person.clear(ends);
  await person.type(ends, picked);
  await waitFor(() => expect(ends.getAttribute("aria-invalid")).toBeNull());
  fireEvent.click(view.getByRole("button", { name: "Turn on" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PUT",
    path: ACCESS,
    body: { expiresAt: new Date(picked).toISOString() },
  });
  expect(writes[0]?.idempotencyKey).toMatch(/^[0-9a-f]{32}$/);

  // On: the row says so, and the history lists the grant on now first.
  await waitFor(() =>
    expect(
      view.container
        .querySelector("[data-support-access]")
        ?.getAttribute("data-support-access"),
    ).toBe("on"),
  );
  expect(
    [...view.container.querySelectorAll("[data-support-grant]")].map((row) =>
      row.getAttribute("data-support-grant"),
    ),
  ).toEqual(["grant_now", "grant_last_week", "grant_last_month"]);
  // History says the end each grant was set to: the picked one, and an older grant's too.
  expect(
    view.container.querySelector('[data-support-grant="grant_now"]')
      ?.textContent,
  ).toContain(whenWords(ACCESS_ON.current.expiresAt));
  expect(
    view.container.querySelector('[data-support-grant="grant_last_month"]')
      ?.textContent,
  ).toContain(`Set to end ${whenWords(RECENT_GRANTS[1]?.expiresAt ?? "")}`);
  expect(
    view.container.querySelectorAll("[data-support-entry]").length,
  ).toBeGreaterThan(0);

  fireEvent.click(view.getByRole("button", { name: "Turn off" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toMatchObject({ method: "DELETE", path: ACCESS });
  expect(writes[1]?.idempotencyKey).toMatch(/^[0-9a-f]{32}$/);
  await waitFor(() =>
    expect(
      view.container
        .querySelector("[data-support-access]")
        ?.getAttribute("data-support-access"),
    ).toBe("off"),
  );
});

test("Admin lists Support access only where Bot admin is offered, and the page asks nothing without it", async () => {
  function Titles() {
    const sections = useAdminSections();
    return (
      <ul>
        {sections
          .flatMap((section) => section.items)
          .map((item) => (
            <li key={item.title}>{(item.linkOptions as { to?: string }).to}</li>
          ))}
      </ul>
    );
  }
  const view = await draw(Titles);
  await view.findByText("/admin/support-access");
  cleanup();

  queryClient.clear();
  botAdmin = false;
  const off = await draw(() => (
    <>
      <Titles />
      <SupportAccessPage />
    </>
  ));
  await waitFor(() =>
    expect(asked.some((one) => one.path === `${ORG}/deployment`)).toBeTrue(),
  );
  await settleReactWork();
  expect(off.queryByText("/admin/support-access")).toBeNull();
  expect(asked.some((one) => one.path === ACCESS)).toBeFalse();
});

test("Bot admin switched off while the page is open reads the gate again, and the page goes", async () => {
  const view = await draw(SupportAccessPage);
  await endsField(view);
  const gateReads = () =>
    asked.filter((one) => one.path === `${ORG}/deployment`).length;
  const before = gateReads();
  botAdmin = false;
  await queryClient.invalidateQueries({ queryKey: ["support-access"] });
  await waitFor(() => expect(gateReads()).toBeGreaterThan(before));
  await waitFor(() => expect(view.queryByLabelText("Ends")).toBeNull());
});

test("a tab nobody entered from never asks for a support session", async () => {
  session = SESSION_BODY;
  const view = await draw(SupportSessionBanner);
  await settleReactWork();
  expect(
    view.queryByRole("complementary", { name: "Support session" }),
  ).toBeNull();
  expect(asked.some((one) => one.path === SESSION)).toBeFalse();
});

test("a support session shows its bar, and Exit ends it and goes to the ended page", async () => {
  session = SESSION_BODY;
  noteSupportEntry();
  const view = await draw(SupportSessionBanner);
  const bar = await view.findByRole("complementary", {
    name: "Support session",
  });
  // It names the organization and the staff member, and can't be closed: Exit is its one control.
  expect(bar.textContent).toContain("Northwind Freight");
  expect(bar.textContent).toContain("Priya Raman");
  expect(
    within(bar)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Exit"]);

  fireEvent.click(within(bar).getByRole("button", { name: "Exit" }));
  await waitFor(() => expect(went).toEqual(["/support-ended"]));
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ method: "DELETE", path: SESSION });
  expect(writes[0]?.idempotencyKey).toMatch(/^[0-9a-f]{32}$/);
});

test("a session that ends by itself (turned off, run out) takes the tab to the ended page", async () => {
  session = SESSION_BODY;
  noteSupportEntry();
  const view = await draw(SupportSessionBanner);
  await view.findByRole("complementary", { name: "Support session" });
  // The admin turns support access off: the next check is answered 404.
  session = null;
  await queryClient.invalidateQueries({ queryKey: ["support-access"] });
  await waitFor(() => expect(went).toEqual(["/support-ended"]));
  expect(
    view.queryByRole("complementary", { name: "Support session" }),
  ).toBeNull();
});

test("support access's page reads again on a timer only while access is on", () => {
  // polling-pinned.test.ts: a read on a timer polls only while something moves. While access is
  // on, its grant runs out on a clock; while it is off nothing moves.
  const interval = supportAccessQueryOptions().refetchInterval as (query: {
    state: { data?: unknown };
  }) => number | false;
  expect(interval({ state: { data: ACCESS_OFF } })).toBe(false);
  expect(interval({ state: { data: ACCESS_ON } })).toBeGreaterThan(0);
});

test("a tab writes its support session to storage only when that changes", async () => {
  // local-storage-writes.test.ts: browser storage is written only when something changes. The bar
  // notes the session live on every answer, and the entry is noted on every load that carries it.
  const writes = recordStorageWrites("sessionStorage");
  session = SESSION_BODY;
  noteSupportEntry();
  noteSupportEntry();
  const view = await draw(SupportSessionBanner);
  await view.findByRole("complementary", { name: "Support session" });
  await queryClient.invalidateQueries({ queryKey: ["support-access"] });
  await settleReactWork();
  noteSupportSessionLive();
  noteSupportEntry();
  expect(
    writes
      .filter(([key]) => key === "openbot.support-session")
      .map(([, value]) => value),
  ).toEqual(["entered", "live"]);
});

test("a link that carries the entry by mistake ends nothing: no session, no ended page", async () => {
  noteSupportEntry();
  await draw(SupportSessionBanner);
  await waitFor(() =>
    expect(asked.some((one) => one.path === SESSION)).toBeTrue(),
  );
  await settleReactWork();
  expect(went).toEqual([]);
});

test("a support session refused something says the server's reason on the screen, never Couldn't load", async () => {
  noteSupportSessionLive();
  accessRefused = true;
  const view = await draw(SupportAccessPage);
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(SUPPORT_REFUSAL);
});

test("a page that couldn't load for a support refusal says the server's reason, never the error screen", async () => {
  accessRefused = true;
  const router = createRouter({
    routeTree: createRootRoute({
      loader: () => queryClient.ensureQueryData(supportAccessQueryOptions()),
      component: () => <p>Loaded</p>,
      errorComponent: ReportedErrorComponent,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(SUPPORT_REFUSAL);
  expect(view.getByRole("link").getAttribute("href")).toBe("/");
});
