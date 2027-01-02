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
  createRootRouteWithContext,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { DESKTOP_DOWNLOAD_URL } from "@/components/app-sidebar/desktop-app-item";
import { TeamFeaturesDialog } from "@/components/edition/team-features-dialog";
import { CommandMenu } from "@/components/navigation/command-menu";
import { settingsSidebarItems } from "@/components/settings/settings-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  isNavigationLink,
  NAVIGATION,
  navigationFor,
  onTheStrip,
  sidebarNavigation,
} from "@/lib/navigation";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { ME_PATH, meResponse } from "./accounts-api";
import { real, routeTreeWith } from "./real-route-ids";
import { settleReactWork } from "./settle-react-work";

/*
 * OpenBot's destinations live in one list (`lib/navigation.ts`) that the sidebar and every skin draw
 * from. This holds the sidebar to that list exactly: the same entries, in the same order, at the
 * same addresses, with Admin only for admins. A destination added to the list and not drawn, or
 * drawn here and not added to the list, fails.
 */

class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const clients: QueryClient[] = [];

beforeAll(() => {
  // The business dialog's booking calendar keeps its address but never fetches it.
  GlobalRegistrator.register({
    url: "http://localhost/",
    settings: { navigation: { disableChildFrameNavigation: true } },
  });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function renderSidebar(
  role: "admin" | "user",
  edition: "team" | "personal" = "team",
  /** Serve `/api/me` with this body instead of seeding the person, so the real read runs. */
  me?: Record<string, unknown>,
  /** OpenBot Cloud: people sign in with their OpenBot by CopilotKit account (`hostedSignIn`). */
  hostedSignIn = false,
  /** Who the person is, in place of Maya Chen. */
  who?: { name: string; email: string; needsName?: boolean },
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
    hostedSignIn,
  });
  const person = {
    id: "maya",
    name: "Maya Chen",
    email: "maya@example.com",
    role,
    onboarding: null,
    ...who,
  };
  if (me) {
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) =>
        new URL(String(input), "http://localhost/").pathname === ME_PATH
          ? meResponse({ user: person, ...me })
          : Response.json({ error: "not served" }, { status: 404 }),
      { preconnect: originalFetch.preconnect },
    );
  } else {
    queryClient.setQueryData(authKeys.currentUser(), person);
  }
  queryClient.setQueryData(userPreferencesQueryOptions("maya").queryKey, {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: true,
    dismissedNotices: [],
    narration: null,
    skin: "openbot",
    proactive: "on",
  });
  queryClient.setQueryData(agentKeys.list(false), []);
  queryClient.setQueryDefaults(botLifecycleKeys.attention, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  // One question waiting, so the Bots entry carries its badge.
  queryClient.setQueryData(botLifecycleKeys.attention, {
    bots: [
      {
        agentId: "expenses",
        name: "Expenses",
        questions: 1,
        approvals: 0,
        handoffs: 0,
        unread: 0,
        paused: false,
        notify: "all",
        items: 0,
        tasks: { needsInput: 0, ready: 0, failed: 0 },
      },
    ],
    lastPingId: null,
  });
  // The same question is the one thing under the Chief of Staff's Needs you: the Tasks list's count.
  const list = tasksListQueryOptions();
  queryClient.setQueryDefaults(list.queryKey, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  queryClient.setQueryData(list.queryKey, {
    entries: [
      {
        id: "question:q1",
        kind: "question",
        sourceId: "q1",
        title: "Which quarter should the forecast cover?",
        state: "needs_you",
        speed: "now",
        rank: 1,
        detail: null,
        ask: "question",
        bots: [],
        taskId: null,
        conversationId: null,
        link: null,
        sourceApp: null,
        waitingOn: null,
        looksDone: null,
        returnedAt: null,
        raisedAt: "2026-12-09T09:00:00Z",
        updatedAt: "2026-12-09T09:00:00Z",
        doneAt: null,
      },
    ],
    counts: { needsYou: 1, beingHandled: 0, done: 0, now: 1 },
  } as never);
  queryClient.setQueryData(channelKeys.list(), {
    pages: [{ channels: [], nextCursor: null }],
    pageParams: [""],
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <SidebarProvider>
          <AppSidebar />
          {/* Mounted once by the signed-in layout; here so the entry has something to open. */}
          <TeamFeaturesDialog />
          <CommandMenu />
        </SidebarProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

/** Label and address of every link in `root`, in document order. */
function links(root: HTMLElement) {
  return [...root.querySelectorAll("a[href]")].map((link) => ({
    label: link.textContent?.trim() ?? "",
    to: link.getAttribute("href"),
  }));
}

function expected(role: "admin" | "user", section: "primary" | "utility") {
  return (
    sidebarNavigation(navigationFor(role))
      .filter(isNavigationLink)
      .filter((item) => item.section === section)
      // The Chief of Staff is listed for the command menu and the skins, but drawn as a row at the top
      // of Conversations, not as an icon on the strip (`onTheStrip`).
      .filter((item) => section !== "primary" || onTheStrip(item))
      .map((item) => ({ label: item.label, to: item.to }))
  );
}

test.each(["user", "admin"] as const)(
  "the sidebar draws exactly the shared list for a %s",
  async (role) => {
    const { view, user } = renderSidebar(role);
    const footer = await view.findByRole("navigation", { name: "Sections" });
    // Every destination in the shared list's order, after Conversations, the one button (it switches
    // its panel): each a link to its page, Bots too, which also shows its panel beside the page.
    const names = [
      ...footer.querySelectorAll<HTMLElement>("a[href], button"),
    ].map(
      (item) => item.querySelector('[data-slot="strip-label"]')?.textContent,
    );
    // The strip groups Connectors and Skills under Plugins.
    expect(names).toEqual([
      "Chats",
      ...expected(role, "primary").map((item) => item.label),
    ]);
    expect(names).toContain("Plugins");
    expect(names).not.toContain("Skills");
    expect(names).not.toContain("Connectors");
    expect(links(footer).map(({ to }) => to)).toEqual([
      "/bots",
      "/routines",
      "/memory",
      "/connections",
      "/artifacts",
    ]);
    // No count on the strip: the sidebar's one count is on Needs you, at the top of Conversations,
    // from the Tasks list's own count.
    expect(
      within(footer).queryAllByRole("img", { name: "1 thing needs you" }),
    ).toEqual([]);
    expect(
      await view.findByRole("button", { name: "Needs you: 1 thing needs you" }),
    ).toBeTruthy();

    await user.click(view.getByRole("button", { name: /Maya Chen/ }));
    const menu = await view.findByRole("menu");
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent?.trim());
    expect(items).toEqual(["Help", "Sign out"]);
    expect(links(menu)).toEqual([]);
    await user.keyboard("{Escape}");
    const gear = view.getByRole("link", { name: /^Settings$/ });
    expect(gear.getAttribute("href")).toBe("/settings");
    expect(gear.textContent).toBe("");
    const shield = view.queryByRole("link", { name: "Admin settings" });
    if (role === "admin") {
      expect(shield?.getAttribute("href")).toBe("/admin");
      expect(shield?.nextElementSibling).toBe(gear);
    } else {
      expect(shield).toBeNull();
    }
  },
);

/*
 * The Chief of Staff was four clicks deep (account menu, Settings, Notifications, its row). It is a
 * fixed row at the top of Conversations now, not an icon on the strip: from Home, one click opens it.
 */
test("from Home, one click opens the Chief of Staff, from its row at the top of Conversations", async () => {
  const { view, router, user } = renderSidebar("user");
  const footer = await view.findByRole("navigation", { name: "Sections" });
  expect(links(footer).map(({ to }) => to)).not.toContain("/chief-of-staff");
  expect(router.state.location.pathname).toBe("/");
  const row = await waitFor(() => {
    const found = view.container.querySelector<HTMLElement>(
      "[data-chief-of-staff-row]",
    );
    if (!found) throw new Error("no Chief of Staff row yet");
    return found;
  });
  await user.click(row);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/chief-of-staff"),
  );
});

/** Open the account menu, then Help in it, and return Help's own menu. */
async function openHelp(
  view: ReturnType<typeof render>,
  user: ReturnType<typeof userEvent.setup>,
) {
  await user.click(await view.findByRole("button", { name: /Maya Chen/ }));
  const menu = await view.findByRole("menu");
  const trigger = within(menu).getByRole("menuitem", { name: "Help" });
  await user.click(trigger);
  const menus = await waitFor(() => {
    const open = view.getAllByRole("menu");
    if (open.length < 2) throw new Error("Help didn't open");
    return open;
  });
  const help = menus.find((one) => one !== menu);
  if (!help) throw new Error("Help didn't open");
  return { menu, help };
}

test("the account menu starts with the person's name and email, and the running OpenBot version, from /api/me, is under Help", async () => {
  const { view, user } = renderSidebar("user", "team", { version: "v0.3.1" });
  await user.click(await view.findByRole("button", { name: /Maya Chen/ }));
  const account = await view.findByRole("menu");
  const row = account.querySelector('[data-slot="account-row"]');
  expect(row?.textContent).toContain("Maya Chen");
  expect(row?.textContent).toContain("maya@example.com");
  expect(row?.textContent).not.toContain("v0.3.1");
  await user.keyboard("{Escape}");
  cleanup();

  const again = renderSidebar("user", "team", { version: "v0.3.1" });
  const { help } = await openHelp(again.view, again.user);
  expect(help.querySelector('[data-slot="help-version"]')?.textContent).toBe(
    "OpenBotv0.3.1",
  );
});

test.each([
  ["null", { version: null }],
  ["absent", {}],
])("no version line when the server has none (%s)", async (_label, me) => {
  const { view } = renderSidebar("user", "team", me);
  const account = await view.findByRole("button", { name: /Maya Chen/ });
  expect(
    view.container.ownerDocument.querySelector('[data-slot="openbot-version"]'),
  ).toBeNull();
  expect(account.textContent).not.toMatch(/v\d/);
});

test("Admin is in the list for admins only", () => {
  const ids = (role: string | undefined) =>
    navigationFor(role).map((item) => item.id);
  expect(ids("admin")).toEqual(NAVIGATION.map((item) => item.id));
  expect(ids("user")).not.toContain("admin");
  expect(ids(undefined)).not.toContain("admin");
  expect(ids("user")).toEqual([
    "chief-of-staff",
    "bots",
    "routines",
    "memory",
    "skills",
    "artifacts",
    "connections",
    "settings",
  ]);
});

/*
 * A person has Bots, and nothing called an agent: there is no Agents page, and its old address goes
 * to the Bots (agents-addresses.test.ts).
 */
test("there is no Agents entry in the menu, in any edition, for any role", () => {
  for (const edition of ["team", "personal"] as const)
    for (const role of ["user", "admin", undefined])
      expect(navigationFor(role, edition).map((item) => item.id)).not.toContain(
        "agents",
      );
});

test("Teams is not in the account menu, in any edition, for any role: it is in Settings, next to Organization", async () => {
  for (const edition of ["team", "personal"] as const)
    for (const role of ["user", "member", "admin", "owner", undefined])
      expect(
        navigationFor(role, edition).map((item) => item.id as string),
      ).not.toContain("teams");
  expect(settingsSidebarItems("team").map((item) => item.title)).toContain(
    "Teams",
  );
  const titles = settingsSidebarItems("team").map((item) => item.title);
  expect(titles.indexOf("Teams")).toBe(titles.indexOf("Organization") + 1);
  expect(
    settingsSidebarItems("team").find((item) => item.title === "Teams")
      ?.linkOptions,
  ).toEqual({ to: "/settings/teams" });
  expect(
    settingsSidebarItems("personal").map((item) => item.title),
  ).not.toContain("Teams");

  const member = renderSidebar("user");
  await member.user.click(
    await member.view.findByRole("button", { name: /Maya Chen/ }),
  );
  const menu = await member.view.findByRole("menu");
  expect(within(menu).queryByRole("menuitem", { name: "Teams" })).toBeNull();
  expect(within(menu).queryByRole("menuitem", { name: "Admin" })).toBeNull();
});

test("the owner of an organization is offered Admin and let into it, as an admin is", async () => {
  const ids = (role: string | undefined) =>
    navigationFor(role).map((item) => item.id);
  expect(ids("owner")).toEqual(ids("admin"));
  expect(isOrganizationAdmin("owner")).toBe(true);
  expect(isOrganizationAdmin("admin")).toBe(true);
  expect(isOrganizationAdmin("member")).toBe(false);
  expect(isOrganizationAdmin(undefined)).toBe(false);

  // The gate in front of every Admin screen, where the app has it: Admin's layout, at /admin.
  const meets = async (role: "owner" | "admin" | "member") => {
    const client = new QueryClient();
    client.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
    });
    client.setQueryData(authKeys.currentUser(), {
      id: "u1",
      email: "dana@acme.com",
      role,
      onboarding: null,
    });
    const root = createRootRouteWithContext<{ queryClient: QueryClient }>()();
    const router = createRouter({
      routeTree: routeTreeWith(root, [
        real(AdminRoute, { take: ["beforeLoad"] }),
        createRoute({ getParentRoute: () => root, path: "/" }),
      ]),
      context: { queryClient: client },
      history: createMemoryHistory({ initialEntries: ["/admin"] }),
    });
    await router.load();
    const landed = router.state.location.pathname;
    return landed === "/admin" ? "open" : landed;
  };
  expect(await meets("owner")).toBe("open");
  expect(await meets("admin")).toBe("open");
  expect(await meets("member")).toBe("/");
});

