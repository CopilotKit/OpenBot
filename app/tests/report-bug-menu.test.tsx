/**
 * Report a bug, where a person looks for help: Help, in the menu under their name. It opens the
 * screen of its own, carrying the page they were on (its path alone, never its query), so the report
 * can say where it happened.
 */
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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { chooseInSubmenu, openAccountSubmenu } from "./account-menu";
import { settleReactWork } from "./settle-react-work";

const ORGANIZATION = "Kd8fJ2pQ".repeat(4);
const PERSON = "Wm4nR7tY".repeat(4);

class OfflineWebSocket extends EventTarget {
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
  GlobalRegistrator.register({ url: "https://my.open.bot/" });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
  setCurrentOrganization(ORGANIZATION);
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
});
afterAll(async () => {
  globalThis.fetch = originalFetch;
  setCurrentOrganization(undefined);
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

test("Help has Report a bug, which opens its screen with the page the person was on", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: PERSON,
    name: "Maya Chen",
    email: "maya@example.com",
    role: "member",
    onboarding: null,
    openbotVersion: "1.2.8",
  });
  queryClient.setQueryData(userPreferencesQueryOptions(PERSON).queryKey, {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: true,
    dismissedNotices: [],
    narration: null,
    skin: "openbot",
    proactive: "on",
  });
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [],
    canCreate: false,
    currentId: ORGANIZATION,
  });
  queryClient.setQueryData(agentKeys.list(false), []);
  queryClient.setQueryDefaults(botLifecycleKeys.attention, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  queryClient.setQueryData(botLifecycleKeys.attention, {
    bots: [],
    lastPingId: null,
  });
  queryClient.setQueryData(channelKeys.list(), {
    pages: [{ channels: [], nextCursor: null }],
    pageParams: [""],
  });

  let opened: { from?: string } | null = null;
  const root = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AppSidebar />
        <Outlet />
      </SidebarProvider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/routines",
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/report-a-bug",
        validateSearch: (search: Record<string, unknown>) =>
          typeof search.from === "string" ? { from: search.from } : {},
        component: function Opened() {
          opened = router.state.location.search as { from?: string };
          return <p>The Report a bug screen</p>;
        },
      }),
    ]),
    history: createMemoryHistory({
      initialEntries: ["/routines?tab=goals&token=tok_abc123"],
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await settleReactWork();

  await user.click(await view.findByRole("button", { name: /Maya Chen/ }));
  const menu = await view.findByRole("menu");
  const help = await openAccountSubmenu(view, user, menu, "Help");
  const items = within(help)
    .getAllByRole("menuitem")
    .map((item) => item.textContent?.trim());
  // First in Help: the one thing most people open it for.
  expect(items[0]).toBe("Report a bug");
  await chooseInSubmenu(
    user,
    within(help).getByRole("menuitem", { name: "Report a bug" }),
  );

  expect(await view.findByText("The Report a bug screen")).toBeTruthy();
  await waitFor(() => expect(opened).toEqual({ from: "/routines" }));
  expect(router.state.location.href).not.toContain("tok_abc123");
});
