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
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { SpendRow } from "@/components/bot-admin/overview";
import { BotSpendLimitPage } from "@/components/org-pages/bot-spend-limit-page";
import { MonthlySpendPage } from "@/components/org-pages/monthly-spend-page";
import { agentListQueryOptions, agentQueryOptions } from "@/lib/agents/queries";
import type { BotSpendLimit } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's monthly spend limit in the new design, where it moved: Admin settings, Monthly spend, then
 * the Bot's own page (the design's `setBudget`). Through the app's own pages, router and one query
 * client, against a stand-in for the server that answers as the spec and the real routes do
 * (`getBotSpendLimit`, `putBotSpendLimit`, `deleteBotSpendLimit`: only an admin may change it, and a
 * limit is $1 to $1,000,000).
 *
 * - An admin opens a Bot from Monthly spend, sees the bar, raises the limit (one PUT with an
 *   idempotency key), is sent back to Monthly spend, and removes it the same way.
 * - Too low is refused before anything is sent. Cancel goes back where there is no limit.
 * - Somebody the server says can't change it reads it, with nothing to press.
 * - Where Bot admin isn't offered (the personal edition, or a server that doesn't offer it) nothing of
 *   it shows and nothing is read.
 * - With the new design off the address goes to the Bot in Bot admin, where today's form is.
 * - The Bot's Overview in Bot admin opens this page under the new design, and today's form without.
 */

const ORG = "default";
const BOT = "deal-desk";
const PATH = `/api/v2/organizations/${ORG}/bots/${BOT}/spend-limit`;
const requests: { method: string; body?: unknown; key?: string }[] = [];
let limit: BotSpendLimit;

const base = (): BotSpendLimit => ({
  botId: BOT,
  monthlyLimitUsd: 50,
  spentUsd: 44.2,
  unpricedRequests: 0,
  periodStart: "2026-12-01T00:00:00.000Z",
  resetsAt: "2027-01-01T00:00:00.000Z",
  warnAt: 0.85,
  state: "near",
  canChange: true,
  changed: null,
});

const denied = () =>
  HttpResponse.json(
    {
      type: "https://open.bot/errors/permission-denied",
      title: "Forbidden",
      status: 403,
      code: "PERMISSION_DENIED",
      detail: "Only your organization's admins can change a Bot's spend limit.",
    },
    { status: 403 },
  );

const stateFor = (spent: number, cap: number | null) =>
  cap === null
    ? "none"
    : spent >= cap
      ? "reached"
      : spent >= cap * 0.85
        ? "near"
        : "under";

const server = setupServer(
  http.get(`*${PATH}`, () => HttpResponse.json(limit)),
  http.put(`*${PATH}`, async ({ request }) => {
    if (!limit.canChange) return denied();
    const body = (await request.json()) as { monthlyLimitUsd: number };
    limit = {
      ...limit,
      monthlyLimitUsd: body.monthlyLimitUsd,
      state: stateFor(limit.spentUsd, body.monthlyLimitUsd),
    };
    return HttpResponse.json(limit);
  }),
  http.delete(`*${PATH}`, () => {
    if (!limit.canChange) return denied();
    limit = { ...limit, monthlyLimitUsd: null, state: "none" };
    return HttpResponse.json(limit);
  }),
);
server.events.on("request:start", async ({ request }) => {
  const url = new URL(request.url);
  if (!url.pathname.endsWith("/spend-limit")) return;
  requests.push({
    method: request.method,
    ...(request.method === "PUT" ? { body: await request.clone().json() } : {}),
    key: request.headers.get("Idempotency-Key") ?? undefined,
  });
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  setCurrentOrganization(ORG);
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  limit = base();
  document.documentElement.setAttribute("data-redesign", "");
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  queryClient.clear();
  requests.length = 0;
  document.documentElement.removeAttribute("data-redesign");
});
afterAll(async () => {
  setCurrentOrganization(undefined);
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** What the app has read before these pages draw: the design, Bot admin's offer, the Bots. */
function seed({ redesign = true, botAdmin = true } = {}) {
  const keep = (key: readonly unknown[], data: unknown) => {
    queryClient.setQueryDefaults(key, { staleTime: Number.POSITIVE_INFINITY });
    queryClient.setQueryData(key, data);
  };
  keep(deploymentKeys.redesign(ORG), redesign);
  keep(deploymentKeys.botAdmin(ORG), botAdmin);
  const bot = {
    id: BOT,
    name: "Deal Desk",
    avatarSeed: "deal-desk",
    finish: null,
  };
  keep(agentQueryOptions(BOT).queryKey, bot);
  keep(agentListQueryOptions(false, "organization").queryKey, [bot]);
}

/** The app's pages at their addresses, opened at `at`. */
function open(at: string) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [at] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/admin/spend",
        component: MonthlySpendPage,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/admin/spend/$botId",
        component: function Page() {
          return <BotSpendLimitPage botId={BOT} />;
        },
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/admin",
        component: () => <p>Admin</p>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/bot-admin/$botId",
        component: () => <SpendRow botId={BOT} />,
      }),
    ]),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return router;
}