test("the personal edition has Admin, and the feature list beside it", () => {
  const personal = navigationFor("admin", "personal");
  expect(
    personal.some((item) => item.kind !== "dialog" && item.to === "/admin"),
  ).toBe(true);
  const dialogs = personal.filter((item) => item.kind === "dialog");
  expect(dialogs.map((item) => item.id)).toEqual(["team-features"]);
  // Routines and Skills are in the main menu, as in the team edition. Memory isn't offered.
  expect(personal.map((item) => item.id)).toEqual([
    "chief-of-staff",
    "bots",
    "routines",
    "skills",
    "artifacts",
    "connections",
    "admin",
    "team-features",
    "settings",
  ]);
  // Admin is still for an admin only, in this edition as in the other.
  expect(navigationFor("user", "personal").map((item) => item.id)).toEqual([
    "chief-of-staff",
    "bots",
    "routines",
    "skills",
    "artifacts",
    "connections",
    "team-features",
    "settings",
  ]);
  // The team edition is unchanged.
  expect(navigationFor("admin")).toEqual(navigationFor("admin", "team"));
  expect(navigationFor("admin").map((item) => item.id)).toContain("admin");
});

test("in the personal edition the rail opens Settings and Admin, and the account menu offers OpenBot for Business", async () => {
  const { view, user } = renderSidebar("admin", "personal");
  await user.click(await view.findByRole("button", { name: /Maya Chen/ }));
  const menu = await view.findByRole("menu");
  expect(within(menu).queryByRole("menuitem", { name: "Settings" })).toBeNull();
  expect(within(menu).queryByRole("menuitem", { name: "Admin" })).toBeNull();
  const entry = within(menu).getByRole("menuitem", {
    name: "OpenBot for Business",
  });
  // As wide as the links beside it, and marked with OpenBot's own logo.
  expect(entry.className).toContain("w-full");
  expect(entry.querySelector("svg image")).toBeTruthy();
  await user.click(entry);
  const dialog = await view.findByRole("dialog");
  expect(
    within(dialog).getByRole("heading", {
      level: 2,
      name: "OpenBot for Business",
    }),
  ).toBeTruthy();
});

