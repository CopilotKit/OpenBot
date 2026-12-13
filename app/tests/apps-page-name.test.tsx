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
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { CommandMenu } from "@/components/navigation/command-menu";
import { SidebarProvider } from "@/components/ui/sidebar";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { identityKeys } from "@/lib/identity/queries";
import { pluginKeys } from "@/lib/plugins/queries";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { Route as AppsRoute } from "@/routes/_authed/_app/connections.index";
import { seedAppReads } from "./apps-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Reported in dogfooding: the sidebar said Apps, and the page it opened was headed Connections,
 * with "Search connections" under it. A person told "go to Apps" (as Bots now tell them) landed on
 * a page with another name. The page the sidebar's Apps opens is headed Apps, and its search says
 * apps, in both editions.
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

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function draw(edition: "team" | "personal") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "maya",
    name: "Maya Chen",
    email: "maya@example.com",
    role: "admin",
    onboarding: null,
  });
  client.setQueryData(userPreferencesQueryOptions("maya").queryKey, {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: true,
    dismissedNotices: [],
    narration: null,
    skin: "openbot",
    proactive: "on",
  });
  client.setQueryData(agentKeys.list(false), []);
  client.setQueryDefaults(botLifecycleKeys.attention, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  client.setQueryData(botLifecycleKeys.attention, {
    bots: [],
    lastPingId: null,
  });
  client.setQueryData(channelKeys.list(), {
    pages: [{ channels: [], nextCursor: null }],
    pageParams: [""],
  });
  // One app the organization has, not yet connected, so the page has a list and its search.
  seedAppReads(client, {
    catalogue: [
      {
        key: "notion",
        title: "Notion",
        vendor: "Notion",
        summary: "Notion for your Bots.",
        docsUrl: "",
        auth: "user-oauth",
        perInstance: false,
        oneStep: true,
      },
    ],
    servers: [
      {
        id: "notion",
        title: "Notion",
        vendor: "notion",
        url: "https://notion.example/mcp",
        summary: "",
        docsUrl: "",
        provenance: "first-party",
        hasCredential: false,
        toolsRefreshedAt: null,
        lastError: null,
        addedBy: "me",
        dynamicClient: true,
        authScheme: null,
        tools: [],
        withdrawn: [],
        accountMode: null,
        sharedVendorConnected: false,
        ownerGrants: "any",
        ownerGrantsChosen: null,
      },
    ],
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: false,
    authorizesPerAction: false,
  });
  client.setQueryData(pluginKeys.connections(), { connections: [] });
  client.setQueryData(identityKeys.links(), []);
  client.setQueryData(identityKeys.providers(), {
    slack: false,
    github: false,
  });

  const root = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AppSidebar />
        <CommandMenu />
        <main>
          <Outlet />
        </main>
      </SidebarProvider>
    ),
  });
  const home = createRoute({
    path: "/",
    getParentRoute: () => root,
    component: () => <p>Home</p>,
  });
  const apps = (
    AppsRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/connections/",
    path: "/connections/",
    getParentRoute: () => root,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, apps as never]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

test.each(["team", "personal"] as const)(
  "the sidebar's Apps opens a page headed Apps, with Search apps, in the %s edition",
  async (edition) => {
    const { view, router, user } = draw(edition);
    const sections = await view.findByRole("navigation", { name: "Sections" });
    await user.click(within(sections).getByRole("link", { name: /^Apps/ }));
    const main = view.container.querySelector("main") as HTMLElement;
    const heading = await within(main).findByRole("heading", { level: 1 });
    expect(router.state.location.pathname).toBe("/connections");
    expect(heading.textContent).toBe("Apps");
    expect(
      await within(main).findByRole("searchbox", { name: "Search apps" }),
    ).toBeTruthy();
    expect(main.textContent).not.toContain("Connections");
  },
);
