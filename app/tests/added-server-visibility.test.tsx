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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { AddServerPage } from "@/components/connections/add-server-page";
import { PluginPage } from "@/components/manage/plugin-page";
import type { UpdateAppRequest } from "@/lib/api/generated/model";
import { addedServerControls } from "@/lib/apps/added-server";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { organizationKeys } from "@/lib/organizations/queries";
import { Route as ConnectionRoute } from "@/routes/_authed/_app/connections.$key";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
  deploymentResponse,
} from "./admin-settings-api";
import {
  APPS_PATH,
  answerAppsApi,
  appBody,
  type TodayServer,
  updateAppBody,
} from "./apps-api";
import { answerBotsPage } from "./bots-list-server";
import { connectionPage, connectionsCall } from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/**
 * WHO A SERVER ADDED BY ITS ADDRESS IS FOR, AND DELETE, as David decided on 2026-12-09.
 *
 * An owner on OpenBot Cloud turned a server's "On for everyone" switch off to keep it to himself,
 * and it was deleted for everyone, twice. Now Add custom MCP asks who it's for (Just me by default,
 * and only an admin is offered everyone), the server's page says who it's for and lets the right
 * people change it, which never deletes it, and Delete is a button that asks first and says who
 * loses it. The pages are the real ones; the server is faked at the fetch boundary in the API's own
 * shapes, and what each press sent is read off the requests.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const ME = "sam@northwind.test";

function byAddress(more: Partial<TodayServer> = {}): TodayServer {
  return {
    id: "revops",
    title: "RevOps data",
    url: "https://bi.northwind.test/mcp",
    vendor: "bi.northwind.test",
    provenance: "custom",
    signIn: false,
    addedBy: ME,
    visibility: "public",
    tools: [{ name: "query", description: "Query the data." }],
    ...more,
  };
}

let servers: TodayServer[] = [];
let appsOpen = true;
/** Who is asking, in which edition: what the faked server decides an omitted visibility by. */
let edition: "team" | "personal" = "team";
let role: "owner" | "admin" | "member" = "member";
/**
 * Where a test holds back what OpenBot says it can do (the deployment's capabilities), the answer
 * that goes once it lets go.
 */
let capabilitiesHeld: Promise<void> | null = null;
/** Every write the pages sent, in order: what createApp, updateApp and deleteApp were asked. */
const creates: Record<string, unknown>[] = [];
const patches: { id: string; body: UpdateAppRequest }[] = [];
const deletes: string[] = [];
/** Whether OpenBot says `appsNarrowingPreviewAllChanges`, and what previewAppsNarrowing answers. */
let allChanges = false;
let preview: {
  bots: number;
  apps: { id: string; name: string; bots: number }[];
} = { bots: 0, apps: [] };
/** Each previewAppsNarrowing body asked. */
const previews: unknown[] = [];
const NARROWING_PREVIEW_PATH =
  "/api/v2/organizations/default/settings/apps/narrowing-preview";

const originalFetch = global.fetch;
beforeEach(() => {
  servers = [byAddress()];
  appsOpen = true;
  capabilitiesHeld = null;
  creates.length = 0;
  patches.length = 0;
  deletes.length = 0;
  allChanges = false;
  preview = { bots: 0, apps: [] };
  previews.length = 0;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid");
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.pathname === NARROWING_PREVIEW_PATH) {
        previews.push(JSON.parse(String(init?.body)));
        return Response.json(preview);
      }
      if (url.pathname === APPS_SETTING_PATH)
        return appsSettingResponse(!appsOpen);
      if (method === "GET" && url.pathname === DEPLOYMENT_PATH) {
        if (capabilitiesHeld) await capabilitiesHeld;
        return deploymentResponse({ edition });
      }
      const listed = answerBotsPage(input, init, []);
      if (listed) return listed;
      if (method === "POST" && url.pathname === APPS_PATH) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        creates.push(body);
        /*
         * Who it is for, as the server decides it (createApp): the personal edition's one person is
         * everyone; left out, everyone for an admin and just them for anybody else.
         */
        const added = byAddress({
          id: "figma",
          title: String(body.title),
          url: String(body.url),
          visibility:
            edition === "personal"
              ? "public"
              : body.visibility === "public" || body.visibility === "private"
                ? body.visibility
                : role === "member"
                  ? "private"
                  : "public",
        });
        servers = [...servers, added];
        return Response.json(appBody(added), { status: 201 });
      }
      const one = url.pathname.startsWith(`${APPS_PATH}/`)
        ? decodeURIComponent(url.pathname.slice(APPS_PATH.length + 1))
        : null;
      if (method === "PATCH" && one) {
        const body = JSON.parse(String(init?.body)) as UpdateAppRequest;
        patches.push({ id: one, body });
        const standing = servers.find((server) => server.id === one);
        if (standing) return Response.json(updateAppBody(standing, body));
      }
      if (method === "DELETE" && one) {
        deletes.push(one);
        servers = servers.filter((server) => server.id !== one);
        return new Response(null, { status: 204 });
      }
      const call = connectionsCall(url.pathname, init);
      if (call?.operation === "list") return connectionPage([]);
      const answered = answerAppsApi(input, init, { servers });
      if (answered) return answered;
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