/*
 * OpenBot Cloud is the team edition, run by OpenBot by CopilotKit, so its people have no self-host
 * bar and no Admin of a company's own. OpenBot for Business sits in their account menu where the
 * personal edition has it, before Settings. An OpenBot a company runs itself already is Business,
 * so it never offers it.
 */
test.each(["user", "admin"] as const)(
  "on OpenBot Cloud the account menu offers OpenBot for Business for a %s, and opens its dialog",
  async (role) => {
    const ids: string[] = navigationFor(role, "team", true).map(
      (item) => item.id,
    );
    expect(ids.slice(-2)).toEqual(["team-features", "settings"]);
    // Nothing else changes: the team edition's own entries, in their order.
    expect(ids.filter((id) => id !== "team-features")).toEqual(
      navigationFor(role, "team").map((item) => item.id),
    );

    const { view, user } = renderSidebar(role, "team", undefined, true);
    await user.click(await view.findByRole("button", { name: /Maya Chen/ }));
    const menu = await view.findByRole("menu");
    const entry = within(menu).getByRole("menuitem", {
      name: "OpenBot for Business",
    });
    expect(
      within(menu).queryByRole("menuitem", { name: "Settings" }),
    ).toBeNull();
    expect(entry.querySelector("svg image")).toBeTruthy();
    await user.click(entry);
    const dialog = await view.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", {
        level: 2,
        name: "OpenBot for Business",
      }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("heading", { level: 3, name: "Book a demo" }),
    ).toBeTruthy();
  },
);

