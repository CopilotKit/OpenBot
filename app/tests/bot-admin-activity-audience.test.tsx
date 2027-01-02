import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ActivityRoute } from "@/routes/_authed/_app/bot-admin.$botId.activity";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { real, routeTreeWith } from "./real-route-ids";
import { settleReactWork } from "./settle-react-work";

/**
 * Who sees a Bot's Activity tab in Bot admin: its owner, its Bot admins and the organization's
 * admins, as the server's `viewerAccess` says (`canSeeAudit`, which the server gives an
 * organization's admins too). Anybody else is not shown the tab, and its address opens the Overview.
 *
 * getBot is answered over HTTP, as the server answers it for each of the four people, and the tab
 * list and the tab's own address are both read through the app's real code.
 */

type Access = {
  role: "owner" | "bot_admin" | "user" | null;
  canEdit: boolean;
  canSeeAudit: boolean;
};

/** Each person's access to the same Bot, as roles.ts works it out with Bot admin on. */
const PEOPLE: Record<string, Access> = {
  owner: { role: "owner", canEdit: true, canSeeAudit: false },
  "bot-admin": { role: "bot_admin", canEdit: true, canSeeAudit: false },
  // An organization admin it isn't shared with: they edit and read the audit trail (superAdmin).
  "org-admin": { role: null, canEdit: true, canSeeAudit: true },
  // Somebody it is shared with to use: none of the three.
  user: { role: "user", canEdit: false, canSeeAudit: false },
};

function bot(id: string, access: Access) {
  return {
    id,
    name: "Support desk",
    title: "",
    roleDescription: "",
    avatarSeed: id,
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    canManage: access.canEdit,
    mine: access.role === "owner",
    assignedToMe: false,
    builtIn: false,
    runsOnOpenBotModel: true,
    keyFromOpenBot: false,
    isolationActive: false,
    isolationOffReason: null,
    viewerAccess: {
      ...access,
      canDelete: access.role === "owner",
      canShare: access.canEdit,
      canManageAccess: access.canEdit,
      canTransferOwnership: access.role === "owner",
    },
  };
}

const server = setupServer(
  http.get(
    "*/api/v2/organizations/:organizationId/bots/:botId",
    ({ params }) => {
      const access = PEOPLE[String(params.botId)];
      return access
        ? HttpResponse.json({ bot: bot(String(params.botId), access) })
        : new HttpResponse(null, { status: 404 });
    },
  ),
  // Anything else the page asks for is not this test's business.
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  setCurrentOrganization("default");
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(async () => {
  cleanup();
  queryClient.clear();
  await settleReactWork();
});
afterAll(async () => {
  server.close();
  setCurrentOrganization(undefined);
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** The tabs a person is shown on the Bot's page in Bot admin, by name. */
async function tabsFor(botId: string): Promise<string[]> {
  queryClient.setQueryData(deploymentKeys.botAdmin("default"), true);
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <BotAdminBotPage botId={botId} tab="overview">
          {() => null}
        </BotAdminBotPage>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  // The Bot's name heads the page once getBot has answered.
  await waitFor(() =>
    expect(view.getByRole("heading", { name: "Support desk" })).toBeTruthy(),
  );
  const nav = view.getByRole("navigation", { name: "Bot pages" });
  const names = within(nav)
    .getAllByRole("tab")
    .map((tab) => tab.textContent?.trim() ?? "");
  cleanup();
  return names;
}

/** Where the Activity tab's address takes this person: null to stay, or where it redirects. */
async function activityOpens(botId: string): Promise<string | null> {
  queryClient.clear();
  const opened = `/bot-admin/${botId}/activity`;
  // The tab's own address, opened in a router with the route's real check, with no search.
  const router = createRouter({
    routeTree: routeTreeWith(createRootRoute(), [
      real(ActivityRoute, {
        take: ["beforeLoad"],
        component: () => <p>Activity</p>,
      }),
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [opened] }),
  } as never) as unknown as {
    load: () => Promise<void>;
    state: { location: { pathname: string } };
  };
  await router.load();
  const landed = router.state.location.pathname;
  return landed === opened ? null : landed;
}

test("the Activity tab is the owner's, its Bot admins' and the organization's admins', and nobody else's", async () => {
  const seen: Record<string, { tab: boolean; opens: string | null }> = {};
  for (const person of Object.keys(PEOPLE))
    seen[person] = {
      tab: (await tabsFor(person)).includes("Activity"),
      opens: await activityOpens(person),
    };
  expect(seen).toEqual({
    owner: { tab: true, opens: null },
    "bot-admin": { tab: true, opens: null },
    "org-admin": { tab: true, opens: null },
    user: { tab: false, opens: "/bot-admin/user" },
  });
});
