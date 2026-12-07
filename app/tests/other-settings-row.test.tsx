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
import { cleanup, render } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type * as React from "react";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * SETTINGS AND ADMIN EACH LINK TO THE OTHER, right under Back to app: Settings offers Admin to whoever
 * the account menu offers it to (an admin), and Admin always offers the person's own Settings. What
 * else either sidebar reads is answered empty: only the two rows are under test.
 */

const server = setupServer(http.all("*", () => HttpResponse.json({})));

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "bypass" });
});
beforeEach(() => {
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function signedInAs(role: "admin" | "owner" | "member") {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "dana",
    email: "dana@acme.test",
    name: "Dana",
    role,
  });
}

/** One sidebar at `start`, with every page it links to answering nothing. */
function open(sidebar: () => React.ReactNode, start: string) {
  const rootRoute = createRootRoute({
    component: () => <SidebarProvider>{sidebar()}</SidebarProvider>,
  });
  const page = (path: string) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [start] }),
    routeTree: rootRoute.addChildren([
      page("/"),
      page("/settings"),
      page("/admin"),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const linkNames = (view: ReturnType<typeof render>) =>
  view.getAllByRole("link").map((link) => link.textContent?.trim());

test("Settings offers Go to Admin settings to an admin, linking to /admin", async () => {
  signedInAs("admin");
  const view = open(() => <SettingsSidebar />, "/settings");

  const row = await view.findByRole("link", { name: "Go to Admin settings" });
  expect(row.getAttribute("href")).toBe("/admin");
});

test("Settings has no Admin row for a member", async () => {
  signedInAs("member");
  const view = open(() => <SettingsSidebar />, "/settings");

  await view.findByRole("link", { name: "Back to app" });
  expect(view.queryByRole("link", { name: "Go to Admin settings" })).toBeNull();
});

test("Settings has no Admin row before the person's role is known", async () => {
  const view = open(() => <SettingsSidebar />, "/settings");

  await view.findByRole("link", { name: "Back to app" });
  expect(view.queryByRole("link", { name: "Go to Admin settings" })).toBeNull();
});

test("Admin always offers Go to your settings, linking to /settings", async () => {
  signedInAs("admin");
  const view = open(() => <AdminSidebar />, "/admin");

  const row = await view.findByRole("link", { name: "Go to your settings" });
  expect(row.getAttribute("href")).toBe("/settings");
});

test("The row ends in a right arrow, in both sidebars", async () => {
  signedInAs("admin");
  const settings = open(() => <SettingsSidebar />, "/settings");
  const toAdmin = await settings.findByRole("link", {
    name: "Go to Admin settings",
  });
  expect(toAdmin.lastElementChild?.classList.contains("icon-arrow-right")).toBe(
    true,
  );
  cleanup();

  const admin = open(() => <AdminSidebar />, "/admin");
  const toSettings = await admin.findByRole("link", {
    name: "Go to your settings",
  });
  expect(
    toSettings.lastElementChild?.classList.contains("icon-arrow-right"),
  ).toBe(true);
});

test("The row comes right after Back to app, in both sidebars", async () => {
  signedInAs("owner");
  const settings = open(() => <SettingsSidebar />, "/settings");
  await settings.findByRole("link", { name: "Go to Admin settings" });
  expect(linkNames(settings).slice(0, 2)).toEqual([
    "Back to app",
    "Go to Admin settings",
  ]);
  cleanup();

  const admin = open(() => <AdminSidebar />, "/admin");
  await admin.findByRole("link", { name: "Go to your settings" });
  expect(linkNames(admin).slice(0, 2)).toEqual([
    "Back to app",
    "Go to your settings",
  ]);
});
