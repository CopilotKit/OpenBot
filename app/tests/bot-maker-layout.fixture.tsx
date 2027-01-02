import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotMaker } from "@/components/bots/bot-maker";
import { TooltipProvider } from "@/components/ui/tooltip";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * New Bot in the new design, for bot-maker-layout.test.tsx to bundle and load in a browser, with the
 * new design on (`data-redesign`). The test opens each scene from here: New Bot, Templates, the orb's
 * palette. The server's answers come from a fetch here, as the API gives them.
 */
setCurrentOrganization("default");
document.documentElement.setAttribute("data-redesign", "");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  builtInBots: true,
  isolatedBots: true,
});
queryClient.setQueryData(deploymentKeys.redesign("default"), true);

const BOTS_PATH = "/api/v2/organizations/default/bots";

window.fetch = (async (input: RequestInfo | URL) => {
  const path = new URL(String(input), location.origin).pathname;
  if (path === BOTS_PATH) return Response.json({ bots: [], nextCursor: null });
  if (path === "/api/v2/people/me/capabilities")
    return Response.json({
      capabilities: { isolatedComputers: true },
      enforced: true,
    });
  // Loaded at /?none: a person with no accounts yet (bot-settings-empty-layout.test.tsx).
  if (path.endsWith("/giveable-apps") && location.search === "?none")
    return Response.json({ apps: [], nextCursor: null });
  if (path.endsWith("/giveable-apps"))
    return Response.json({
      apps: [
        { key: "gmail", displayName: "Gmail", logo: null, account: "personal" },
        {
          key: "google-calendar",
          displayName: "Google Calendar",
          logo: null,
          account: "personal",
        },
      ],
      nextCursor: null,
    });
  return Response.json({ detail: "not served" }, { status: 404 });
}) as typeof fetch;

const router = createRouter({
  routeTree: createRootRoute({
    component: () => (
      <div className="h-svh bg-background text-foreground">
        <BotMaker onClose={() => {}} onCreated={() => {}} open />
      </div>
    ),
  }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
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
