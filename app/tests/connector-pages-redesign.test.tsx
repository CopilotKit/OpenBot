import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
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
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { BotPluginsSections } from "@/components/bot-settings/bot-plugins";
import { AddServerPage } from "@/components/connections/add-server-page";
import { ConnectorBotsPage } from "@/components/connections/connector-pages";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { SidePanelProvider } from "@/components/redesign-shell/side-panel/side-panel";
import type { AgentProfile } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { Route as ConnectorRoute } from "@/routes/_authed/_app/connections.$key";
import { APPS_PATH } from "./apps-api";
import { botAppPath } from "./bot-grants-api";
import {
  answerConnectorPages,
  CONNECTOR_BOTS as BOTS,
} from "./connector-pages-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A connector's pages in the new design, through the real components and the API's own shapes at the
 * fetch boundary: the connector's page once connected (the account, Bot access with its count, Tools,
 * and Disconnect account asked first), Bot access (one switch for each of your Bots, giving or taking
 * back), the custom connector form's Review step (nothing sent before Add), and a Bot's Plugins page
 * in the side panel (the Bot's connectors under its name, the rest with the step that gives one).
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
beforeEach(() => {
  document.documentElement.dataset.redesign = "";
  queryClient.clear();
});
afterEach(() => {
  global.fetch = originalFetch;
  delete document.documentElement.dataset.redesign;
});

/** Every write the pages sent, as `METHOD path`. */
function serving(): string[] {
  // These team connector pages depend on the deployment edition, including the Bot’s own switches.
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  const writes: string[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://openbot.invalid").pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET" && !path.endsWith("/bots/read"))
      writes.push(`${method} ${path}`);
    return (
      answerConnectorPages(input, init) ??
      Response.json({ detail: "Not found." }, { status: 404 })
    );
  }) as typeof fetch;
  return writes;
}

/*
 * The connector's page at its real id under decoy parents, as connection-page-arrival.test.tsx draws
 * it; `.update()` merges into the shared Route, so it is put back after each test.
 */
const pristine = {
  ...ConnectorRoute,
  options: { ...(ConnectorRoute as unknown as { options: object }).options },
};
afterEach(() => {
  for (const key of Object.keys(ConnectorRoute))
    if (!(key in pristine))
      delete (ConnectorRoute as unknown as Record<string, unknown>)[key];
  Object.assign(ConnectorRoute, pristine);
});

