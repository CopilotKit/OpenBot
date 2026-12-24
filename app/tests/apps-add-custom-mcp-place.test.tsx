import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import {
  AddCustomMcpItem,
  PluginsPage,
} from "@/components/plugins/plugins-page";
import { settleReactWork } from "./settle-react-work";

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

test("the shared toolbar places Add after the Plugins tabs", async () => {
  const view = renderAt(
    <PluginsPage
      active="apps"
      add={<AddCustomMcpItem />}
      onSearch={() => {}}
      search=""
    >
      <p>Apps</p>
    </PluginsPage>,
  );
  const nav = await view.findByRole("navigation", { name: "Plugins" });
  const add = view.getByRole("button", { name: "Add connector" });
  expect(
    nav.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await userEvent.setup({ document }).click(add);
  expect(
    view
      .getByRole("menuitem", { name: "Add custom MCP connector" })
      .getAttribute("href"),
  ).toBe("/connections/new");
});

test("search stays available to somebody who may not add apps", async () => {
  const view = renderAt(
    <PluginsPage active="apps" onSearch={() => {}} search="">
      <p>Apps</p>
    </PluginsPage>,
  );
  await view.findByRole("searchbox", { name: "Search connectors" });
  expect(view.queryByRole("button", { name: "Add connector" })).toBeNull();
});
