/**
 * The billing state of a self-hosted license, told to everybody who uses OpenBot: the bars at the top,
 * Admin's License page, the read-only app, and Managed updates. The components, their reads and their
 * writes are the real ones, and the server is a stand-in that answers in the API spec's shapes, so every
 * request goes through the generated client.
 *
 * What matters is who is told what. An admin hears of a trial, and only while there is a card to add;
 * everybody hears of a failed payment, when the server says it is due; a locked OpenBot opens as it always
 * does, read-only, with one thing to do, and starts Bots again by itself once it is paid. And a license with no billing state, OpenBot Cloud
 * and an older server are as they were: licence-status.test.tsx pins what they show.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
  createRootRoute,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { StartElsewhereButton } from "@/components/channels/start-elsewhere-button";
import { LicenceBanner } from "@/components/layout/licence-banner";
import { BillingLayer } from "@/components/licence/billing-bar";
import { CardNeededDialog } from "@/components/plan/card-needed-dialog";
import type { Billing } from "@/lib/api/generated/model";
import { billingKey } from "@/lib/licence/billing";
import { forgetClosedBillingNotice } from "@/lib/licence/billing-notice";
import {
  BILLING_PAGE_URL,
  CARD_THEN_CONNECT,
  CARD_THEN_KEY,
  CONNECT_TO_KEEP_UP,
  CONNECT_TO_PAY,
  CONNECT_TO_RENEW,
  KEY_IF_STILL_ENDED,
  MANAGEMENT_PATH,
} from "@/lib/licence/billing-words";
import { stopIfReadOnly } from "@/lib/licence/read-only";
import { KEY_GUIDE_URL, KEY_PAGE_URL, LICENSE_PATH } from "@/lib/licence/words";
import { managementQueryOptions } from "@/lib/management/queries";
import {
  SHARED_FOR_THE_BILL,
  SHARED_ON_A_TRIAL,
  type Shared,
} from "@/lib/management/sharing";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { LicensePage } from "@/routes/_authed/admin/license";
import { ManagementPage } from "@/routes/_authed/admin/management";
import { personBody } from "./accounts-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { ServerSocket, serveConversationSocket } from "./conversation-socket";
import { queryClock } from "./query-clock";
import { settleReactWork } from "./settle-react-work";

const NOW = new Date(2027, 0, 9, 12).getTime();
const DAY = 24 * 60 * 60 * 1000;
const API = "*/api/v2/organizations/:organizationId";
const BILLING_PAGE = "https://billing.example.com/openbot";
const SALES = "sales@copilotkit.ai";
const at = (days: number) => new Date(NOW + days * DAY).toISOString();

/** What the server answers, changed by each test. */
let role: "admin" | "member";
let licenceStatus: boolean | undefined;
let billing: Billing | null;
/** What the next refreshes answer, in turn; the last one stays. */
let refreshed: Billing[];
let sharingRequired: boolean;
let kind: "trial" | "paid";
let upgrades: "on" | "not-set-up";
let reads: number;
/** What a read of the billing state waits for before it is answered, and whether it then fails. */
let held: Promise<unknown> | undefined;
let failing: boolean;
/** When the key in this OpenBot ends, which it knows without CopilotKit. */
let keyEnds: string;
let refreshes: (string | null)[];
/** Each time the server was told that the notice was closed, and whether it can't be told. */
let recorded: (string | null)[];
let unsaved: boolean;
/** Where connecting stands, as Managed updates reads it, and how many times Connect was pressed. */
let management: Record<string, unknown>;
let connects: number;
let conversationStarts: number;
/** What Connect is refused with, as the server refuses an ended key with nothing paid. */
let refusal: string | null;

function state(status: string, over: Partial<Billing> = {}): Billing {
  const canPay = role === "admin";
  return {
    status,
    since: at(-4),
    asOf: at(0),
    trialEndsAt: null,
    trialDaysLeft: null,
    locksAt: null,
    daysUntilLock: null,
    lockReason: null,
    canPay,
    billingUrl: canPay ? BILLING_PAGE : null,
    connected: true,
    noticeDue: false,
    ...over,
  };
}
const trial = (over: Partial<Billing> = {}) =>
  state("trial", {
    trialEndsAt: at(12.2),
    trialDaysLeft: 12,
    locksAt: at(12.2),
    ...over,
  });
const failed = (over: Partial<Billing> = {}) =>
  state("payment_failed", { locksAt: at(3.5), daysUntilLock: 3, ...over });

const problem = (status: number, code: string, detail: string) =>
  HttpResponse.json(
    {
      type: `https://open.bot/errors/${code}`,
      title: "Refused",
      status,
      code,
      detail,
      category: "permission",
      retryable: false,
      requestId: "req_1",
    },
    { status, headers: { "content-type": "application/problem+json" } },
  );

