import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import {
  BillingEntry,
  HiddenRailOpeners,
} from "@/components/redesign-shell/settings-openers";
import {
  ShellProvider,
  useShell,
} from "@/components/redesign-shell/shell-state";
import { followHistory, goBackToApp } from "@/lib/history-trail";
import { settleReactWork } from "./settle-react-work";

/**
 * The ways into Settings from outside it, in the new design, as the design's buttons open it: the
 * gear opens Settings at General (`data-do="settings"`), the plan entry at Billing
 * (`data-do="billing"`). While the rail is hidden (focus mode on a desktop), the page's head still
 * offers them: the gear away from Home, the plan entry at Home. Back from Settings returns to the
 * page it was opened from.
 *
 * Drawn for real: the openers inside the frame's own shell state, in a router whose history the
 * app's history trail follows. Billing has no page of its own on this branch, so it opens the page
 * the plan is on today.
 */

const originalFetch = globalThis.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/", width: 1440 });
  // The shell reads the conversation a page is in, to know its Bot: none here.
  globalThis.fetch = (async () =>
    Response.json({ detail: "Not here." }, { status: 404 })) as never;
});
const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const stop of stops.splice(0)) stop();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** Focus mode, as Shift+Mod+B sets it. */
function FocusMode({ on }: { on: boolean }) {
  const shell = useShell();
  useEffect(() => shell.setFocusMode(on), [on, shell.setFocusMode]);
  return null;
}

function draw(path: string, { focusMode }: { focusMode: boolean }) {
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <FocusMode on={focusMode} />
        <nav aria-label="Rail">
          <BillingEntry />
        </nav>
        <header>
          <HiddenRailOpeners />
        </header>
        <Outlet />
      </ShellProvider>
    ),
  });
  const page = (at: string) =>
    createRoute({
      getParentRoute: () => root,
      path: at,
      component: () => <main data-at={at} />,
    });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren([
      page("/"),
      page("/channel/$channelId"),
      page("/settings"),
      page("/settings/organization"),
    ]),
  });
  stops.push(followHistory(router as never));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

const at = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;

test("the rail's plan entry opens Settings at Billing, and Back returns to the conversation", async () => {
  const { view, router, user } = draw("/channel/c1", { focusMode: false });
  const rail = await view.findByRole("navigation", { name: "Rail" });
  const billing = rail.querySelector("a[aria-label='Billing']");
  expect(billing?.getAttribute("href")).toBe("/settings/organization");
  await user.click(billing as HTMLElement);
  await waitFor(() => expect(at(router)).toBe("/settings/organization"));

  await act(async () => {
    expect(goBackToApp(router as never)).toBe(true);
  });
  await waitFor(() => expect(at(router)).toBe("/channel/c1"));
});

test("with the rail hidden, a conversation's head offers the gear, which opens Settings at General", async () => {
  const { view, router, user } = draw("/channel/c1", { focusMode: true });
  const gear = await view.findByRole("link", { name: "Global settings" });
  expect(gear.getAttribute("href")).toBe("/settings");
  await user.click(gear);
  await waitFor(() => expect(at(router)).toBe("/settings"));

  await act(async () => {
    expect(goBackToApp(router as never)).toBe(true);
  });
  await waitFor(() => expect(at(router)).toBe("/channel/c1"));
});

test("with the rail hidden, Home's head offers the plan entry instead of the gear", async () => {
  const { view } = draw("/", { focusMode: true });
  const head = await view.findByRole("banner");
  await waitFor(() =>
    expect(
      head.querySelector("a[aria-label='Billing']")?.getAttribute("href"),
    ).toBe("/settings/organization"),
  );
  expect(head.querySelector("a[aria-label='Global settings']")).toBeNull();
});

test("with the rail shown, the head adds nothing: the rail has both", async () => {
  const { view } = draw("/channel/c1", { focusMode: false });
  await view.findByRole("navigation", { name: "Rail" });
  expect((await view.findByRole("banner")).querySelector("a")).toBeNull();
});
