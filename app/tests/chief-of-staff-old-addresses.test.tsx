import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { MADE_EMPTY } from "@/components/chief-of-staff/made-tab";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ChiefRoute } from "@/routes/_authed/_app/chief-of-staff.index";
import { Route as MadeRoute } from "@/routes/_authed/_app/chief-of-staff.made";
import { Route as TasksRoute } from "@/routes/_authed/_app/chief-of-staff.tasks";
import { Route as ItemRoute } from "@/routes/_authed/_app/items.$itemId";
import { ORGANIZATION_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * THE CHIEF OF STAFF'S PAGES ARE OLD ADDRESSES WHERE THE NEW DESIGN IS ON, AND OPENING THEM STARTS
 * NOTHING. With the new design Inbox is the person's work list across their Bots, so the Chief of
 * Staff's page and All tasks send people to Inbox (All tasks on the same row), Made to the Made page
 * of Checks across Bots, and a found item's page to its own page in Inbox. Today's Chief of Staff read can set one up and its first visit
 * can start a look, a paid run, so the redirect happens before any of those pages' loaders run: with
 * the switch on, the only request is the one that asks whether it's on, and nothing is ever sent.
 * Where it's off, today's pages open as they always have.
 *
 * Drawn through the app's own route files (their beforeLoad, loader and component), with the router
 * context the app gives them, against a fake of OpenBot's API that answers in the spec's shapes and
 * records every request.
 */

const DEPLOYMENT = `${ORGANIZATION_PATH}/deployment`;
const CHIEF = `${ORGANIZATION_PATH}/people/me/chief-of-staff`;

const originalFetch = globalThis.fetch;
/** What getDeployment says of the new design; undefined is an older server that says nothing. */
let redesign: boolean | undefined = false;
let sent: { method: string; path: string }[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setCurrentOrganization("default");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  setCurrentOrganization(undefined);
  GlobalRegistrator.unregister();
});

function serve() {
  sent = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const path = pathOf(input);
    sent.push({ method, path });
    if (path === DEPLOYMENT)
      return Response.json({
        edition: "team",
        api: ["v2"],
        ...(redesign === undefined ? {} : { redesign }),
      });
    if (path === CHIEF && method === "GET")
      return Response.json({
        chiefOfStaff: {
          botId: "cos",
          name: "Chief of Staff",
          conversationId: "conv_cos",
          checkInId: "chk_cos",
          createdAt: "2026-12-07T09:00:00Z",
          lastRun: null,
          nextSweepAt: null,
          intervalMinutes: 60,
          covered: 0,
        },
        off: null,
      });
    if (path === `${CHIEF}/made`)
      return Response.json({ made: [], nextCursor: null });
    return Response.json({ detail: "Not found." }, { status: 404 });
  }) as typeof fetch;
}

const stub = (name: string) => () => <p>{name}</p>;

/** The four old addresses, as their route files build them, and stand-ins for Inbox's two pages. */
function drawn(at: string) {
  const root = createRootRoute({ component: Outlet });
  const from = (path: string, options: object) => {
    // A route file's options gain an id, a path and a parent once the generated route tree has been
    // loaded in the same run (another test file may have), so only its own options are reused here.
    const {
      id: _id,
      path: _path,
      getParentRoute: _parent,
      ...own
    } = options as Record<string, unknown>;
    return createRoute({
      ...own,
      getParentRoute: () => root,
      path,
    } as never);
  };
  const router = createRouter({
    routeTree: root.addChildren([
      from("/chief-of-staff", ChiefRoute.options),
      from("/chief-of-staff/tasks", TasksRoute.options),
      from("/chief-of-staff/made", MadeRoute.options),
      from("/items/$itemId", ItemRoute.options),
      from("/", { component: stub("Home") }),
      from("/inbox", { component: stub("Inbox") }),
      from("/inbox/findings/$itemId", { component: stub("A finding") }),
      from("/settings/notifications/checks/made", {
        component: stub("Made, in Checks across Bots"),
      }),
      from("/channel/$channelId", { component: stub("A conversation") }),
      from("/routines", { component: stub("Routines page") }),
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

/** Everything but the question of whether the new design is on. */
const beyondTheSwitch = () => sent.filter((one) => one.path !== DEPLOYMENT);

test("with the new design on, each old address lands where the new design puts it and sends nothing that sets up or runs the Chief of Staff", async () => {
  redesign = true;
  const cases: [string, string, Record<string, unknown>][] = [
    ["/chief-of-staff", "/inbox", {}],
    // What its Bots made: the Made page of Checks across Bots, a list of its own, never the Inbox.
    ["/chief-of-staff/made", "/settings/notifications/checks/made", {}],
    ["/chief-of-staff/tasks", "/inbox", {}],
    [
      "/chief-of-staff/tasks?entry=paused_run%3Apr_1",
      "/inbox",
      { entry: "paused_run:pr_1" },
    ],
    ["/items/item_9", "/inbox/findings/item_9", {}],
    // Onboarding's email "open Chief of Staff with this message": Home, the message ready in the
    // box and no Bot picked, so emails already sent keep handing their message over.
    ["/chief-of-staff?ask=Plan%20my%20week", "/", { ask: "Plan my week" }],
  ];
  for (const [at, lands, search] of cases) {
    serve();
    const { view, router } = drawn(at);
    await waitFor(() => expect(router.state.location.pathname).toBe(lands));
    expect(router.state.location.search).toEqual(search);
    await settleReactWork();
    // Replaced, not pushed: Back doesn't lead to the old address and round again.
    expect(router.history.length).toBe(1);
    // Asked once whether the new design is on, and nothing else: no read of the Chief of Staff (which
    // can set one up), no set-up, no look, and no write of any kind.
    expect(sent.some((one) => one.path === DEPLOYMENT)).toBe(true);
    expect(beyondTheSwitch()).toEqual([]);
    expect(sent.every((one) => one.method === "GET")).toBe(true);
    expect(view.queryByText(MADE_EMPTY)).toBeNull();
    cleanup();
    queryClient.clear();
  }
});

test("with the new design off, today's pages open as they always have", async () => {
  redesign = false;
  serve();
  const made = drawn("/chief-of-staff/made");
  expect(await made.view.findByText(MADE_EMPTY)).toBeTruthy();
  expect(made.router.state.location.pathname).toBe("/chief-of-staff/made");
  // Its loader ran as before: the Chief of Staff was read.
  expect(sent.some((one) => one.path === CHIEF)).toBe(true);
  cleanup();
  queryClient.clear();

  serve();
  const item = drawn("/items/item_9");
  await settleReactWork();
  expect(item.router.state.location.pathname).toBe("/items/item_9");
  expect(item.view.queryByText("A finding")).toBeNull();
});

test("an older server that says nothing of the new design keeps today's pages", async () => {
  redesign = undefined;
  serve();
  const made = drawn("/chief-of-staff/made");
  expect(await made.view.findByText(MADE_EMPTY)).toBeTruthy();
  expect(made.router.state.location.pathname).toBe("/chief-of-staff/made");
});