test.each(["user", "admin"] as const)(
  "an OpenBot a company runs itself never offers OpenBot for Business, for a %s",
  async (role) => {
    expect(
      navigationFor(role, "team", false).map((item) => item.id),
    ).not.toContain("team-features");
    const { view, user } = renderSidebar(role, "team");
    await user.click(await view.findByRole("button", { name: /Maya Chen/ }));
    const menu = await view.findByRole("menu");
    expect(
      within(menu).queryByRole("menuitem", { name: "OpenBot for Business" }),
    ).toBeNull();
    expect(
      within(menu).queryByRole("menuitem", { name: "Settings" }),
    ).toBeNull();
  },
);

/*
 * Reported from OpenBot Cloud: the web app had no way to get OpenBot Desktop. On OpenBot Cloud the
 * account menu offers it, opening the download page in a new tab. An OpenBot a company runs itself
 * doesn't offer it, and neither does OpenBot Desktop's own window, which already is the app.
 */
test.each(["user", "admin"] as const)(
  "on OpenBot Cloud the account menu offers the desktop app, for a %s, in a new tab",
  async (role) => {
    const { view, user } = renderSidebar(role, "team", undefined, true);
    const { help: menu } = await openHelp(view, user);
    const entry = within(menu).getByRole("menuitem", {
      name: "Get the desktop app",
    });
    expect(entry.getAttribute("href")).toBe(DESKTOP_DOWNLOAD_URL);
    expect(DESKTOP_DOWNLOAD_URL).toBe("https://open.bot/");
    expect(entry.getAttribute("target")).toBe("_blank");
    expect(entry.getAttribute("rel")).toBe("noopener noreferrer");
    // First under Help, before Get troubleshooting logs.
    expect(entry.nextElementSibling).toBe(
      within(menu).getByRole("menuitem", { name: "Get troubleshooting logs" }),
    );
  },
);

