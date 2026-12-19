import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  AppsNavigation,
  AppsToolbar,
} from "@/components/connections/apps-toolbar";
import { settleReactWork } from "./settle-react-work";

/*
 * Add custom MCP sits on the Apps pages' tab row, at its end, beside Your apps and Browse apps: the
 * way to an app neither page lists. Where the pages have no tabs to draw, the search row keeps it, so
 * somebody who may add one always has it.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function renderAt(ui: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <>{ui}</> }),
    history: createMemoryHistory({ initialEntries: ["/connections"] }),
  });
  return render(<RouterProvider router={router} />);
}

test("on the tab row, after the tabs, for somebody who may add one", async () => {
  const view = renderAt(<AppsNavigation mayAdd provider={null} />);
  const nav = await view.findByRole("navigation", { name: "App pages" });
  const add = within(nav).getByRole("button", { name: "Add custom MCP" });
  expect(add.getAttribute("href")).toBe("/connections/new");
  const browse = within(nav).getByRole("tab", { name: "Browse apps" });
  expect(
    browse.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("not on the tab row for somebody who may not", async () => {
  const view = renderAt(<AppsNavigation provider={null} />);
  const nav = await view.findByRole("navigation", { name: "App pages" });
  expect(
    within(nav).queryByRole("button", { name: "Add custom MCP" }),
  ).toBeNull();
});

test("the search row keeps it only when asked to, as a page with no tabs asks", async () => {
  const withIt = renderAt(<AppsToolbar mayAdd onSearch={() => {}} search="" />);
  expect(
    (
      await withIt.findByRole("button", { name: "Add custom MCP" })
    ).getAttribute("href"),
  ).toBe("/connections/new");
  cleanup();
  const without = renderAt(
    <AppsToolbar mayAdd={false} onSearch={() => {}} search="" />,
  );
  await without.findByRole("searchbox", { name: "Search apps" });
  expect(without.queryByRole("button", { name: "Add custom MCP" })).toBeNull();
});
