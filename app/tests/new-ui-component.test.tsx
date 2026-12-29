import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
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
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  adminSections,
  withBotAdministration,
  withSupportAccess,
} from "@/components/admin/admin-sections";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { Route as ComponentsRoute } from "@/routes/_authed/admin/components/index";
import { Route as NewComponentRoute } from "@/routes/_authed/admin/components/new";
import { Route as PlaygroundRoute } from "@/routes/_authed/admin/playground";
import { COMPONENTS_PATH, componentsResponse } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Where a UI component is written. It was a menu entry of its own, Playground, beside UI components
 * under Connectors. Now UI components is the one entry, under Organization, and its add button opens
 * New UI component, which keeps UI components selected and has a way back to it. The old address
 * still leads there. The same page edits a saved component, and its title says which it is doing.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1/" }));
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;

beforeEach(() => {
  queryClient.clear();
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "u_admin",
    email: "admin@example.test",
    role: "admin",
    onboarding: null,
  } as never);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    partialComponentDraftChanges: true,
  } as never);
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), "http://127.0.0.1");
      return pathname === COMPONENTS_PATH
        ? componentsResponse([
            {
              name: "custom_weather",
              title: "Weather",
              kind: "playground",
              published: false,
              draftDescription: "Shows the weather.",
              draftSource: {
                html: "<p>Sunny</p>",
                css: "",
                jsFunctions: "",
                argumentSchema: { type: "object" },
                sampleArguments: {},
              },
            },
          ])
        : Response.json({ detail: "Not here." }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  queryClient.clear();
});

/** Admin's sidebar beside its pages, at `address`. */
async function open(address: string) {
  const root = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AdminSidebar />
        <main>
          <Outlet />
        </main>
      </SidebarProvider>
    ),
  });
  const at = (path: string, options: object) =>
    createRoute({
      getParentRoute: () => root,
      path,
      ...options,
    } as never) as never;
  const router = createRouter({
    routeTree: root.addChildren([
      at("/admin/components", { component: ComponentsRoute.options.component }),
      at("/admin/components/new", {
        component: NewComponentRoute.options.component,
      }),
      at("/admin/components/$name", { component: () => <h1>A component</h1> }),
      at("/admin/playground", {
        beforeLoad: PlaygroundRoute.options.beforeLoad,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [address] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const main = within(await view.findByRole("main"));
  return { main, router, user: userEvent.setup({ document }), view };
}

/** The pages Admin's menu shows as selected (the strip beside it marks the whole Admin area). */
const selected = () =>
  [
    ...document.querySelectorAll(
      '[data-sidebar="menu-button"][aria-current="page"]',
    ),
  ]
    .map((link) => link.getAttribute("href"))
    .filter((href) => href !== "/admin");

test("the add button on UI components opens a new one from the keyboard, with UI components still selected and a way back", async () => {
  const { main, router, user } = await open("/admin/components");
  const add = await main.findByRole("button", { name: "New UI component" });
  add.focus();
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/admin/components/new"),
  );
  expect(
    await main.findByRole("heading", { level: 1, name: "New UI component" }),
  ).toBeTruthy();
  expect(selected()).toEqual(["/admin/components"]);

  await user.click(main.getByRole("button", { name: "UI components" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/admin/components"),
  );
});

test("the page says it is editing once a saved component is open", async () => {
  const { main, user } = await open("/admin/components/new");
  await user.click(await main.findByRole("button", { name: "Open" }));
  expect(
    await main.findByRole("heading", { level: 1, name: "Edit UI component" }),
  ).toBeTruthy();
});

test("the old address opens the new page and keeps what it carried", async () => {
  const { main, router } = await open("/admin/playground?from=chat&n=2#html");
  expect(
    await main.findByRole("heading", { level: 1, name: "New UI component" }),
  ).toBeTruthy();
  expect(router.state.location.href).toBe(
    "/admin/components/new?from=chat&n=2#html",
  );
});

describe("Admin's menu", () => {
  const flags = [false, true];
  const organizations = flags.flatMap((hosted) =>
    flags.flatMap((learning) =>
      flags.map((botAdmin) => ({ hosted, learning, botAdmin })),
    ),
  );
  test.each(organizations)(
    "has UI components under Organization, once, and no empty group: %o",
    ({ hosted, learning, botAdmin }) => {
      const sections = withBotAdministration(
        withSupportAccess(
          adminSections(false, hosted, false, learning, true),
          botAdmin,
        ),
        botAdmin,
      );
      expect(sections.filter((section) => !section.items.length)).toEqual([]);
      const holding = (path: string) =>
        sections
          .filter((section) =>
            section.items.some((item) => item.linkOptions.to === path),
          )
          .map((section) => section.title);
      expect(holding("/admin/components")).toEqual(["Organization"]);
      expect(holding("/admin/plugins")).toEqual(["Connectors"]);
      expect(holding("/admin/components/new")).toEqual([]);
      expect(holding("/admin/playground")).toEqual([]);
    },
  );
});