test("an OpenBot a company runs itself doesn't offer the desktop app", async () => {
  const { view, user } = renderSidebar("admin", "team");
  const { menu, help } = await openHelp(view, user);
  expect(within(menu).queryByRole("menuitem", { name: "Settings" })).toBeNull();
  expect(
    within(help).queryByRole("menuitem", { name: "Get the desktop app" }),
  ).toBeNull();
});

test("OpenBot Desktop signed in to OpenBot Cloud doesn't offer the desktop app", async () => {
  const shell = window as { __TAURI_INTERNALS__?: unknown };
  shell.__TAURI_INTERNALS__ = {
    invoke: async () => undefined,
    transformCallback: () => 0,
  };
  try {
    const { view, user } = renderSidebar("user", "team", undefined, true);
    const { menu, help } = await openHelp(view, user);
    expect(
      within(menu).getByRole("menuitem", { name: "OpenBot for Business" }),
    ).toBeTruthy();
    expect(
      within(help).queryByRole("menuitem", { name: "Get the desktop app" }),
    ).toBeNull();
  } finally {
    delete shell.__TAURI_INTERNALS__;
  }
});

test("the personal edition's menu is the same whatever the sign-in", () => {
  for (const role of ["user", "admin"])
    expect(navigationFor(role, "personal", true)).toEqual(
      navigationFor(role, "personal"),
    );
});

test("a single-person install has no Sign out, because nobody signed in", async () => {
  // OpenBot Desktop: no identity provider, so Sign out could only ever fail with "No identity
  // provider is configured." and leave the person where they were.
  const { view, user } = renderSidebar("admin", "personal");
  await user.click(await view.findByRole("button", { name: /Maya Chen/ }));
  const menu = await view.findByRole("menu");
  expect(within(menu).queryByRole("menuitem", { name: "Sign out" })).toBeNull();
  expect(within(menu).getAllByRole("menuitem").length).toBeGreaterThan(0);
});

/*
 * Reported from OpenBot Desktop with OpenBot on this computer: the account menu said
 * "dev@openbot.local" under the person's name, read as the account she was signed in with, and she
 * looked for Sign out to sign in with another. Nobody signs in there: the email is the server's
 * stand-in for the one person. The row says where OpenBot runs instead, and where Sign out would be,
 * Connect to an OpenBot opens Settings → Computer at its connection choices.
 */
const STAND_IN = "dev@openbot.local";

