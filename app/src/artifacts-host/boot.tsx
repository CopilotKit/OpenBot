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
import { SaveOnPhone } from "@/lib/save-on-phone";
import { queryClient } from "@/query-client";
import { ArtifactsHostPage } from "./host-page";

/**
 * THE ARTIFACTS HOST'S PAGE. The server answers `artifacts.open.bot/<id>` (or a self-hosted
 * install's own artifacts host) with the app's page and this meta tag in its head:
 *
 *   <meta name="openbot:surface" content="artifact-viewer" data-organization="<organizationId>">
 *
 * `main.tsx` finds it and boots this instead of the app: one page, the artifact at `/<id>`, read
 * through the same API as the app, under that organization. The organization is named only to
 * somebody who may already see the artifact; anybody else gets the mark without it, and is offered
 * the box for an invitation's code, whose answer names the organization. The artifact's untrusted
 * content is never in this page; a page artifact runs from `/<id>/content` in its sandboxed frame.
 */
export const ARTIFACTS_HOST_META = "openbot:surface";
export const ARTIFACTS_HOST_SURFACE = "artifact-viewer";

/**
 * Whether this page is the artifacts host's, and the organization it names: undefined when this
 * page is the app, null when it is the artifacts host's but names no organization (yet).
 */
export function artifactsHostOrganization(
  doc: Document,
): string | null | undefined {
  const meta = doc.querySelector(`meta[name="${ARTIFACTS_HOST_META}"]`);
  if (meta?.getAttribute("content")?.trim() !== ARTIFACTS_HOST_SURFACE)
    return undefined;
  const organization = meta.getAttribute("data-organization")?.trim();
  return organization ? organization : null;
}

/**
 * How somebody signs in on this host, from the mark's `data-sign-in`: `hand-off` (the default) is
 * the app's address vouching for whoever is signed in there (server: artifacts/sharing/host-sign-in.ts);
 * `none` is an OpenBot with nobody to sign in, OpenBot Desktop's, where the person's OpenBot is the
 * app on this computer and only its own window is them.
 */
export type HostSignIn = "hand-off" | "none";

export function artifactsHostSignIn(doc: Document): HostSignIn {
  const meta = doc.querySelector(`meta[name="${ARTIFACTS_HOST_META}"]`);
  return meta?.getAttribute("data-sign-in")?.trim() === "none"
    ? "none"
    : "hand-off";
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
      signIn={artifactsHostSignIn(document)}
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

export function bootArtifactsHost(
  root: HTMLElement,
  organizationId: string | null,
) {
  if (organizationId) setCurrentOrganization(organizationId);
  const router = createArtifactsHostRouter();
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <TooltipProvider>
            <RouterProvider router={router as never} />
            <Toaster />
            {/* A Download on an iPhone or iPad goes to the share sheet, as in the app (`lib/save-on-phone.ts`). */}
            <SaveOnPhone />
          </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