let restoreSocket: () => void;
const server = setupServer(
  http.get(`${API}/people/me`, () =>
    HttpResponse.json({
      person: personBody({
        id: "priya",
        name: "Priya Nair",
        email: "priya.nair@northwind.example",
        role,
      }),
      openbotVersion: "v1.3.3",
    }),
  ),
  http.get(`${API}/deployment`, () =>
    HttpResponse.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ...(licenceStatus === undefined ? {} : { licenceStatus }),
    }),
  ),
  http.get(`${API}/licence`, () =>
    HttpResponse.json({
      kind,
      expiresAt: keyEnds,
      daysLeft: 12,
      warnFrom: at(-1),
      sharingRequired,
      canRequestMoreTime: true,
    }),
  ),
  http.get(`${API}/people/me/terms`, () =>
    HttpResponse.json({
      current: null,
      accepted: null,
      acceptanceNeeded: false,
    }),
  ),
  http.get(`${API}/billing`, async () => {
    reads += 1;
    await held;
    if (failing) return problem(500, "INTERNAL", "Something went wrong.");
    return billing === null
      ? problem(404, "NOT_FOUND", "Not found.")
      : HttpResponse.json(billing);
  }),
  http.post(`${API}/billing/refresh`, ({ request }) => {
    refreshes.push(request.headers.get("Idempotency-Key"));
    const answer = refreshed.length > 1 ? refreshed.shift() : refreshed[0];
    return HttpResponse.json(answer ?? billing);
  }),
  http.post(`${API}/billing/notice-views`, ({ request }) => {
    recorded.push(request.headers.get("Idempotency-Key"));
    if (unsaved) return problem(500, "INTERNAL", "Something went wrong.");
    if (billing) billing = { ...billing, noticeDue: false };
    return new HttpResponse(null, { status: 204 });
  }),
  http.get(`${API}/management`, () =>
    HttpResponse.json({ ...management, upgrades }),
  ),
  http.post(`${API}/management/enrollment`, () => {
    connects += 1;
    if (refusal === null) return HttpResponse.json(management);
    // Kept, so it is still said when the page is opened again.
    management = {
      ...management,
      lastError: refusal,
      lastErrorCode: "invalid-licence",
    };
    return HttpResponse.json(
      {
        type: "about:blank",
        title: "Conflict",
        status: 409,
        code: "CONFLICT",
        detail: refusal,
      },
      { status: 409 },
    );
  }),
  http.post(`${API}/conversations`, () => {
    conversationStarts += 1;
    return problem(
      402,
      "PLAN_REQUIRED",
      "OpenBot is paused until an admin pays for it.",
    );
  }),
  http.all("*", () => problem(404, "NOT_FOUND", "Not found.")),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
  // The signed-in app subscribes to conversation events even while locked.
  // Use the channel fixture instead of sending a Bun event into a DOM socket.
  restoreSocket = serveConversationSocket();
  // The billing page opens in a tab of its own, which there is none of here: the press alone counts.
  document.addEventListener("click", (event) => {
    if ((event.target as Element).closest?.("a[target=_blank]"))
      event.preventDefault();
  });
});
beforeEach(() => {
  setCurrentOrganization("default");
  setSystemTime(new Date(NOW));
  role = "admin";
  licenceStatus = true;
  billing = state("none", { since: null, asOf: null, billingUrl: null });
  refreshed = [];
  sharingRequired = false;
  kind = "trial";
  upgrades = "not-set-up";
  reads = 0;
  held = undefined;
  failing = false;
  keyEnds = at(12.2);
  refreshes = [];
  recorded = [];
  unsaved = false;
  connects = 0;
  conversationStarts = 0;
  refusal = null;
  management = {
    state: "connected",
    agentInstalledByChart: true,
    installId: "ins_1",
    agentVersion: "1.3.3",
    lastHeartbeatAt: at(0),
    lastError: null,
    lastErrorCode: null,
  };
  localStorage.clear();
  forgetClosedBillingNotice();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  setSystemTime();
});
afterAll(async () => {
  await settleReactWork();
  restoreSocket();
  server.close();
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function show(path = "/", action?: React.ReactNode) {
  const root = createRootRoute({
    component: () => (
      <BillingLayer>
        <CardNeededDialog />
        <Outlet />
      </BillingLayer>
    ),
  });
  const page = (at: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => root, path: at, component });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren([
      page("/", () => (
        <>
          <LicenceBanner />
          <p data-testid="app">The app</p>
          {action}
        </>
      )),
      page("/bots", () => <p data-testid="bots">Bots</p>),
      page("/admin/license", LicensePage),
      page("/admin/management", ManagementPage),
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { ...view, router };
}
type View = ReturnType<typeof show>;

const BAR = { name: "OpenBot license" } as const;
const bar = (view: View) => view.queryByRole("complementary", BAR);
const plain = (element: HTMLElement | null | undefined) =>
  element?.textContent?.replace(/\s/g, " ");

async function settled(view: View) {
  await view.findByTestId("app");
  await waitFor(() => {
    expect(reads).toBeGreaterThan(0);
    expect(queryClient.isFetching()).toBe(0);
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
}
/** The bar over every page for a payment that failed, or an OpenBot that is read-only for want of one. */
const PAYMENT = { name: "Payment" } as const;
const payment = (view: Pick<View, "queryByRole">) =>
  view.queryByRole("complementary", PAYMENT);
const isReadOnly = (view: Pick<View, "queryByRole">) =>
  payment(view)?.getAttribute("data-billing-bar") === "locked";
/** Read-only: said over the page, with the page still there. */
async function readOnly(view: Pick<View, "queryByRole">): Promise<HTMLElement> {
  await waitFor(() => expect(isReadOnly(view)).toBeTrue());
  return payment(view) as HTMLElement;
}
/** Bots run again. */
const opened = (view: Pick<View, "queryByRole">, timeout = 1_000) =>
  waitFor(() => expect(payment(view)).toBeNull(), { timeout });
const backFromBilling = () => fireEvent(window, new Event("focus"));

describe("the bar, on a trial", () => {
  test("tells an admin the days left, with the billing page and more time to press", async () => {
    billing = trial();
    const view = show();
    const shown = await view.findByRole("complementary", BAR);
    expect(plain(shown)).toContain("12 days left");
    expect(plain(shown)).toContain("January 21, 2027");
    const pay = within(shown).getByRole("link", { name: "Add a card" });
    expect(pay.getAttribute("href")).toBe(BILLING_PAGE);
    expect(pay.getAttribute("target")).toBe("_blank");
    await within(shown).findByRole("button", { name: "Ask for more time" });
    // It takes the place of the key's bar, never beside it.
    expect(
      within(shown).queryByRole("link", { name: "Put in a new key" }),
    ).toBeNull();
    expect(recorded).toEqual([]);
  });

  test.each([
    ["an admin whose card is on file", () => trial({ locksAt: null })],
    ["a member", () => trial({ canPay: false, billingUrl: null })],
    ["anybody once it is paid", () => state("paid")],
  ])("says nothing to %s", async (_who, answer) => {
    billing = answer();
    if (!billing.canPay) role = "member";
    const view = show();
    await settled(view);
    expect(bar(view)).toBeNull();
  });
});

describe("the bar, once a payment failed", () => {
  const EARLY = { daysUntilLock: 12, locksAt: at(12.2) };
  type View = ReturnType<typeof show>;
  const dismiss = (view: View) =>
    fireEvent.click(
      within(view.getByRole("complementary", PAYMENT)).getByRole("button", {
        name: "Dismiss",
      }),
    );
  /** The page loaded again, or another device: nothing held here, only what the server says. */
  const loadedAgain = () => {
    cleanup();
    queryClient.clear();
    forgetClosedBillingNotice();
    return show();
  };

  test.each([
    ["an admin", "admin", "Update card"],
    ["a member", "member", null],
  ] as const)(
    "tells %s until they close it, and only then tells the server",
    async (_who, as, press) => {
      role = as;
      billing = failed({
        daysUntilLock: 12,
        locksAt: at(12.2),
        noticeDue: true,
      });
      let view = show();
      const shown = await view.findByRole("complementary", PAYMENT);
      expect(bar(view)).toBeNull();
      expect(plain(shown)).toContain("January 21, 2027");
      if (press)
        expect(
          within(shown).getByRole("link", { name: press }).getAttribute("href"),
        ).toBe(BILLING_PAGE);
      else {
        expect(within(shown).queryByRole("link")).toBeNull();
        expect(plain(shown)).toContain("Ask an admin");
      }

      // Another screen and back, then the page loaded again: it was seen, not closed.
      await view.router.navigate({ to: "/bots" } as never);
      await view.findByTestId("bots");
      await view.router.navigate({ to: "/" } as never);
      await view.findByRole("complementary", PAYMENT);
      view = loadedAgain();
      await view.findByRole("complementary", PAYMENT);
      expect(recorded).toEqual([]);

      dismiss(view);
      expect(payment(view)).toBeNull();
      await waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]).toBeTruthy();
      // Nothing was ever off.
      expect(stopIfReadOnly()).toBeFalse();

      view = loadedAgain();
      await settled(view);
      expect(payment(view)).toBeNull();
      expect(recorded).toHaveLength(1);
    },
  );

  test("closed on another device, it goes here at the next read", async () => {
    billing = failed({ ...EARLY, noticeDue: true });
    const view = show("/bots");
    await view.findByRole("complementary", PAYMENT);
    billing = failed(EARLY);
    setSystemTime(new Date(NOW + DAY / 24));
    backFromBilling();
    await waitFor(() => expect(payment(view)).toBeNull());
    expect(recorded).toEqual([]);
  });

  test("when the close can't be saved it closes all the same, and is back when the app next loads", async () => {
    unsaved = true;
    billing = failed({ ...EARLY, noticeDue: true });
    let view = show("/bots");
    await view.findByRole("complementary", PAYMENT);
    dismiss(view);
    expect(payment(view)).toBeNull();
    await waitFor(() => expect(recorded).toHaveLength(1));

    // The server still says it is due, and another screen draws the bar anew: it stays closed.
    const before = reads;
    setSystemTime(new Date(NOW + DAY / 24));
    backFromBilling();
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await view.router.navigate({ to: "/" } as never);
    await settled(view);
    expect(payment(view)).toBeNull();

    view = loadedAgain();
    await view.findByRole("complementary", PAYMENT);
  });

  test("a read from before it was closed doesn't bring it back", async () => {
    billing = failed({ ...EARLY, noticeDue: true });
    const view = show();
    await view.findByRole("complementary", PAYMENT);
    // Asked before the press, and answered after it.
    let answer = () => {};
    held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const before = reads;
    setSystemTime(new Date(NOW + DAY / 24));
    backFromBilling();
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    const stale = billing;
    dismiss(view);
    await waitFor(() => expect(recorded).toHaveLength(1));
    billing = stale;
    answer();
    await settled(view);
    expect(payment(view)).toBeNull();
  });

  test("paid, it goes at the next read, closed or not", async () => {
    billing = failed({ ...EARLY, noticeDue: true });
    const view = show("/bots");
    await view.findByRole("complementary", PAYMENT);
    billing = state("paid", { asOf: at(0.1) });
    setSystemTime(new Date(NOW + DAY / 24));
    backFromBilling();
    await waitFor(() => expect(payment(view)).toBeNull());
    expect(recorded).toEqual([]);
  });

  test("closed, it is quiet on a page left open until the server says it is due a day later", async () => {
    billing = failed({ ...EARLY, noticeDue: true });
    const view = show();
    await view.findByRole("complementary", PAYMENT);
    dismiss(view);
    await waitFor(() => expect(recorded).toHaveLength(1));
    await settled(view);
    expect(payment(view)).toBeNull();

    billing = failed({ ...EARLY, daysUntilLock: 11, noticeDue: true });
    setSystemTime(new Date(NOW + DAY));
    backFromBilling();
    await view.findByRole("complementary", PAYMENT);
    expect(recorded).toHaveLength(1);
  });

  // It can be closed for as long as there are seven days or more, and in the last seven it can't.
  test.each([
    [13, true],
    [7, true],
    [6, false],
    [0, false],
  ] as const)(
    "with %i days left, closing it is offered: %s",
    async (daysUntilLock, closes) => {
      billing = failed({
        daysUntilLock,
        locksAt: at(daysUntilLock + 0.5),
        noticeDue: closes,
      });
      const view = show("/bots");
      const shown = await view.findByRole("complementary", PAYMENT);
      expect(
        within(shown).queryByRole("button", { name: "Dismiss" }) !== null,
      ).toBe(closes);
      // On every page, with the page there to work in and nothing over it.
      view.getByTestId("bots");
      expect(view.queryByRole("dialog")).toBeNull();
      expect(stopIfReadOnly()).toBeFalse();
      // Seen, and nobody closed it.
      expect(recorded).toEqual([]);
    },
  );

  // In the last seven days it is there whether or not the server says it is due.
  test("closed in the first days, it is back by itself in the last seven", async () => {
    billing = failed({ daysUntilLock: 7, locksAt: at(7.1), noticeDue: true });
    const view = show("/bots");
    fireEvent.click(
      within(await view.findByRole("complementary", PAYMENT)).getByRole(
        "button",
        { name: "Dismiss" },
      ),
    );
    await opened(view);
    billing = failed({ daysUntilLock: 6, locksAt: at(7.1) });
    setSystemTime(new Date(NOW + DAY));
    backFromBilling();
    await view.findByRole("complementary", PAYMENT);
  });

  test("with no day from the server, it says none, and can be closed", async () => {
    billing = failed({
      daysUntilLock: null,
      locksAt: null,
      noticeDue: true,
      since: null,
    });
    const view = show("/bots");
    const shown = await view.findByRole("complementary", PAYMENT);
    expect(plain(shown)).not.toMatch(/null|NaN|undefined|Invalid|\d/);
    within(shown).getByRole("link", { name: "Update card" });
    within(shown).getByRole("button", { name: "Dismiss" });
  });
});

describe("a card that is about to expire", () => {
  const CARD = { name: "Card" } as const;

  test.each([
    ["paid", () => state("paid", { cardExpiresOn: "2027-01-31" })],
    [
      "on a trial with a card on file",
      () => trial({ cardExpiresOn: "2027-01-31", locksAt: null }),
    ],
    [
      "with no status of its own",
      () => state("none", { cardExpiresOn: "2027-01-31" }),
    ],
  ])(
    "an admin is told the day, %s, until it is closed",
    async (_what, answer) => {
      billing = answer();
      kind = "paid";
      keyEnds = at(200);
      const view = show();
      const shown = await view.findByRole("complementary", CARD);
      // The day as the server gave it, wherever it is read.
      expect(plain(shown)).toContain("January 31, 2027");
      expect(
        within(shown)
          .getByRole("link", { name: "Update card" })
          .getAttribute("href"),
      ).toBe(BILLING_PAGE);
      expect(stopIfReadOnly()).toBeFalse();
      fireEvent.click(within(shown).getByRole("button", { name: "Dismiss" }));
      await waitFor(() =>
        expect(view.queryByRole("complementary", CARD)).toBeNull(),
      );
    },
  );

  test.each([
    ["a server that doesn't say", "admin", undefined],
    ["nothing to say", "admin", null],
    ["a member, told nothing", "member", null],
  ] as const)("%s: no bar", async (_what, as, cardExpiresOn) => {
    role = as;
    kind = "paid";
    keyEnds = at(200);
    billing = state(
      "paid",
      cardExpiresOn === undefined ? {} : { cardExpiresOn },
    );
    const view = show();
    await settled(view);
    expect(view.queryByRole("complementary")).toBeNull();
  });
});

describe("locked", () => {
  test.each([
    ["trial_ended", "Add a card", true],
    ["payment_failed", "Update your card", false],
    ["cancelled", "Start the plan again", false],
    // A reason a later server may send, and none at all.
    ["something_new", "Open billing", false],
    [null, "Open billing", false],
  ] as const)(
    "for %s, an admin has one way on: %s",
    async (reason, press, moreTime) => {
      billing = state("locked", { lockReason: reason });
      const view = show("/bots");
      const shown = within(await readOnly(view));
      // The page is there to read, and the bar can't be closed.
      view.getByTestId("bots");
      expect(shown.queryByRole("button", { name: "Dismiss" })).toBeNull();
      const links = shown.getAllByRole("link");
      expect(links).toHaveLength(1);
      expect(links[0]?.textContent).toBe(press);
      expect(links[0]?.getAttribute("href")).toBe(BILLING_PAGE);
      expect(plain(shown.getByRole("status"))).toContain("Nothing was deleted");
      if (moreTime)
        await shown.findByRole("button", { name: "Ask for more time" });
      else
        expect(
          shown.queryByRole("button", { name: "Ask for more time" }),
        ).toBeNull();
    },
  );

  test("a member is told to ask an admin, with nothing to press", async () => {
    role = "member";
    billing = state("locked", { lockReason: "payment_failed" });
    const view = show();
    await readOnly(view);
    view.getByTestId("app");
    expect(plain(view.getByRole("status"))).toContain("Ask an admin");
    expect(view.queryByRole("link")).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
  });

  test("back from the billing page, it asks until it is paid and opens by itself", async () => {
    billing = state("locked", { lockReason: "payment_failed" });
    refreshed = [billing, billing, state("paid", { asOf: at(0.01) })];
    const view = show("/bots");
    await readOnly(view);
    // Asked once as it opens; coming back without having opened the billing page asks no more.
    await waitFor(() => expect(refreshes).toHaveLength(1));
    backFromBilling();
    expect(refreshes).toHaveLength(1);
    fireEvent.click(view.getByRole("link", { name: "Update your card" }));
    // The read itself goes on answering locked, so only the question asked on coming back can open it.
    backFromBilling();
    await opened(view, 9_000);
    view.getByTestId("bots");
    expect(refreshes).toHaveLength(3);
    // Each question has a key of its own.
    expect(new Set(refreshes).size).toBe(3);
  }, 15_000);

  test("with nothing changed after two minutes it stops, and Check again asks once more", async () => {
    billing = state("locked", { lockReason: "payment_failed" });
    refreshed = [billing];
    const view = show();
    await readOnly(view);
    fireEvent.click(view.getByRole("link", { name: "Update your card" }));
    backFromBilling();
    await waitFor(() => expect(refreshes).toHaveLength(2));
    // While it asks there is nothing to press.
    expect(view.queryByRole("button", { name: "Check again" })).toBeNull();
    setSystemTime(new Date(NOW + 3 * 60 * 1000));
    const again = await view.findByRole(
      "button",
      { name: "Check again" },
      { timeout: 9_000 },
    );
    const asked = refreshes.length;
    refreshed = [state("paid", { asOf: at(0.01) })];
    fireEvent.click(again);
    await opened(view);
    expect(refreshes).toHaveLength(asked + 1);
  }, 15_000);

  test("an answer from before the one already held never locks it again", async () => {
    billing = trial({ asOf: at(0) });
    refreshed = [state("locked", { asOf: at(-1) })];
    const view = show();
    fireEvent.click(await view.findByRole("link", { name: "Add a card" }));
    backFromBilling();
    await waitFor(() => expect(refreshes).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(payment(view)).toBeNull();
  });

  test("a run refused while the app is open makes it read-only at once, and says why until it is paid", async () => {
    billing = state("paid");
    const view = show(
      "/",
      <StartElsewhereButton
        botIds={["scout"]}
        names={["Scout"]}
        text="Compare the three venues"
      />,
    );
    const start = await view.findByRole("button", {
      name: "Start a new conversation with Scout",
    });
    await waitFor(() =>
      expect(queryClient.getQueryData<Billing>(billingKey)?.status).toBe(
        "paid",
      ),
    );
    billing = state("locked", { lockReason: "payment_failed", asOf: at(0.01) });
    fireEvent.click(start);
    const why = within(await view.findByRole("dialog"));
    expect(conversationStarts).toBe(1);
    expect(
      why.getByRole("link", { name: "Update your card" }).getAttribute("href"),
    ).toBe(BILLING_PAGE);
    expect(stopIfReadOnly()).toBeTrue();
    fireEvent.click(why.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await readOnly(view);

    // Pressed again, and somebody pays while it is open: it closes, and nothing is off.
    fireEvent.click(start);
    await view.findByRole("dialog");
    expect(conversationStarts).toBe(1);
    expect(start.getAttribute("aria-disabled")).toBe("true");
    billing = state("paid", { asOf: at(0.02) });
    backFromBilling();
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await opened(view);
    expect(stopIfReadOnly()).toBeFalse();
    expect(start.getAttribute("aria-disabled")).toBeNull();
  });

  test("a member who presses something that is off is told to ask an admin, with no way to pay", async () => {
    role = "member";
    billing = state("locked", { connected: false, lockReason: "trial_ended" });
    const view = show();
    await readOnly(view);
    act(() => void stopIfReadOnly());
    const why = within(await view.findByRole("dialog"));
    expect(why.queryByRole("link")).toBeNull();
    expect(why.queryByRole("list")).toBeNull();
    fireEvent.click(why.getByRole("button", { name: "Got it" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  });

  test("paid somewhere else before it was opened, it opens by itself, with nothing to press", async () => {
    billing = state("locked", { lockReason: "trial_ended" });
    refreshed = [state("paid", { asOf: at(0.01) })];
    const view = show("/bots");
    // The read goes on answering locked: only asking as it opens can have heard.
    await waitFor(() => expect(refreshes).toHaveLength(1));
    await opened(view);
    view.getByTestId("bots");
    expect(refreshes).toHaveLength(1);
  });

  test("paid somewhere else while it is open, Check again is there to press", async () => {
    billing = state("locked", { lockReason: "trial_ended" });
    refreshed = [billing, state("paid", { asOf: at(0.01) })];
    const view = show("/bots");
    await readOnly(view);
    await waitFor(() => expect(refreshes).toHaveLength(1));
    fireEvent.click(view.getByRole("button", { name: "Check again" }));
    await opened(view);
    view.getByTestId("bots");
  });

  test("a member's app asks nothing, which the server would refuse", async () => {
    role = "member";
    billing = state("locked", { lockReason: "trial_ended" });
    const view = show();
    await readOnly(view);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(refreshes).toEqual([]);
  });

  const notConnected = { state: "not-connected", agentInstalledByChart: true };
  const locked = (over: Partial<Billing> = {}) =>
    state("locked", { connected: false, lockReason: "trial_ended", ...over });
  const paidNotConnected = () =>
    state("paid", { asOf: at(0.01), connected: false });
  const atConnect = async (view: View) => {
    await view.findByRole("button", { name: "Connect" });
    expect(view.router.state.location.pathname).toBe(MANAGEMENT_PATH);
  };

  // A payment was heard of only over the connection, so one that had none was sent for a new key.
  test.each([
    ["back from the billing page", "back"],
    ["on Check again", "again"],
  ] as const)(
    "paid and not connected, heard of %s: straight to Connect",
    async (_how, how) => {
      management = notConnected;
      billing = locked();
      refreshed = [billing];
      const view = show("/bots");
      await readOnly(view);
      await waitFor(() => expect(refreshes).toHaveLength(1));
      refreshed = [paidNotConnected()];
      if (how === "back") {
        fireEvent.click(view.getByRole("link", { name: "Add a card" }));
        backFromBilling();
      } else fireEvent.click(view.getByRole("button", { name: "Check again" }));
      await atConnect(view);
      billing = paidNotConnected();
      // Taken there once: from then on every screen is open.
      await view.router.navigate({ to: "/bots" } as never);
      await view.findByTestId("bots");
      expect(connects).toBe(0);
    },
  );

  // Somebody reading a conversation is never taken off it by a payment made somewhere else.
  test.each([
    ["as it opens", "open"],
    ["by the page's own reading", "read"],
  ] as const)(
    "paid somewhere else and not connected, heard of %s: the person stays where they are",
    async (_how, how) => {
      management = notConnected;
      billing = locked();
      refreshed = [how === "open" ? paidNotConnected() : billing];
      const view = show("/bots");
      await waitFor(() => expect(refreshes).toHaveLength(1));
      if (how === "read") {
        await readOnly(view);
        billing = paidNotConnected();
        backFromBilling();
      }
      await opened(view);
      view.getByTestId("bots");
      expect(view.router.state.location.pathname).toBe("/bots");
      // The license bar leads there, wherever the app's frame has it.
      billing = paidNotConnected();
      await view.router.navigate({ to: "/" } as never);
      within(await view.findByRole("complementary", BAR)).getByRole("link", {
        name: "Connect",
      });
    },
  );

  test("paid and connected, it opens where the person was", async () => {
    billing = locked({ connected: true });
    refreshed = [state("paid", { asOf: at(0.01) })];
    const view = show("/bots");
    await waitFor(() => expect(refreshes).toHaveLength(1));
    await opened(view);
    expect(view.router.state.location.pathname).toBe("/bots");
  });

  test("paid while a member looks at it, it opens where they were: connecting isn't theirs", async () => {
    role = "member";
    billing = locked();
    const view = show("/bots");
    await readOnly(view);
    billing = paidNotConnected();
    backFromBilling();
    await opened(view);
    expect(view.router.state.location.pathname).toBe("/bots");
  });

  /*
   * Somebody else pays while the page is open, and the connection turns out to have ended. Nobody presses
   * anything or comes back to the tab: only the read on the minute can hear of it, and the server asks about
   * the payment often only while those reads come.
   */
  test.each(["admin", "member"] as const)(
    "left open by %s, the read each minute hears that somebody paid and the connection has ended",
    async (who) => {
      role = who;
      const clock = queryClock();
      try {
        billing = locked({ connected: true });
        const view = show("/bots");
        await readOnly(view);
        // Managed updates as it was last read, still connected.
        await queryClient.fetchQuery(managementQueryOptions());
        const before = reads;
        await clock.pass(3 * 60_000);
        expect(reads).toBe(before + 3);
        await readOnly(view);

        management = notConnected;
        billing = paidNotConnected();
        await clock.pass(60_000);
        await opened(view);
        expect(view.router.state.location.pathname).toBe("/bots");
        await view.router.navigate({ to: "/" } as never);
        await view.findByTestId("app");
        if (who === "admin")
          within(await view.findByRole("complementary", BAR)).getByRole(
            "link",
            { name: "Connect" },
          );
        else expect(bar(view)).toBeNull();
        // An admin's app asked once, as it opened. A member's never does.
        expect(refreshes).toHaveLength(who === "admin" ? 1 : 0);
      } finally {
        cleanup();
        clock.stop();
      }
    },
  );

  // It was told to connect first, which a key that has ended can't until somebody pays.
  test.each([
    ["trial_ended", "Add a card"],
    ["payment_failed", "Update your card"],
    ["cancelled", "Start the plan again"],
    [null, "Open billing"],
  ] as const)(
    "for %s and not connected, it is paying first, then connecting, with a new key as the second way",
    async (reason, press) => {
      billing = state("locked", { connected: false, lockReason: reason });
      const view = show();
      await readOnly(view);
      act(() => void stopIfReadOnly());
      const why = within(await view.findByRole("dialog"));
      expect(
        why
          .getAllByRole("link")
          .map((link) => link.getAttribute("href"))
          .sort(),
      ).toEqual(
        [BILLING_PAGE, MANAGEMENT_PATH, KEY_PAGE_URL, KEY_GUIDE_URL].sort(),
      );
      const steps = why.getAllByRole("listitem");
      expect(steps).toHaveLength(2);
      why.getByRole("link", { name: press });

      fireEvent.click(
        within(steps[0] as HTMLElement).getByRole("link", {
          name: "Managed updates",
        }),
      );
      await view.findByRole("heading", { level: 1, name: "Managed updates" });
      expect(view.queryByRole("dialog")).toBeNull();
      await readOnly(view);
    },
  );

  test("not connected and with no address from the server, the billing page still opens", async () => {
    billing = state("locked", {
      billingUrl: null,
      connected: false,
      lockReason: "trial_ended",
    });
    const view = show();
    await readOnly(view);
    expect(
      view.getByRole("link", { name: "Add a card" }).getAttribute("href"),
    ).toBe(BILLING_PAGE_URL);
  });

  test("a member of one that isn't connected is still only told to ask an admin", async () => {
    role = "member";
    billing = state("locked", { connected: false, lockReason: "trial_ended" });
    const view = show();
    await readOnly(view);
    expect(view.queryByRole("link")).toBeNull();
    expect(view.queryByRole("list")).toBeNull();
  });
});

/**
 * The page loaded from nothing: the app's own sign-in gate and its loading state. `component` is the
 * signed-in route's own, unless the test puts a lighter app behind the same `BillingLayer`.
 */
describe("on load", () => {
  /** How many times a page of the app was drawn. */
  let drawn: number;
  beforeEach(() => {
    drawn = 0;
  });

  function load(component?: () => React.ReactNode) {
    const gate = AuthedRoute.options as unknown as Record<string, unknown>;
    const root = createRootRouteWithContext<RouterContext>()({
      component: Outlet,
    });
    const authed = createRoute({
      id: "_authed",
      getParentRoute: () => root,
      ...{
        beforeLoad: gate.beforeLoad,
        pendingComponent: gate.pendingComponent,
        pendingMs: gate.pendingMs,
        pendingMinMs: gate.pendingMinMs,
        component: component ?? gate.component,
      },
    } as never) as unknown as AnyRoute;
    const page = (at: string) =>
      createRoute({
        getParentRoute: () => authed,
        path: at,
        component: () => {
          drawn += 1;
          return <p data-testid="app">The app</p>;
        },
      } as never) as unknown as AnyRoute;
    const router = createRouter({
      routeTree: root.addChildren([
        authed.addChildren([page("/"), page("/bots")]),
      ]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
      context: { queryClient },
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    return { ...view, router };
  }
  const light = () => (
    <BillingLayer>
      <Outlet />
    </BillingLayer>
  );
  /** Holds every billing answer until it is let go. */
  function hold() {
    const { promise, resolve } = Promise.withResolvers<void>();
    held = promise;
    return resolve;
  }
  const asked = () => waitFor(() => expect(reads).toBe(1), { timeout: 5_000 });
  const quiet = (ms: number) =>
    act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  test("a locked OpenBot opens read-only from the start, never on an app that looks as if Bots run", async () => {
    billing = state("locked", { lockReason: "payment_failed" });
    const letGo = hold();
    const view = load();
    await asked();
    await quiet(300);
    expect(drawn).toBe(0);
    letGo();
    await view.findByTestId("app");
    expect(isReadOnly(view)).toBeTrue();
    await waitFor(() =>
      expect(
        ServerSocket.opened.map((socket) => new URL(socket.url).pathname),
      ).toEqual(["/api/v2/organizations/default/conversation-events"]),
    );
    expect(reads).toBe(1);
  });

  test("a slow answer holds the app a few seconds at most, once, and still counts when it comes", async () => {
    billing = state("locked", { lockReason: "payment_failed" });
    const letGo = hold();
    const view = load(light);
    await asked();
    await quiet(1_000);
    expect(drawn).toBe(0);
    await view.findByTestId("app", {}, { timeout: 4_000 });
    // Still no answer, and a move inside the app doesn't wait for it again.
    const before = performance.now();
    await act(() => view.router.navigate({ to: "/bots" } as never));
    expect(view.router.state.location.pathname).toBe("/bots");
    expect(performance.now() - before).toBeLessThan(1_000);
    expect(reads).toBe(1);
    letGo();
    await readOnly(view);
  }, 15_000);

  test("an answer that fails opens the app at once", async () => {
    failing = true;
    const view = load(light);
    const before = performance.now();
    await view.findByTestId("app", {}, { timeout: 2_500 });
    expect(performance.now() - before).toBeLessThan(2_500);
    expect(payment(view)).toBeNull();
    expect(stopIfReadOnly()).toBeFalse();
  });

  test.each([
    ["OpenBot Cloud and OpenBot Desktop's own", false],
    ["a server older than the license", undefined],
  ])("%s waits for nothing and asks nothing", async (_what, says) => {
    licenceStatus = says;
    hold();
    const view = load(light);
    await view.findByTestId("app", {}, { timeout: 2_500 });
    expect(reads).toBe(0);
  });
});

describe("Admin's License page", () => {
  /** Where the page's button leads, and the bar's over it, which is the same place. */
  const press = async (view: View, name: string) => {
    const links = await view.findAllByRole("link", { name });
    const to = new Set(links.map((link) => link.getAttribute("href")));
    expect(to.size).toBe(1);
    return [...to][0];
  };

  test.each([
    ["a trial with no card", () => trial(), "Add a card", "12 days left"],
    [
      "a trial with a card on file",
      () => trial({ locksAt: null }),
      "Update card",
      "You're charged from January 21, 2027",
    ],
    ["a paid plan", () => state("paid"), "Open billing", "Monthly plan"],
    [
      "a cancelled plan",
      () => state("paid", { locksAt: at(19.2) }),
      "Keep your plan",
      "Your plan ends on January 28, 2027",
    ],
    ["a failed payment", () => failed(), "Update card", "January 13, 2027"],
  ])("%s", async (_what, answer, action, said) => {
    billing = answer();
    const view = show("/admin/license");
    expect(await press(view, action)).toBe(BILLING_PAGE);
    expect(plain(view.container)).toContain(said);
    // Its license renews through managed updates, so there is no key to put in.
    expect(
      view.queryByRole("button", { name: "Copy the key command" }),
    ).toBeNull();
    const asks = view.queryByRole("button", { name: "Ask for more time" });
    expect(asks !== null).toBe(billing.status === "trial");
  });

  test("not connected, connecting comes before paying", async () => {
    billing = trial({ connected: false });
    const view = show("/admin/license");
    expect(await press(view, "Open managed updates")).toBe("/admin/management");
    expect(view.queryByRole("link", { name: "Add a card" })).toBeNull();
    // Its terms approve the connection, so there are only the three steps for a key.
    expect(view.getAllByRole("listitem")).toHaveLength(3);
  });

  // What the server answers an OpenBot that never connected: the state from its key, and no dates.
  const neverConnected = () =>
    trial({
      billingUrl: null,
      connected: false,
      locksAt: null,
      trialDaysLeft: null,
      trialEndsAt: null,
    });

  test("a trial that never connected is told of its end from its key, and to connect while it runs", async () => {
    billing = neverConnected();
    const view = show("/admin/license");
    expect(await press(view, "Open managed updates")).toBe("/admin/management");
    expect(plain(view.container)).toContain("January 21, 2027");
    cleanup();
    const home = show();
    const shown = await home.findByRole("complementary", BAR);
    expect(plain(shown)).toContain("January 21, 2027");
    within(shown).getByRole("link", { name: "Open managed updates" });
  });

  test("once it has ended the card comes first, and the steps for a new key stay as the second way", async () => {
    keyEnds = at(-1);
    billing = neverConnected();
    const view = show("/admin/license");
    expect(await press(view, "Add a card")).toBe(BILLING_PAGE_URL);
    expect(
      view.queryByRole("link", { name: "Open managed updates" }),
    ).toBeNull();
    const steps = view.getAllByRole("listitem");
    expect(steps).toHaveLength(4);
    expect(
      within(steps[0] as HTMLElement)
        .getByRole("link")
        .getAttribute("href"),
    ).toBe(KEY_PAGE_URL);
    expect(
      within(steps[3] as HTMLElement)
        .getByRole("link")
        .getAttribute("href"),
    ).toBe(MANAGEMENT_PATH);
    cleanup();
    const home = show();
    const shown = await home.findByRole("complementary", BAR);
    expect(
      within(shown)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([BILLING_PAGE_URL]);
  });

  test("back from paying there, on one that isn't connected, the person is taken to Connect", async () => {
    management = { state: "not-connected", agentInstalledByChart: true };
    keyEnds = at(-1);
    billing = trial({
      connected: false,
      locksAt: at(-1),
      trialEndsAt: at(-1),
    });
    refreshed = [state("paid", { asOf: at(0.01), connected: false })];
    const view = show("/admin/license");
    fireEvent.click(await view.findByRole("link", { name: "Add a card" }));
    backFromBilling();
    await view.findByRole("button", { name: "Connect" });
    expect(view.router.state.location.pathname).toBe(MANAGEMENT_PATH);
  });

  // A trial from before billing states: only the billing page's address says it can be paid for.
  test.each([
    ["with the billing page's address, a card is what it is asked for", true],
    ["with none, it is told who to email, as it always was", false],
  ])("an ended trial with no billing state: %s", async (_what, sold) => {
    keyEnds = at(-1);
    billing = state("none", { billingUrl: sold ? BILLING_PAGE : null });
    const view = show("/admin/license");
    if (sold) {
      expect(await press(view, "Add a card")).toBe(BILLING_PAGE);
      // Connected, most hear of the payment by themselves. The steps for a key stay for those that don't,
      // with no connection to approve.
      expect(view.getAllByRole("listitem")).toHaveLength(3);
      expect(plain(view.container)).toContain(KEY_IF_STILL_ENDED);
    } else await view.findAllByRole("link", { name: SALES });
    expect(
      view.queryByRole("link", { name: sold ? SALES : "Add a card" }),
    ).toBeNull();
    cleanup();
    const home = show();
    const shown = within(await home.findByRole("complementary", BAR));
    expect(
      shown.getAllByRole("link").map((link) => link.getAttribute("href")),
    ).toEqual(sold ? [BILLING_PAGE] : [LICENSE_PATH, `mailto:${SALES}`]);
  });

  // Its ended key connects nothing, paid or not: only a new key does.
  test("an ended trial with no billing state, not connected: a card, then a new key, never Connect", async () => {
    keyEnds = at(-1);
    billing = state("none", { connected: false });
    const view = show("/admin/license");
    fireEvent.click(await view.findByRole("link", { name: "Add a card" }));
    expect(plain(view.container)).toContain(CARD_THEN_KEY);
    expect(plain(view.container)).not.toContain(CARD_THEN_CONNECT);
    expect(view.getAllByRole("listitem")).toHaveLength(4);
    // Nothing is heard here until the new key is in, so coming back asks nothing.
    backFromBilling();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(refreshes).toEqual([]);
    cleanup();
    const home = show();
    expect(
      within(await home.findByRole("complementary", BAR))
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([BILLING_PAGE, LICENSE_PATH]);
  });

  test("while it still runs an admin can add a card, with no day it is charged from said", async () => {
    billing = state("none");
    const view = show("/admin/license");
    expect(await press(view, "Add a card")).toBe(BILLING_PAGE);
    expect(plain(view.container)).toContain("12 days left");
    expect(plain(view.container)).not.toContain("charged");
    view.getByRole("button", { name: "Copy the key command" });
    cleanup();
    queryClient.clear();
    billing = state("none", { billingUrl: null });
    const none = show("/admin/license");
    await none.findByRole("button", { name: "Ask for more time" });
    expect(none.queryByRole("link", { name: "Add a card" })).toBeNull();
  });

  // Being able to pay never pauses one, and is only an admin's to see.
  test.each([
    ["running", 12.2],
    ["ended", -1],
  ])(
    "a trial with no billing state, %s: never paused, and a member sees nothing",
    async (_what, ends) => {
      keyEnds = at(ends);
      billing = state("none");
      const view = show();
      await view.findByRole("complementary", BAR);
      view.getByTestId("app");
      expect(plain(view.container)).not.toMatch(/pause|lock/i);
      cleanup();
      queryClient.clear();
      reads = 0;
      role = "member";
      billing = state("none", { canPay: false, billingUrl: null });
      const theirs = show();
      await settled(theirs);
      expect(bar(theirs)).toBeNull();
      theirs.getByTestId("app");
    },
  );

  test.each([
    ["while its key runs", 12.2],
    ["once its key has ended", -1],
  ])(
    "paid and not connected, %s, it is asked to connect, never to pay again",
    async (_when, ends) => {
      keyEnds = at(ends);
      billing = state("paid", { connected: false });
      const view = show("/admin/license");
      expect(await press(view, "Connect")).toBe("/admin/management");
      expect(plain(view.container)).toContain(CONNECT_TO_RENEW);
      expect(plain(view.container)).not.toContain(CONNECT_TO_PAY);
      expect(view.getAllByRole("listitem")).toHaveLength(4);
    },
  );
});

describe("the bar, paid and not connected", () => {
  const notConnected = (over: Partial<Billing> = {}) =>
    state("paid", { connected: false, ...over });

  test.each([
    ["on a plan that goes on", null, CONNECT_TO_RENEW],
    ["on a plan set to end", 19.2, CONNECT_TO_KEEP_UP],
  ] as const)(
    "asks an admin to connect, %s, and leads to where it is done",
    async (_which, ends, why) => {
      billing = notConnected({ locksAt: ends === null ? null : at(ends) });
      const view = show();
      const shown = await view.findByRole("complementary", BAR);
      expect(plain(shown)).toContain(why);
      expect(
        within(shown)
          .getAllByRole("link")
          .map((link) => [link.textContent, link.getAttribute("href")]),
      ).toEqual([["Connect", MANAGEMENT_PATH]]);
      // It asks for no payment, and says nothing was shown to anybody.
      expect(refreshes).toEqual([]);
      expect(recorded).toEqual([]);
    },
  );

  test("a member never sees it", async () => {
    role = "member";
    billing = notConnected();
    const view = show();
    await settled(view);
    expect(bar(view)).toBeNull();
  });

  test("closed, it is gone for the day and back the next, and the trial's bar closed before it doesn't hide it", async () => {
    billing = trial();
    const before = show();
    fireEvent.click(
      within(await before.findByRole("complementary", BAR)).getByRole(
        "button",
        { name: "Dismiss" },
      ),
    );
    await waitFor(() => expect(bar(before)).toBeNull());
    cleanup();
    queryClient.clear();

    billing = notConnected();
    const view = show();
    fireEvent.click(
      within(await view.findByRole("complementary", BAR)).getByRole("button", {
        name: "Dismiss",
      }),
    );
    await waitFor(() => expect(bar(view)).toBeNull());
    cleanup();
    setSystemTime(new Date(NOW + DAY));
    await show().findByRole("complementary", BAR);
  });

  test("it goes once the approval is in, and Managed updates reads the state again by itself", async () => {
    billing = notConnected();
    management = { state: "not-connected", agentInstalledByChart: true };
    const view = show();
    fireEvent.click(await view.findByRole("link", { name: "Connect" }));
    const connect = await view.findByRole("button", { name: "Connect" });
    management = {
      state: "waiting-for-approval",
      agentInstalledByChart: true,
      userCode: "WDJB-MJHT",
      verificationUri: "https://billing.example.com/approve",
    };
    fireEvent.click(connect);
    await view.findByText("WDJB-MJHT");
    expect(connects).toBe(1);
    // Approved: the server says it is connected before its agent has reported in.
    management = { state: "connecting", agentInstalledByChart: true };
    billing = state("paid");
    await queryClient.refetchQueries({ queryKey: ["management", "status"] });
    await view.findByText("Connecting");
    await waitFor(() =>
      expect(queryClient.getQueryData<Billing>(billingKey)?.connected).toBe(
        true,
      ),
    );
    await view.router.navigate({ to: "/" } as never);
    await settled(view);
    expect(bar(view)).toBeNull();
  });
});

describe("Managed updates", () => {
  const off = (view: View) =>
    view.queryByRole("button", { name: "Disconnect" });

  // Whoever had just paid still read, in red, that they had to pay first.
  test.each([
    ["while the page stays open", "stays"],
    ["and the page is opened again after paying", "again"],
  ] as const)(
    "Connect refused before paying, %s: once it is paid the refusal is gone",
    async (_when, how) => {
      refusal = "It can't connect until its plan is paid for.";
      const unconnected = {
        state: "not-connected",
        agentInstalledByChart: true,
      };
      management = unconnected;
      keyEnds = at(-1);
      billing = state("locked", {
        connected: false,
        lockReason: "trial_ended",
      });
      const view = show("/admin/management");
      fireEvent.click(await view.findByRole("button", { name: "Connect" }));
      await view.findByText(refusal);
      const paid = state("paid", { asOf: at(0.01), connected: false });
      // Paid, the server no longer says it either.
      management = unconnected;
      if (how === "again") {
        refreshed = [paid];
        await view.router.navigate({ to: "/bots" } as never);
        await readOnly(view);
        await waitFor(() => expect(refreshes).toHaveLength(1));
        fireEvent.click(view.getByRole("button", { name: "Check again" }));
        await waitFor(() =>
          expect(view.router.state.location.pathname).toBe(MANAGEMENT_PATH),
        );
      } else {
        billing = paid;
        backFromBilling();
      }
      await view.findByText(/^Your plan is paid\./);
      await waitFor(() => expect(view.queryByText(refusal ?? "")).toBeNull());
      // One said since is a new one, and stays.
      refusal = "It isn't answering right now.";
      fireEvent.click(view.getByRole("button", { name: "Connect" }));
      await view.findByText(refusal);
    },
  );

  test("a license that ended with nothing paid leads to paying, which Connect waits for", async () => {
    management = { state: "not-connected", agentInstalledByChart: true };
    keyEnds = at(-1);
    billing = state("locked", { connected: false, lockReason: "trial_ended" });
    const view = show("/admin/management");
    await view.findByRole("button", { name: "Connect" });
    fireEvent.click(view.getByRole("link", { name: "License" }));
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe(LICENSE_PATH),
    );
    for (const link of await view.findAllByRole("link", { name: "Add a card" }))
      expect(link.getAttribute("href")).toBe(BILLING_PAGE);
  });

  /*
   * Somebody had just paid, and what they read first was in red: the service no longer knows this OpenBot.
   * That is why there is a Connect to press, so it is said under the good news. What fails is still an error.
   */
  const NO_LONGER_KNOWN =
    "The managed updates service no longer knows this OpenBot.";
  const ENDED_THERE = `${NO_LONGER_KNOWN} Connect again to set it up.`;
  const endedThere = (over: Record<string, unknown> = {}) => ({
    state: "not-connected",
    agentInstalledByChart: true,
    lastError: ENDED_THERE,
    ...over,
  });

  test.each([
    ["by the chart", true, NO_LONGER_KNOWN],
    ["by hand", false, ENDED_THERE],
  ] as const)(
    "newly paid on a connection that had ended, the agent installed %s: why is said under it, and is no error",
    async (_how, agentInstalledByChart, said) => {
      management = endedThere({ agentInstalledByChart });
      billing = state("paid", { since: at(-0.01), connected: false });
      const view = show("/admin/management");
      await view.findByText(said);
      expect(view.queryByRole("alert")).toBeNull();
      expect(plain(view.container)?.indexOf("Your plan is paid.")).toBeLessThan(
        plain(view.container)?.indexOf(said) ?? -1,
      );
      expect(plain(view.container)?.split(NO_LONGER_KNOWN)).toHaveLength(2);

      refusal = "It isn't answering right now.";
      fireEvent.click(view.getByRole("button", { name: "Connect" }));
      expect(plain(await view.findByRole("alert"))).toBe(refusal);
    },
  );

  test.each([
    [
      "paid for long ago",
      () => state("paid", { since: at(-30), connected: false }),
      ENDED_THERE,
    ],
    ["on its trial", () => trial({ connected: false }), ENDED_THERE],
    ["on no plan", () => state("none", { since: null }), ENDED_THERE],
    [
      "newly paid, with a code that nobody approved",
      () => state("paid", { since: at(-0.01), connected: false }),
      "The code expired before anybody approved it. Connect again to get a new one.",
    ],
  ] as const)("%s, what went wrong is an error", async (_when, plan, said) => {
    management = endedThere({ lastError: said });
    billing = plan();
    const view = show("/admin/management");
    expect(plain(await view.findByRole("alert"))).toBe(said);
    expect(plain(view.container)?.split(said)).toHaveLength(2);
  });

  // The connection there is goes on until the next is approved, so nothing asks to connect elsewhere.
  test.each([
    ["paid", () => state("paid")],
    ["on its trial", () => trial()],
  ] as const)(
    "%s, with an agent that never finished connecting: what happened, Connect, and no bar for it",
    async (_where, standing) => {
      const late = "The agent didn't finish connecting within an hour.";
      management = {
        state: "not-connected",
        agentInstalledByChart: true,
        lastError: late,
      };
      billing = standing();
      const view = show("/admin/management");
      await view.findByText(late);
      expect(plain(view.container)).toContain("tries again every hour");
      expect(plain(view.container)).not.toContain("Your plan is paid");
      expect(off(view)).toBeNull();
      management = {
        state: "waiting-for-approval",
        agentInstalledByChart: true,
        userCode: "WDJB-MJHT",
        verificationUri: "https://billing.example.com/approve",
      };
      fireEvent.click(view.getByRole("button", { name: "Connect" }));
      await view.findByText("WDJB-MJHT");
      expect(view.queryByText(late)).toBeNull();
      await view.router.navigate({ to: "/" } as never);
      await settled(view);
      const asks = bar(view);
      if (asks)
        expect(
          within(asks).queryByRole("link", { name: "Connect" }),
        ).toBeNull();
    },
  );

  test("on the monthly plan there is no Disconnect, and why is said", async () => {
    billing = state("paid");
    const view = show("/admin/management");
    await view.findByText(
      "Managed updates stay connected on the monthly plan, because that's how your license renews.",
    );
    expect(off(view)).toBeNull();
  });

  // The list a trial is told of left out the report its bill is worked out from.
  test("a trial of the plan is told of the report its bill is worked out from, and no other trial is", async () => {
    sharingRequired = true;
    billing = trial({});
    const view = show("/admin/management");
    await view.findByText("Required on a trial");
    for (const row of [...SHARED_ON_A_TRIAL, SHARED_FOR_THE_BILL]) {
      expect(view.getByText(row.title)).toBeTruthy();
      expect(view.getByText(row.description)).toBeTruthy();
    }
    cleanup();
    queryClient.clear();
    billing = state("none");
    const other = show("/admin/management");
    await other.findByText("Required on a trial");
    expect(other.queryByText(SHARED_FOR_THE_BILL.title)).toBeNull();
  });

  // Once the plan was paid for, the page stopped saying what was shared while the report went on.
  const countsOrHealth = SHARED_ON_A_TRIAL.filter((row) => row.countsOrHealth);
  const always = SHARED_ON_A_TRIAL.filter((row) => !row.countsOrHealth);
  const told = async (view: View, rows: readonly Shared[]) => {
    const list = (
      await view.findByRole("heading", { name: "Shared on the monthly plan" })
    ).closest("section");
    if (!list) throw new Error("no section");
    const titles = [
      ...SHARED_ON_A_TRIAL.map((row) => row.title),
      SHARED_FOR_THE_BILL.title,
    ].filter((title) => within(list).queryByText(title) !== null);
    expect(titles).toEqual(rows.map((row) => row.title));
    view.getByRole("heading", { name: "Never shared" });
    view.getByRole("heading", { name: "Disconnect" });
    expect(off(view)).toBeNull();
  };

  test.each([
    ["paid", () => state("paid")],
    ["behind on a payment", () => failed()],
  ])(
    "on the plan, %s, it goes on saying what is shared",
    async (_what, answer) => {
      kind = "paid";
      billing = answer();
      await told(show("/admin/management"), [...always, SHARED_FOR_THE_BILL]);
    },
  );

  test.each([
    ["it started on a trial and hasn't restarted", true, "not-set-up"],
    ["upgrades are set up", false, "on"],
  ] as const)(
    "paid, the counts and health metrics are among it while %s",
    async (_why, started, set) => {
      kind = "paid";
      sharingRequired = started;
      upgrades = set;
      billing = state("paid");
      expect(countsOrHealth).toHaveLength(3);
      await told(show("/admin/management"), [
        ...SHARED_ON_A_TRIAL,
        SHARED_FOR_THE_BILL,
      ]);
    },
  );

  test("on any other license it is there, as before", async () => {
    const view = show("/admin/management");
    await waitFor(() => expect(off(view)).not.toBeNull());
    expect(
      view.queryByRole("heading", { name: "Shared on the monthly plan" }),
    ).toBeNull();
  });
});

describe("a license with no billing state is as it was", () => {
  test.each([
    ["none", () => state("none", { billingUrl: null })],
    ["a status this app doesn't know", () => state("on_hold")],
    ["a server older than the address", () => null],
  ])("%s", async (_what, answer) => {
    billing = answer();
    const view = show();
    const shown = await view.findByRole("complementary", BAR);
    within(shown).getByRole("link", { name: "Put in a new key" });
    cleanup();
    const page = show("/admin/license");
    await page.findByRole("button", { name: "Copy the key command" });
  });

  test.each([
    ["OpenBot Cloud and OpenBot Desktop's own", false],
    ["a server older than the license", undefined],
  ])("%s is never asked", async (_what, says) => {
    licenceStatus = says;
    billing = state("locked");
    const view = show();
    await view.findByTestId("app");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(view.getByTestId("app")).toBeTruthy();
    expect(reads).toBe(0);
  });
});