/** OpenBot Desktop as the page meets it, with OpenBot on this computer and a build that can connect. */
function insideDesktop(connection: Record<string, unknown>) {
  const shell = window as { __TAURI_INTERNALS__?: unknown };
  shell.__TAURI_INTERNALS__ = {
    invoke: async (command: string) => {
      if (command === "plugin:openbot-desktop|connection") return connection;
      throw `Command ${command} not found`;
    },
    transformCallback: () => 0,
  };
  return () => {
    delete shell.__TAURI_INTERNALS__;
  };
}

test("with OpenBot on this computer, the account menu says so in place of the stand-in email, and offers Connect to an OpenBot", async () => {
  const leave = insideDesktop({ mode: "local", address: null });
  try {
    const { view, user } = renderSidebar(
      "admin",
      "personal",
      undefined,
      false,
      {
        name: "Sofía",
        email: STAND_IN,
      },
    );
    await user.click(await view.findByRole("button", { name: /Sofía/ }));
    const menu = await view.findByRole("menu");
    const row = menu.querySelector('[data-slot="account-row"]');
    expect(row?.textContent).toContain("Sofía");
    expect(row?.textContent).toContain("OpenBot runs on this computer");
    expect(menu.textContent).not.toContain(STAND_IN);
    const connect = await within(menu).findByRole("menuitem", {
      name: "Connect to an OpenBot",
    });
    expect(connect.getAttribute("href")).toBe("/settings/computer#connection");
    // Last, where Sign out is when there is a sign-in, and there is none here.
    const items = within(menu).getAllByRole("menuitem");
    expect(items.at(-1)).toBe(connect);
    expect(
      within(menu).queryByRole("menuitem", { name: "Sign out" }),
    ).toBeNull();
  } finally {
    leave();
  }
});

test("with OpenBot on this computer and no name given yet, the menu never names the person by the stand-in email", async () => {
  // Until a name is given, the server's name for the person is the stand-in email too.
  const { view, user } = renderSidebar("admin", "personal", undefined, false, {
    name: STAND_IN,
    email: STAND_IN,
    needsName: true,
  });
  const account = await view.findByRole("button", { name: /You/ });
  expect(account.textContent).not.toContain(STAND_IN);
  expect(account.textContent).not.toContain("DE");
  await user.click(account);
  const menu = await view.findByRole("menu");
  const row = menu.querySelector('[data-slot="account-row"]');
  expect(row?.textContent).toContain("You");
  expect(row?.textContent).toContain("OpenBot runs on this computer");
  expect(menu.textContent).not.toContain(STAND_IN);
});

test("OpenBot on this computer in a plain browser, or a desktop app that can't connect, offers no Connect to an OpenBot", async () => {
  const { view, user } = renderSidebar("admin", "personal");
  await user.click(await view.findByRole("button", { name: /Maya Chen/ }));
  const menu = await view.findByRole("menu");
  expect(menu.textContent).toContain("OpenBot runs on this computer");
  expect(
    within(menu).queryByRole("menuitem", { name: "Connect to an OpenBot" }),
  ).toBeNull();
});

test("OpenBot Desktop connected to an OpenBot elsewhere keeps the email and Sign out, with no Connect to an OpenBot", async () => {
  const leave = insideDesktop({
    mode: "connected",
    address: "https://openbot.example.com",
  });
  try {
    const { view, user } = renderSidebar("user", "team", undefined, true);
    await user.click(await view.findByRole("button", { name: /Maya Chen/ }));
    const menu = await view.findByRole("menu");
    const row = menu.querySelector('[data-slot="account-row"]');
    expect(row?.textContent).toContain("maya@example.com");
    expect(row?.textContent).not.toContain("OpenBot runs on this computer");
    expect(
      within(menu).getByRole("menuitem", { name: "Sign out" }),
    ).toBeTruthy();
    expect(
      within(menu).queryByRole("menuitem", { name: "Connect to an OpenBot" }),
    ).toBeNull();
  } finally {
    leave();
  }
});

test("the sidebar has no command palette row: Cmd/Ctrl+K opens it", async () => {
  const { view } = renderSidebar("user");
  await view.findByRole("link", { name: "Routines" });
  expect(view.queryByRole("button", { name: /Command palette/ })).toBeNull();
  expect(view.queryByRole("button", { name: /Search and jump/ })).toBeNull();
});
