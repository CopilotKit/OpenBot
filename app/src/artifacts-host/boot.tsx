import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { versionSearch } from "@/components/artifacts/artifact-panel";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ArtifactsHostPage } from "./host-page";

/**
 * THE ARTIFACTS HOST'S PAGE. The server answers `artifacts.open.bot/<id>` (or a self-hosted
 * install's own artifacts host) with the app's page and this meta tag in its head, naming the
 * organization the artifact belongs to:
 *
 *   <meta name="openbot-artifacts-host" content="<organizationId>">
 *
 * `main.tsx` finds it and boots this instead of the app: one page, the artifact at `/<id>`, read
 * through the same API as the app, under that organization. The artifact's untrusted content is
 * never in this page; a page artifact runs from `/<id>/content` in its sandboxed frame.
 */
export const ARTIFACTS_HOST_META = "openbot-artifacts-host";

/** The organization the artifacts host names, or null when this page is the app. */
export function artifactsHostOrganization(doc: Document): string | null {
  const content = doc
    .querySelector(`meta[name="${ARTIFACTS_HOST_META}"]`)
    ?.getAttribute("content")
    ?.trim();
  return content ? content : null;
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const artifactRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/$artifactId",
  validateSearch: z.object({ version: versionSearch }),
  component: HostArtifact,
});

function HostArtifact() {
  const { artifactId } = artifactRoute.useParams();
  const { version } = artifactRoute.useSearch();
  const navigate = artifactRoute.useNavigate();
  return (
    <ArtifactsHostPage
      artifactId={artifactId}
      onVersionChange={(next) =>
        void navigate({ replace: true, search: { version: next } } as never)
      }
      version={version}
    />
  );
}

export function createArtifactsHostRouter() {
  return createRouter({
    history: createBrowserHistory(),
    routeTree: rootRoute.addChildren([artifactRoute]),
  });
}

export function bootArtifactsHost(root: HTMLElement, organizationId: string) {
  setCurrentOrganization(organizationId);
  const router = createArtifactsHostRouter();
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <TooltipProvider>
            <RouterProvider router={router as never} />
            <Toaster />
          </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
