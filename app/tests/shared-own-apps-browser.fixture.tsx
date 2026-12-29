import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { GroupChat } from "@/components/channels/group-chat";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

/**
 * A shared conversation with answers from people's own apps, as a page of its own for
 * shared-own-apps-browser.test.tsx to bundle and load in a browser. Who reads it, and every answer,
 * come from the test (`page.route`).
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
});
queryClient.setQueryData(organizationKeys.mine(), {
  organizations: [
    {
      id: "default",
      slug: "acme",
      name: "Acme Freight",
      role: "member",
      personal: false,
      active: true,
    },
  ],
  canCreate: true,
  currentId: "default",
});

const router = createRouter({
  routeTree: createRootRoute({
    component: () => (
      <div className="flex h-svh flex-col bg-background text-foreground">
        <GroupChat channelId="launch" shared />
      </div>
    ),
  }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