function drawConnector(at: string) {
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const app = createRoute({
    id: "/_app",
    getParentRoute: () => authed,
    component: Outlet,
  });
  const connections = createRoute({
    path: "/connections",
    getParentRoute: () => app,
    component: Outlet,
  });
  const index = createRoute({
    path: "/",
    getParentRoute: () => connections,
    component: () => null,
  });
  const wired = (
    ConnectorRoute as unknown as {
      update: (options: unknown) => typeof ConnectorRoute;
    }
  ).update({ id: "/$key", path: "/$key", getParentRoute: () => connections });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([
        app.addChildren([connections.addChildren([index, wired])]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** A component on its own page, with the connector's page and Bot access beside it to link to. */
function drawAt(at: string, view: () => ReactNode) {
  // The frame's shell and side panel, inside the router as _app.tsx mounts them.
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <Outlet />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const page = (path: string, component: () => ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    routeTree: root.addChildren([
      page("/here", view),
      page("/connections", () => null),
      page("/connections/$key", () => <p data-testid="app-page">page</p>),
      page("/connections/$key/bots", () => <p data-testid="bots">bots</p>),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  return {
    view: render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
    router,
  };
}

test("a connected connector's page shows the account, Bot access with its count, Tools, and Disconnect account asked first", async () => {
  const writes = serving();
  const view = drawConnector("/connections/notion");
  expect(await view.findByText("avery@northstar.example")).toBeTruthy();
  const access = view.getByRole("link", { name: /Bot access/ });
  expect(access.getAttribute("href")).toBe("/connections/notion/bots");
  expect(access.textContent).toContain("2 Bots");
  expect(view.getByRole("link", { name: /Tools/ }).getAttribute("href")).toBe(
    "/connections/notion/tools",
  );
  // The actions moved to Tools: none of them is listed on the page itself.
  expect(view.queryByText("Actions")).toBeNull();

  fireEvent.click(view.getByRole("button", { name: "Disconnect account" }));
  const dialog = await view.findByRole("dialog");
  expect(
    within(dialog).getByText("Disconnect your Notion account?"),
  ).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));
  await waitFor(() =>
    expect(writes.some((write) => write.includes("/notion"))).toBe(true),
  );
});

test("Bot access gives or takes back one of your Bots, and lists the Bots an admin gave it", async () => {
  const writes = serving();
  const { view } = drawAt("/here", () => <ConnectorBotsPage appKey="notion" />);
  const research = await view.findByRole("switch", {
    name: "Let Research use Notion",
  });
  const drafts = view.getByRole("switch", { name: "Let Drafts use Notion" });
  expect(research.getAttribute("aria-checked")).toBe("true");
  expect(drafts.getAttribute("aria-checked")).toBe("false");
  // Somebody else's Bot an admin gave it: listed, with no switch of yours.
  expect(view.getByText("Team helper")).toBeTruthy();
  expect(
    view.queryByRole("switch", { name: "Let Team helper use Notion" }),
  ).toBeNull();

  fireEvent.click(drafts);
  await waitFor(() =>
    expect(writes).toContain(`POST ${botAppPath("b2", "notion")}/give`),
  );
  fireEvent.click(research);
  await waitFor(() =>
    expect(writes).toContain(`POST ${botAppPath("b1", "notion")}/take-back`),
  );
});

test("the custom connector form reviews first, and sends nothing until Add connector", async () => {
  const writes = serving();
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "u1",
    email: "avery@northstar.example",
    name: "Avery",
    role: "member",
  } as never);
  const { view, router } = drawAt("/here", () => <AddServerPage />);
  const person = userEvent.setup({ document });
  const name = await view.findByLabelText("Name");
  await settleReactWork();
  expect(view.getByText("You choose Bot access separately.")).toBeTruthy();

  // Nothing typed: Review says what is missing and goes nowhere.
  await person.click(view.getByRole("button", { name: "Review" }));
  expect(await view.findByText("Give it a name.")).toBeTruthy();
  expect(view.queryByTestId("add-server-review")).toBeNull();

  await person.type(name, "Figma");
  await person.type(
    view.getByLabelText("Server address"),
    "https://mcp.figma.com/mcp",
  );
  await person.click(view.getByRole("button", { name: "Review" }));
  const review = await view.findByTestId("add-server-review");
  expect(review.textContent).toContain("Figma");
  expect(review.textContent).toContain("https://mcp.figma.com/mcp");
  expect(review.textContent).toContain("Just me");
  expect(writes.filter((write) => write.startsWith("POST"))).toEqual([]);

  // Back keeps what was typed.
  await person.click(view.getByRole("button", { name: "Back" }));
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe("Figma");
  await person.click(view.getByRole("button", { name: "Review" }));
  await person.click(
    await view.findByRole("button", { name: "Add connector" }),
  );
  await waitFor(() => expect(writes).toContain(`POST ${APPS_PATH}`));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/connections/figma"),
  );
});

test("a Bot's Plugins page lists its connectors under its name, and the rest with the step that gives one", async () => {
  serving();
  const { view } = drawAt("/here", () => (
    <BotPluginsSections agent={BOTS[0] as AgentProfile} />
  ));
  // Avery's own Notion: her switch, on, with its account and the way to its page beside it.
  const notion = await view.findByRole("switch", {
    name: "Let Research use Notion",
  });
  expect(notion.getAttribute("aria-checked")).toBe("true");
  const row = notion.closest("[data-app]") as HTMLElement;
  expect(row.textContent).toContain("avery@northstar.example");
  expect(
    within(row)
      .getByRole("button", { name: "Open Notion" })
      .getAttribute("href"),
  ).toBe("/connections/notion");
  expect(view.getByText("Research")).toBeTruthy();
  expect(await view.findByText("Add connector")).toBeTruthy();

  // The organization's connectors it wasn't given, each with its step and the button that takes it.
  const step = (key: string) =>
    document.querySelector(`[data-add-connector="${key}"]`) as HTMLElement;
  await waitFor(() => expect(step("composio-gmail")).toBeTruthy());
  expect(step("composio-gmail").textContent).toContain("Allow access");
  expect(
    await within(step("composio-gmail")).findByRole("button", {
      name: "Let Research use Gmail",
    }),
  ).toBeTruthy();
  expect(step("linear").textContent).toContain("Connect account");
  expect(step("salesforce").textContent).toContain("Request access");
  expect(
    within(step("salesforce")).getByRole("button", { name: /Request access/ }),
  ).toBeTruthy();
  // What the Bot already uses isn't offered again.
  expect(step("notion")).toBeNull();
});
