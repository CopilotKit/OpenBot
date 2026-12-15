import "./artifacts-browser";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import {
  artifactsHostOrganization,
  bootArtifactsHost,
} from "@/artifacts-host/boot";
import { queryClient } from "@/query-client";
import { router } from "@/router";

/**
 * The whole app as main.tsx mounts it, on the real route tree (app/src/routeTree.gen.ts), for
 * artifacts-screens.test.tsx to bundle and load in a real browser: the Artifacts page, an artifact
 * full screen, and the panel they open. Served with the artifacts host's meta tag, it boots the
 * artifacts host's own page instead, as main.tsx does. The server is `artifacts-browser.ts`'s.
 */
// For a test to navigate as a link elsewhere in the app would, history state included.
(window as unknown as { appRouter: typeof router }).appRouter = router;

const root = document.getElementById("root");
const host = artifactsHostOrganization(document);
if (root && host !== undefined) bootArtifactsHost(root, host);
else if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} context={{ queryClient }} />
    </QueryClientProvider>,
  );
