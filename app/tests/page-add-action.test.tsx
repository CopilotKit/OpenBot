import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  linkOptions,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { AddAppButton } from "@/components/connections/add-app-button";
import { PageShell } from "@/components/layout/page-shell";
import { RememberFact } from "@/components/memory/memories";
import { NewRoutineButton } from "@/components/routines/new-routine-button";
import { settleReactWork } from "./settle-react-work";

/**
 * ONE FILLED ADD BUTTON ON A LIST PAGE. Each list page's main add action sits in `PageShell`'s
 * `action`, at the top right of the header, drawn as the Button's default (filled) variant at size
 * `sm` with a plus. Before this, Bots, Skills, Memory, Vault and the rest each drew it their own way:
 * ghost, outline, large, or down in a section. Apps names it for what most people do (Add app) and
 * keeps the custom MCP server in its menu.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BROWSE = linkOptions({ to: "/connections/browse/composio" });
const CUSTOM = linkOptions({ to: "/connections/new" });

/** Draws `node` inside a router and a query client, as a page has them. */
function draw(node: ReactNode) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => node }),
  });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The Button's default variant: the primary fill. */
const filled = (element: HTMLElement) =>
  element.className.split(" ").includes("bg-primary");
/** The Button's `sm` size. */
const small = (element: HTMLElement) =>
  element.className.split(" ").includes("h-7");

describe("Add app", () => {
  test("with a directory and a custom server, opens a menu of both", async () => {
    const view = draw(<AddAppButton browse={BROWSE} customServer={CUSTOM} />);
    const button = await view.findByRole("button", { name: "Add app" });
    expect(filled(button)).toBe(true);
    expect(small(button)).toBe(true);

    await userEvent.setup({ document }).click(button);
    expect(
      (await view.findByRole("menuitem", { name: "Browse apps" })).getAttribute(
        "href",
      ),
    ).toBe("/connections/browse/composio");
    expect(
      view
        .getByRole("menuitem", { name: "Add custom MCP" })
        .getAttribute("href"),
    ).toBe("/connections/new");
  });

  test("with only a custom server, its menu still names Add custom MCP", async () => {
    const view = draw(<AddAppButton customServer={CUSTOM} />);
    await userEvent
      .setup({ document })
      .click(await view.findByRole("button", { name: "Add app" }));
    expect(
      await view.findByRole("menuitem", { name: "Add custom MCP" }),
    ).toBeTruthy();
    expect(view.queryByRole("menuitem", { name: "Browse apps" })).toBeNull();
  });

  test("with only a directory, is the link to it", async () => {
    const view = draw(<AddAppButton browse={BROWSE} />);
    const link = await view.findByRole("button", { name: "Add app" });
    expect(link.getAttribute("href")).toBe("/connections/browse/composio");
    expect(filled(link)).toBe(true);
  });

  test("with neither, draws nothing", async () => {
    const view = draw(
      <PageShell action={<AddAppButton />} title="Apps">
        <p>Apps</p>
      </PageShell>,
    );
    await view.findByRole("heading", { name: "Apps" });
    expect(view.queryByRole("button", { name: "Add app" })).toBeNull();
  });
});

describe("the shared add buttons are filled by default", () => {
  test("New routine, on a page's title row", async () => {
    const view = draw(<NewRoutineButton />);
    const button = await view.findByRole("button", { name: "New routine" });
    expect(filled(button)).toBe(true);
    expect(small(button)).toBe(true);
  });

  test("New routine stays outlined where it stands alone in an empty state", async () => {
    const view = draw(<NewRoutineButton variant="outline" />);
    const button = await view.findByRole("button", { name: "New routine" });
    expect(filled(button)).toBe(false);
  });

  test("Add fact, Memory's one add action", async () => {
    const view = draw(<RememberFact />);
    const button = await view.findByRole("button", { name: "Add fact" });
    expect(filled(button)).toBe(true);
    expect(small(button)).toBe(true);
  });

  test("Add fact in a skin's own section keeps the skin's ghost look", async () => {
    const view = draw(<RememberFact variant="ghost" />);
    const button = await view.findByRole("button", { name: "Add fact" });
    expect(filled(button)).toBe(false);
  });
});