const page = () => within(document.body);
const field = () =>
  page().getByLabelText("Monthly limit in USD") as HTMLInputElement;

test("an admin opens a Bot from Monthly spend, raises its limit, and is back on Monthly spend", async () => {
  seed();
  const router = open("/admin/spend");
  const user = userEvent.setup({ document });
  await user.click(await page().findByRole("link", { name: /Deal Desk/ }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/admin/spend/${BOT}`),
  );

  const bar = await page().findByRole("progressbar", { name: "Monthly spend" });
  expect(bar.getAttribute("aria-valuetext")).toBe("$44.20 of $50.00");
  expect(
    bar.closest("[data-spend-state]")?.getAttribute("data-spend-state"),
  ).toBe("near");
  expect(field().value).toBe("50");
  expect(field().type).toBe("number");
  // Back leads to Monthly spend (the app's Back is a link drawn as a button).
  expect(
    page().getByRole("button", { name: "Monthly spend" }).getAttribute("href"),
  ).toBe("/admin/spend");

  // Under $1 is refused here, before anything is sent.
  await user.clear(field());
  await user.type(field(), "0.5");
  await user.click(page().getByRole("button", { name: "Save" }));
  expect(field().getAttribute("aria-invalid")).toBe("true");
  expect(requests.filter((one) => one.method === "PUT")).toHaveLength(0);

  await user.clear(field());
  await user.type(field(), "150");
  await user.click(page().getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/admin/spend"),
  );
  const puts = requests.filter((one) => one.method === "PUT");
  expect(puts).toHaveLength(1);
  expect(puts[0]?.body).toEqual({ monthlyLimitUsd: 150 });
  expect(puts[0]?.key).toBeTruthy();
  // Monthly spend shows the new limit at once, from the answer.
  expect(
    (await page().findByRole("link", { name: /Deal Desk/ })).textContent,
  ).toContain("$44.20 of $150.00");
});

test("Remove limit takes it away and goes back; with no limit there is Cancel and no Remove", async () => {
  seed();
  const router = open(`/admin/spend/${BOT}`);
  const user = userEvent.setup({ document });
  await user.click(await page().findByRole("button", { name: "Remove limit" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/admin/spend"),
  );
  expect(requests.filter((one) => one.method === "DELETE")).toHaveLength(1);
  expect(
    (await page().findByRole("link", { name: /Deal Desk/ })).textContent,
  ).toContain("No limit");

  await user.click(page().getByRole("link", { name: /Deal Desk/ }));
  await page().findByLabelText("Monthly limit in USD");
  expect(field().value).toBe("");
  expect(field().placeholder).toBe("No limit");
  expect(page().queryByRole("progressbar")).toBeNull();
  expect(page().queryByRole("button", { name: "Remove limit" })).toBeNull();
  const cancel = page().getByRole("button", { name: "Cancel" });
  expect(cancel.getAttribute("href")).toBe("/admin/spend");
  await user.click(cancel);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/admin/spend"),
  );
});

test("somebody the server says can't change it reads the limit, with nothing to press", async () => {
  limit = { ...base(), canChange: false };
  seed();
  open(`/admin/spend/${BOT}`);
  await page().findByRole("progressbar", { name: "Monthly spend" });
  expect(document.querySelector("[data-spend-read-only]")).toBeTruthy();
  // The words under the bar never ask somebody who can't raise the limit to raise it.
  expect(page().queryByText(/until you raise the limit/)).toBeNull();
  expect(page().queryByText(/until an admin raises the limit/)).toBeTruthy();
  expect(page().queryByRole("spinbutton")).toBeNull();
  expect(page().queryByRole("button", { name: "Save" })).toBeNull();
  expect(page().queryByRole("button", { name: "Remove limit" })).toBeNull();
});

test("where Bot admin isn't offered, nothing of it shows and the limit is never read", async () => {
  seed({ botAdmin: false });
  open(`/admin/spend/${BOT}`);
  await page().findByText("Not available here");
  await settleReactWork();
  expect(page().queryByRole("progressbar")).toBeNull();
  expect(page().queryByRole("spinbutton")).toBeNull();
  expect(requests).toHaveLength(0);
});

test("with the new design off, the address goes to the Bot in Bot admin, where today's form opens", async () => {
  document.documentElement.removeAttribute("data-redesign");
  seed({ redesign: false });
  const router = open(`/admin/spend/${BOT}`);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/bot-admin/${BOT}`),
  );
  // Today's Overview row opens the limit beside it, not a page of its own.
  const row = await page().findByRole("button", { name: /Spend this month/ });
  expect(row.getAttribute("href")).toBeNull();
  expect(page().queryByRole("link")).toBeNull();
});

test("under the new design the Bot's Overview in Bot admin opens the limit's page in Admin settings", async () => {
  seed();
  const router = open(`/bot-admin/${BOT}`);
  const row = await page().findByRole("link", { name: /Spend this month/ });
  expect(row.getAttribute("href")).toBe(`/admin/spend/${BOT}`);
  await userEvent.setup({ document }).click(row);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/admin/spend/${BOT}`),
  );
  await page().findByLabelText("Monthly limit in USD");
});
