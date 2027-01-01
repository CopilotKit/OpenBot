import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { createRoot } from "react-dom/client";
import { PageShell } from "@/components/layout/page-shell";
import {
  InvitationPage,
  InvitationsPage,
} from "@/components/organizations/invitations-page";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { RedesignAppFrame } from "@/components/settings-frame/app-frame";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import {
  organizationKeys,
  type ReceivedInvitation,
  receivedInvitationQueryOptions,
} from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

/**
 * Your invitations in the new design, for settings-invitations-layout.test.tsx to load in a browser,
 * laid out as the app lays its routes out: Settings' own pages under Settings' frame (as
 * routes/_authed/settings/route.tsx does), and the app's pages, the invitations and Connectors among
 * them, under the frame the app's layout picks (`RedesignAppFrame`, routes/_authed/_app.tsx). Nothing
 * here puts a page in Settings' frame by hand, so a page of Settings that the app draws in the chat's
 * frame is drawn there here too.
 *
 * A member of Northstar on OpenBot Cloud (the hosted sign-in) with one invitation waiting, from
 * Acme Research, that runs out on January 5. `?self-hosted` is an OpenBot with its own sign-in.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

const hosted = !new URLSearchParams(location.search).has("self-hosted");

queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  tokenUsage: true,
  hostedSignIn: hosted,
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u1",
  name: "Avery Chen",
  email: "avery@northstar.example",
  role: "member",
});
queryClient.setQueryData(organizationKeys.mine(), {
  currentId: "default",
  organizations: [{ id: "default", name: "Northstar", role: "member" }],
});

const invitation = {
  id: "inv_1",
  organization: {
    id: "org_acme",
    slug: "acme-research",
    name: "Acme Research",
  },
  role: "member",
  status: "pending",
  invitedBy: { name: "Lee Park", email: "lee.park@example.com" },
  createdAt: "2026-12-29T12:00:00.000Z",
  expiresAt: "2027-01-05T12:00:00.000Z",
} as ReceivedInvitation;
queryClient.setQueryData(organizationKeys.invitations(), [invitation]);
queryClient.setQueryData(
  receivedInvitationQueryOptions("inv_1").queryKey,
  invitation,
);

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [invitation], nextCursor: null });
  if (path === "/api/v2/organizations/default/members")
    return Response.json({
      members: [
        {
          id: "u1",
          name: "Avery Chen",
          email: "avery@northstar.example",
          image: null,
          role: "member",
          joinedAt: "2026-11-01T09:00:00.000Z",
          removable: true,
          assignableRoles: [],
        },
      ],
      nextCursor: null,
    });
  return Response.json({ detail: "not served" }, { status: 404 });
}) as typeof fetch;

const Titled = (title: string) => () => (
  <PageShell title={title}>{null}</PageShell>
);

const rootRoute = createRootRoute({ component: () => <Outlet /> });
// routes/_authed/settings: Settings' own pages.
const settings = createRoute({
  getParentRoute: () => rootRoute,
  id: "settings",
  component: SettingsFrame,
});
// routes/_authed/_app: every other page of the app, in the frame its place asks for.
const app = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  component: RedesignAppFrame,
});
const inSettings = (path: string, view: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => settings, path, component: view });
const inApp = (path: string, view: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => app, path, component: view });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    settings.addChildren([
      inSettings("/settings", Titled("General")),
      inSettings("/settings/notifications", Titled("Notifications")),
      inSettings("/settings/every-bot", Titled("Every Bot")),
      inSettings("/settings/organization", OrganizationSettingsPage),
      inSettings("/settings/billing", Titled("Billing")),
      inSettings("/settings/usage", Titled("Usage")),
    ]),
    app.addChildren([
      inApp("/", () => <main aria-label="Home" />),
      inApp("/invitations", InvitationsPage),
      inApp("/invitations/$invitationId", () => (
        <InvitationPage invitationId="inv_1" />
      )),
      inApp("/connections", Titled("Connectors")),
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