/** A query client for `role` in `edition`, in the organization Northwind. */
function client(
  asEdition: "team" | "personal",
  asRole: "owner" | "admin" | "member",
  { capabilitiesKnown = true }: { capabilitiesKnown?: boolean } = {},
) {
  edition = asEdition;
  role = asRole;
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // Left unknown, the page asks the server, which a test may hold back.
  if (capabilitiesKnown)
    queries.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: edition === "personal",
      edition,
      appsNarrowingPreviewAllChanges: allChanges,
    });
  queries.setQueryData(authKeys.currentUser(), {
    id: "usr_sam",
    email: ME,
    name: "Sam",
    role,
  } as never);
  queries.setQueryDefaults(organizationKeys.mine(), { staleTime: Infinity });
  queries.setQueryData(organizationKeys.mine(), {
    organizations: [{ id: "default", name: "Northwind", role }],
    canCreate: false,
    currentId: "default",
  } as never);
  return queries;
}

/** Add custom MCP under Apps, with the server's page and the list behind it. */
function drawAdd(
  asEdition: "team" | "personal",
  asRole: "owner" | "admin" | "member",
  options: { capabilitiesKnown?: boolean } = {},
) {
  const root = createRootRoute({ component: Outlet });
  const form = createRoute({
    getParentRoute: () => root,
    path: "/connections/new",
    component: () => <AddServerPage />,
  });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/connections/$key",
    component: () => <p data-testid="app-page">the server's page</p>,
  });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/connections",
    component: () => null,
  });
  const history = createMemoryHistory({ initialEntries: ["/connections/new"] });
  const router = createRouter({
    routeTree: root.addChildren([form, page, list]),
    history,
  });
  const view = render(
    <QueryClientProvider client={client(asEdition, asRole, options)}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, history, user: userEvent.setup({ document }) };
}

async function fillAndAdd(
  view: ReturnType<typeof drawAdd>["view"],
  user: ReturnType<typeof drawAdd>["user"],
  choose?: () => Promise<void>,
) {
  const name = await view.findByLabelText("Name");
  await settleReactWork();
  await user.type(name, "Figma");
  await user.type(
    view.getByLabelText("Server address"),
    "https://mcp.figma.com/mcp",
  );
  await choose?.();
  await user.click(
    view.getByRole("button", { name: "Add custom MCP connector" }),
  );
  await waitFor(() => expect(creates).toHaveLength(1));
}

