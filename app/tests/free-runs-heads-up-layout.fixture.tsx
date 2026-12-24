import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { CardNeededDialog } from "@/components/plan/card-needed-dialog";
import { FreeRunsHeadsUpDialog } from "@/components/plan/free-runs-heads-up-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { type PlanStatus, planKeys } from "@/lib/plan/queries";
import { queryClient } from "@/query-client";

/**
 * The heads-ups before the free Bot runs are used up, and the Plan and Pricing rows in Settings, as
 * a page of their own for free-runs-heads-up-layout.test.tsx to bundle and load in a real browser.
 * Every answer the screens read is put in the cache first, as the server would answer it.
 *
 * `?scene=headsup|settings|compare`: the heads-up over the organization's settings, the settings
 * alone, or the app's own dialog once the trial is used up, for comparison. `?used=<n>` of 500,
 * `?admin=1` for an owner, `?theme=dark`, `?width=<px>`.
 */
const query = new URLSearchParams(location.search);
const scene = query.get("scene") ?? "headsup";
const used = Number(query.get("used") ?? 400);
const admin = query.get("admin") === "1";
if (query.get("theme") === "dark")
  document.documentElement.classList.add("dark");

const ORG = "Jq3xT9mLw2Vb8RnC5sYd0fKe";
const LIMIT = 500;

const plan: PlanStatus =
  scene === "compare"
    ? {
        required: true,
        status: "none",
        freeRunsUsedPercent: 100,
        freeRunsUsed: LIMIT,
        freeRunsLimit: LIMIT,
        freeRunsAllowance: LIMIT,
        trialEndsAt: null,
        renewsAt: null,
        addCardUrl: admin
          ? `/api/auth/hosted/checkout?organizationId=${ORG}`
          : null,
      }
    : {
        required: true,
        status: "free",
        freeRunsUsedPercent: Math.floor((used * 100) / LIMIT),
        freeRunsUsed: used,
        freeRunsLimit: LIMIT,
        trialEndsAt: null,
        renewsAt: null,
        addCardUrl: null,
      };

globalThis.fetch = (async (input: RequestInfo | URL) =>
  String(input).endsWith("/plan")
    ? Response.json(plan)
    : new Response(null, { status: 404 })) as unknown as typeof fetch;
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
setCurrentOrganization(ORG);
queryClient.setQueryData(planKeys.current(), plan);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  hostedSignIn: true,
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "ana",
  email: "ana@example.com",
  name: "Ana Lopez",
  role: admin ? "owner" : "member",
});
queryClient.setQueryData(organizationKeys.mine(), {
  organizations: [
    {
      id: ORG,
      slug: "acme-research",
      name: "Acme Research",
      role: admin ? "owner" : "member",
      active: true,
      personal: false,
    },
  ],
  canCreate: true,
  currentId: ORG,
});
const onePage = <T,>(key: string, items: T[]) => ({
  pages: [{ [key]: items, nextCursor: null }],
  pageParams: [""],
});
queryClient.setQueryData(
  organizationKeys.memberPages(ORG),
  onePage("members", [
    {
      id: "ana",
      email: "ana@example.com",
      name: "Ana Lopez",
      image: null,
      role: admin ? "owner" : "member",
      joinedAt: "2026-11-20T09:00:00Z",
      removable: false,
      assignableRoles: [],
    },
    {
      id: "sam",
      email: "sam@example.com",
      name: "Sam Okafor",
      image: null,
      role: "admin",
      joinedAt: "2026-11-20T10:00:00Z",
      removable: false,
      assignableRoles: [],
    },
  ]),
);
queryClient.setQueryData(
  organizationKeys.sentInvitationPages(ORG),
  onePage("invitations", []),
);
queryClient.setQueryData(["agents", "list"], { bots: [] });

function Scene() {
  if (scene === "settings") return <OrganizationSettingsPage />;
  if (scene === "compare")
    return (
      <>
        <OrganizationSettingsPage />
        <CardNeededDialog />
      </>
    );
  return (
    <>
      <OrganizationSettingsPage />
      <FreeRunsHeadsUpDialog />
    </>
  );
}

const width = Number(query.get("width") ?? 650);
const rootRoute = createRootRoute({
  component: () => (
    <div
      className="flex h-svh flex-col overflow-auto bg-background text-foreground"
      style={{ width }}
    >
      <Scene />
    </div>
  ),
});
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
