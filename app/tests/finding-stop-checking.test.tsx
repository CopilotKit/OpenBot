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
import { FindingPage } from "@/components/inbox/finding-page";
import { getListCheckInsResponseMock } from "@/lib/api/generated/check-ins/check-ins.msw";
import type { CheckIn } from "@/lib/api/generated/model";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotsList, sentRequest } from "./bots-api";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { CHECK_IN_ITEMS_PATH, CHECK_INS_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * STOP CHECKING, ON A FINDING (today's finding menu: "Stop checking {subject}").
 *
 * FOUND RESTORING 1.5's DROPPED FEATURES: the new design's finding page had Work on it and Dismiss,
 * and no way to turn off the focus that raised it, which today's Inbox has. Placed beside its
 * siblings, it turns that focus off through the same call its switch on Proactivity uses, and goes
 * once the focus is off. Drawn by the real page over a stand-in server answering in the API's shapes.
 */
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const SALES = "bot_sales";
const at = "2026-12-31T11:30:00.000Z";

/** The Sales Bot's focus on renewals, in the spec's example's shape. */
const FOCUS: CheckIn = (() => {
  const [example] = getListCheckInsResponseMock().checkIns;
  if (!example) throw new Error("the spec's example has a check-in");
  return { ...example, id: "chk_renewals", botId: SALES, subject: "renewals" };
})();

const FINDING = {
  id: "find_renewal",
  botId: SALES,
  checkInId: FOCUS.id,
  title: "Acme's renewal is past due",
  detail: "Nobody has replied since Monday.",
  status: "open",
  sourceApp: null,
  sourceRef: null,
  sourceLink: null,
  excerpt: null,
  openedAt: at,
  createdAt: at,
  updatedAt: at,
};

const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;
let focus: CheckIn = FOCUS;
let writes: { method: string; path: string; body: unknown }[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:53115/" });
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1:53115");
      const sent = sentRequest(input, init);
      const method = sent.method.toUpperCase();
      if (method !== "GET")
        writes.push({ method, path: url.pathname, body: sent.body });
      if (url.pathname.endsWith("/deployment"))
        return Response.json({ edition: "team", redesign: true, inbox: true });
      if (url.pathname === ME_PATH)
        return meResponse({
          user: { id: "riley", role: "user", email: "riley@example.test" },
        });
      if (url.pathname === `${ME_PATH}/chief-of-staff`)
        return Response.json({ chiefOfStaff: null, off: null });
      const bots = answerBotsList(input, init, {
        visible: [{ id: SALES, name: "Sales", avatarSeed: "sales" }],
      });
      if (bots) return bots;
      if (
        method === "GET" &&
        url.pathname === `${CHECK_IN_ITEMS_PATH}/${FINDING.id}`
      )
        return Response.json({ checkInItem: FINDING });
      if (method === "GET" && url.pathname === CHECK_INS_PATH)
        return Response.json({
          checkIns: [focus],
          allowed: true,
          nextCursor: null,
        });
      if (method === "PATCH" && url.pathname === `${CHECK_INS_PATH}/${FOCUS.id}`) {
        focus = { ...focus, ...(sent.body as Partial<CheckIn>) };
        return Response.json({ checkIn: focus });
      }
      return problem(404, "Not served here.", "NOT_FOUND");
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(async () => {
  cleanup();
  queryClient.clear();
  await settleReactWork();
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  setCurrentOrganization(originalOrganization);
  await GlobalRegistrator.unregister();
});

/** Queries over the whole page, read once the page's document is registered. */
const screen = {
  findByRole: (...args: Parameters<ReturnType<typeof within>["findByRole"]>) =>
    within(document.body).findByRole(...args),
  findByText: (...args: Parameters<ReturnType<typeof within>["findByText"]>) =>
    within(document.body).findByText(...args),
  getByText: (...args: Parameters<ReturnType<typeof within>["getByText"]>) =>
    within(document.body).getByText(...args),
  queryByRole: (
    ...args: Parameters<ReturnType<typeof within>["queryByRole"]>
  ) => within(document.body).queryByRole(...args),
};

function drawFinding() {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <FindingPage itemId={FINDING.id} />,
    }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("Stop checking, beside Dismiss, turns off the focus that raised the finding, through its switch's call", async () => {
  focus = FOCUS;
  writes = [];
  drawFinding();
  const stop = await screen.findByRole(
    "button",
    { name: "Stop checking renewals" },
    { timeout: 4000 },
  );
  // With its siblings, after Dismiss.
  const buttons = [
    ...(stop.parentElement?.querySelectorAll("button") ?? []),
  ].map((button) => button.textContent);
  expect(buttons.indexOf("Stop checking renewals")).toBeGreaterThan(
    buttons.findIndex((name) => name?.includes("Dismiss")),
  );
  expect(writes).toEqual([]);

  fireEvent.click(stop);
  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: "PATCH",
        path: `${CHECK_INS_PATH}/${FOCUS.id}`,
        body: { enabled: false },
      },
    ]),
  );
  // Once the focus is off there is nothing left to stop.
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Stop checking renewals" }),
    ).toBeNull(),
  );
  // The finding itself stays, to work on or dismiss.
  expect(screen.getByText(FINDING.title)).toBeTruthy();
});

test("a finding whose focus is already off offers no Stop checking", async () => {
  focus = { ...FOCUS, enabled: false };
  writes = [];
  drawFinding();
  await screen.findByText(FINDING.title, undefined, { timeout: 4000 });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  await settleReactWork();
  expect(screen.queryByRole("button", { name: /^Stop checking/ })).toBeNull();
});