describe("Add custom MCP asks who the server is for", () => {
  test("an admin is offered Just me and everyone in the organization, with Just me chosen, and Just me is sent", async () => {
    const { view, user } = drawAdd("team", "admin");
    await fillAndAdd(view, user, async () => {
      const justMe = view.getByRole("radio", { name: /^Just me/ });
      const everyone = view.getByRole("radio", {
        name: /^Everyone in Northwind/,
      });
      expect(justMe.getAttribute("aria-checked")).toBe("true");
      expect(everyone.getAttribute("aria-checked")).toBe("false");
    });
    expect(creates[0]?.visibility).toBe("private");
  });

  test("an admin who chooses everyone sends public", async () => {
    const { view, user } = drawAdd("team", "owner");
    await fillAndAdd(view, user, () =>
      user.click(view.getByRole("radio", { name: /^Everyone in Northwind/ })),
    );
    expect(creates[0]?.visibility).toBe("public");
  });

  test("a member is offered no choice, is told it's just for them, and sends private", async () => {
    const { view, user } = drawAdd("team", "member");
    await fillAndAdd(view, user, async () => {
      expect(view.queryByRole("radio")).toBeNull();
      expect(view.queryByRole("radiogroup")).toBeNull();
      expect(view.getByTestId("add-server-just-you")).toBeTruthy();
    });
    expect(creates[0]?.visibility).toBe("private");
  });

  test("the personal edition asks nothing and sends no visibility", async () => {
    const { view, user } = drawAdd("personal", "owner");
    await fillAndAdd(view, user, async () => {
      expect(view.queryByRole("radio")).toBeNull();
      expect(view.queryByTestId("add-server-just-you")).toBeNull();
    });
    expect("visibility" in (creates[0] ?? {})).toBe(false);
  });
});

/**
 * NEVER FOR MORE PEOPLE THAN CHOSEN BECAUSE THE PAGE WAS STILL LOADING (S0, 2026-12-31).
 *
 * The form used to send no visibility while OpenBot hadn't yet said what it can do, and its button
 * didn't wait: the server reads a visibility left out as everyone for an admin (createApp keeps that
 * for apps released before servers could be private), so an admin who pressed Add that early added
 * the server for the whole organization. Now the press waits, said on the button, and the form
 * always sends who it is for.
 */
describe("Add custom MCP waits for what decides who it's for", () => {
  /** Fills the form in while what OpenBot can do is still held back, and presses Add. */
  async function pressEarly() {
    let release = () => {};
    capabilitiesHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { view, user } = drawAdd("team", "admin", {
      capabilitiesKnown: false,
    });
    await user.type(await view.findByLabelText("Name"), "Figma");
    await user.type(
      view.getByLabelText("Server address"),
      "https://mcp.figma.com/mcp",
    );
    const add = view.getByRole("button", { name: "Add custom MCP connector" });
    await user.click(add);
    await settleReactWork();
    expect(creates).toEqual([]);
    // Enter in a field submits the form without the button.
    await user.type(view.getByLabelText("Server address"), "{Enter}");
    await settleReactWork();
    expect(creates).toEqual([]);
    return { view, user, add, release };
  }

  test("an admin who presses Add before it has loaded adds nothing yet, and then adds it just for them", async () => {
    const { view, user, add, release } = await pressEarly();
    expect(add.hasAttribute("disabled")).toBe(true);
    expect(add.getAttribute("aria-busy")).toBe("true");
    release();
    const justMe = await view.findByRole("radio", { name: /^Just me/ });
    expect(justMe.getAttribute("aria-checked")).toBe("true");
    await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
    expect(add.hasAttribute("aria-busy")).toBe(false);
    await user.click(add);
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]?.visibility).toBe("private");
    expect(servers.find((server) => server.id === "figma")?.visibility).toBe(
      "private",
    );
  });

  test("an admin who chooses everyone once it has loaded adds it for everyone", async () => {
    const { view, user, add, release } = await pressEarly();
    release();
    await user.click(
      await view.findByRole("radio", { name: /^Everyone in Northwind/ }),
    );
    await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
    await user.click(add);
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]?.visibility).toBe("public");
    expect(servers.find((server) => server.id === "figma")?.visibility).toBe(
      "public",
    );
  });
});

/** Whether a button can't be pressed, as assistive technology reads it. */
function blocked(button: HTMLElement): boolean {
  return (
    button.hasAttribute("disabled") ||
    button.getAttribute("aria-disabled") === "true"
  );
}

/** A server's page under Apps, in the team edition, with the Apps list behind it. */
function drawPage(
  role: "owner" | "admin" | "member",
  appId = "revops",
  options: { capabilitiesKnown?: boolean } = {},
) {
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const shell = createRoute({
    id: "/_app",
    getParentRoute: () => authed,
    component: Outlet,
  });
  const list = createRoute({
    path: "/connections",
    getParentRoute: () => shell,
    component: () => <p data-testid="connections">Apps</p>,
  });
  const page = (
    ConnectionRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/connections/$key",
    path: "/connections/$key",
    getParentRoute: () => shell,
  });
  const history = createMemoryHistory({
    initialEntries: [`/connections/${appId}`],
  });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([shell.addChildren([list, page as never])]),
    ]),
    history,
  });
  const view = render(
    <QueryClientProvider client={client("team", role, options)}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, history, user: userEvent.setup({ document }) };
}

describe("a server's page says who it's for, and Delete asks first", () => {
  /*
   * David's lost server: keeping it to himself only changes who it's for. Nothing on the page is a
   * switch whose off deletes it, and no deleteApp is sent.
   */
  test("the member who added it makes it just theirs: asked first, then updateApp alone", async () => {
    const { view, user, history } = drawPage("member");
    const row = await view.findByTestId("added-server-audience");
    expect(view.queryByRole("switch")).toBeNull();
    const choice = within(row).getByRole("combobox", {
      name: "Who RevOps data is for",
    });
    expect(choice.textContent).toContain("Everyone in Northwind");
    await user.click(choice);
    await user.click(await view.findByRole("option", { name: "Just me" }));
    const asked = await view.findByRole("dialog");
    // What it takes from everybody else is the point of asking.
    expect(asked.textContent).toContain("Everyone else in Northwind loses it.");
    // A member can't make it everyone's again, so the question says so.
    expect(asked.textContent).toContain(
      "Only an admin can make it available to everyone again.",
    );
    expect(patches).toEqual([]);
    await user.click(
      within(asked).getByRole("button", { name: "Make it just mine" }),
    );
    await waitFor(() =>
      expect(patches).toEqual([
        { id: "revops", body: { visibility: "private" } },
      ]),
    );
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(deletes).toEqual([]);
    expect(history.location.pathname).toBe("/connections/revops");
    // Now just theirs, which a member can't undo: said, and nothing to change.
    await waitFor(() => expect(within(row).queryByRole("combobox")).toBeNull());
    expect(row.textContent).toContain("Just me");
  });

  /*
   * JUST ME SAYS FIRST HOW MANY BOTS LOSE IT (1 Jan 2027). It takes the server from every Bot the
   * person doesn't own, an admin's included, and making it everyone's again gives none back. Where
   * OpenBot says `appsNarrowingPreviewAllChanges`, the question asks previewAppsNarrowing first and
   * its confirm waits for the count.
   */
  test("Just me says first how many Bots lose it, and a server that doesn't say so is never asked", async () => {
    allChanges = true;
    preview = {
      bots: 3,
      apps: [{ id: "revops", name: "RevOps data", bots: 3 }],
    };
    const { view, user } = drawPage("member");
    const row = await view.findByTestId("added-server-audience");
    await user.click(within(row).getByRole("combobox"));
    await user.click(await view.findByRole("option", { name: "Just me" }));
    const asked = await view.findByRole("dialog");
    await waitFor(() =>
      expect(asked.textContent?.replaceAll(" ", " ")).toContain(
        "3 Bots lose access to connectors made just yours: RevOps data (3).",
      ),
    );
    expect(previews).toEqual([{ app: "revops", visibility: "private" }]);
    const confirm = within(asked).getByRole("button", {
      name: "Make it just mine",
    }) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    expect(patches).toEqual([]);
    await user.click(confirm);
    await waitFor(() =>
      expect(patches).toEqual([
        { id: "revops", body: { visibility: "private" } },
      ]),
    );
  });

  test("where OpenBot doesn't say appsNarrowingPreviewAllChanges, Just me asks as before and never asks for a count", async () => {
    const { view, user } = drawPage("member");
    const row = await view.findByTestId("added-server-audience");
    await user.click(within(row).getByRole("combobox"));
    await user.click(await view.findByRole("option", { name: "Just me" }));
    const asked = await view.findByRole("dialog");
    await user.click(
      within(asked).getByRole("button", { name: "Make it just mine" }),
    );
    await waitFor(() =>
      expect(patches).toEqual([
        { id: "revops", body: { visibility: "private" } },
      ]),
    );
    expect(previews).toEqual([]);
    expect(asked.textContent).not.toContain("Bots lose");
  });

  /*
   * LOADING ISN'T "NOT OFFERED" (1 Jan 2027). While OpenBot hasn't yet said whether it gives the
   * count, Just me's confirm waits, so it never goes through before the page knows whether a count is
   * owed. Once OpenBot answers, it can be pressed.
   */
  test("while OpenBot hasn't said whether it gives the count, Make it just mine waits, then can be pressed", async () => {
    let release = () => {};
    capabilitiesHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { view, user } = drawPage("admin", "revops", {
      capabilitiesKnown: false,
    });
    const row = await view.findByTestId("added-server-audience");
    await user.click(within(row).getByRole("combobox"));
    await user.click(await view.findByRole("option", { name: "Just me" }));
    const asked = await view.findByRole("dialog");
    const confirm = within(asked).getByRole("button", {
      name: "Make it just mine",
    });
    expect(blocked(confirm)).toBe(true);
    await user.click(confirm);
    await settleReactWork();
    expect(patches).toEqual([]);
    release();
    await waitFor(() => expect(blocked(confirm)).toBe(false));
    await user.click(confirm);
    await waitFor(() =>
      expect(patches).toEqual([
        { id: "revops", body: { visibility: "private" } },
      ]),
    );
  });

  test("Cancel changes nothing", async () => {
    const { view, user } = drawPage("admin");
    const row = await view.findByTestId("added-server-audience");
    await user.click(within(row).getByRole("combobox"));
    await user.click(await view.findByRole("option", { name: "Just me" }));
    const asked = await view.findByRole("dialog");
    await user.click(within(asked).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(patches).toEqual([]);
    expect(deletes).toEqual([]);
  });

  test("an admin makes their own server everyone's at once, and nothing is deleted", async () => {
    servers = [byAddress({ visibility: "private" })];
    const { view, user } = drawPage("admin");
    const row = await view.findByTestId("added-server-audience");
    await user.click(within(row).getByRole("combobox"));
    await user.click(
      await view.findByRole("option", { name: "Everyone in Northwind" }),
    );
    await waitFor(() =>
      expect(patches).toEqual([
        { id: "revops", body: { visibility: "public" } },
      ]),
    );
    expect(view.queryByRole("dialog")).toBeNull();
    expect(deletes).toEqual([]);
  });

  test("a member's own server, just theirs, can't be made everyone's, and Delete says only they lose it", async () => {
    servers = [byAddress({ visibility: "private" })];
    // Locked down: a server that is just yours is still yours to delete.
    appsOpen = false;
    const { view, user, history } = drawPage("member");
    const row = await view.findByTestId("added-server-audience");
    await settleReactWork();
    expect(within(row).queryByRole("combobox")).toBeNull();
    expect(row.textContent).toContain("Just me");
    const remove = await view.findByTestId("added-server-delete");
    await user.click(within(remove).getByRole("button", { name: "Delete" }));
    const asked = await view.findByRole("dialog");
    expect(
      within(asked).getByRole("heading", { name: "Delete RevOps data?" }),
    ).toBeTruthy();
    expect(
      within(asked).getByTestId("added-server-delete-who").textContent,
    ).toContain("only you and your Bots lose it");
    expect(deletes).toEqual([]);
    await user.click(within(asked).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deletes).toEqual(["revops"]));
    await waitFor(() => expect(history.location.pathname).toBe("/connections"));
    expect(patches).toEqual([]);
  });

  test("another member's server for everyone says so, and offers them nothing to change or delete", async () => {
    servers = [byAddress({ addedBy: "priya@northwind.test" })];
    const { view } = drawPage("member");
    const row = await view.findByTestId("added-server-audience");
    await settleReactWork();
    expect(row.textContent).toContain("Everyone in Northwind");
    expect(within(row).queryByRole("combobox")).toBeNull();
    expect(view.queryByTestId("added-server-delete")).toBeNull();
    expect(view.queryByRole("switch")).toBeNull();
  });
});

describe("Admin's page and the personal edition's", () => {
  /** PluginPage at `/admin/plugins/revops` or `/connections/revops`, with its list behind it. */
  function drawPluginPage(edition: "team" | "personal") {
    const base = edition === "team" ? "/admin/plugins" : "/connections";
    const root = createRootRoute({ component: Outlet });
    const list = createRoute({
      getParentRoute: () => root,
      path: base,
      component: () => <p data-testid="apps-list">Apps</p>,
    });
    const page = createRoute({
      getParentRoute: () => root,
      path: `${base}/$key`,
      component: () => <PluginPage pluginKey="revops" />,
    });
    const history = createMemoryHistory({
      initialEntries: [`${base}/revops`],
    });
    const router = createRouter({
      routeTree: root.addChildren([list, page]),
      history,
    });
    const view = render(
      <QueryClientProvider client={client(edition, "owner")}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    return { view, history, user: userEvent.setup({ document }) };
  }

  test("Admin's page has who it's for and Delete, and no switch that removes it", async () => {
    const { view, user, history } = drawPluginPage("team");
    await view.findByTestId("added-server-audience");
    expect(
      view.queryByRole("switch", {
        name: "RevOps data on for everyone in the organization",
      }),
    ).toBeNull();
    const remove = view.getByTestId("added-server-delete");
    await user.click(within(remove).getByRole("button", { name: "Delete" }));
    const asked = await view.findByRole("dialog");
    expect(
      within(asked).getByRole("heading", {
        name: "Delete RevOps data for everyone?",
      }),
    ).toBeTruthy();
    expect(
      within(asked).getByTestId("added-server-delete-who").textContent,
    ).toContain("everyone in Northwind");
    await user.click(within(asked).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deletes).toEqual(["revops"]));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/admin/plugins"),
    );
  });

  test("the personal edition has Delete in place of its switch, and asks nothing about who it's for", async () => {
    const { view, user, history } = drawPluginPage("personal");
    const remove = await view.findByTestId("added-server-delete");
    expect(view.queryByRole("switch")).toBeNull();
    expect(view.queryByTestId("added-server-audience")).toBeNull();
    await user.click(within(remove).getByRole("button", { name: "Delete" }));
    const asked = await view.findByRole("dialog");
    expect(
      within(asked).getByRole("heading", { name: "Delete RevOps data?" }),
    ).toBeTruthy();
    expect(deletes).toEqual([]);
    await user.click(within(asked).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deletes).toEqual(["revops"]));
    await waitFor(() => expect(history.location.pathname).toBe("/connections"));
  });
});

describe("who may do what, by the server's rule", () => {
  const rule = addedServerControls;
  test("a server just for one person is theirs to delete, and only an admin makes it everyone's", () => {
    for (const appsOpen of [true, false, undefined])
      expect(
        rule({ audience: "private", admin: false, addedByMe: true, appsOpen }),
      ).toEqual({
        mayMakePrivate: false,
        mayMakePublic: false,
        mayDelete: true,
      });
    expect(
      rule({
        audience: "private",
        admin: true,
        addedByMe: true,
        appsOpen: false,
      }),
    ).toEqual({ mayMakePrivate: false, mayMakePublic: true, mayDelete: true });
  });

  test("a server for everyone is an admin's, and while apps are open its member's, never another member's", () => {
    const yes = { mayMakePrivate: true, mayMakePublic: false, mayDelete: true };
    const no = {
      mayMakePrivate: false,
      mayMakePublic: false,
      mayDelete: false,
    };
    expect(
      rule({
        audience: "public",
        admin: true,
        addedByMe: false,
        appsOpen: false,
      }),
    ).toEqual(yes);
    expect(
      rule({
        audience: "public",
        admin: false,
        addedByMe: true,
        appsOpen: true,
      }),
    ).toEqual(yes);
    expect(
      rule({
        audience: "public",
        admin: false,
        addedByMe: true,
        appsOpen: false,
      }),
    ).toEqual(no);
    expect(
      rule({
        audience: "public",
        admin: false,
        addedByMe: true,
        appsOpen: undefined,
      }),
    ).toEqual(no);
    expect(
      rule({
        audience: "public",
        admin: false,
        addedByMe: false,
        appsOpen: true,
      }),
    ).toEqual(no);
  });
});
