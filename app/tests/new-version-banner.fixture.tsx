import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { UpdateBanner } from "@/components/layout/update-banner";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/**
 * The bars over the top of OpenBot's content column, as the frame mounts them (`UpdateBanner`), for
 * new-version-banner.test.tsx to bundle and load in a real browser. The test's server serves this
 * script as each build's entry, under the build's own path, and names a build in its `/`.
 *
 * `window.__servedPageAsked()` is how many times the bar's question about the served page has been
 * answered, so the test knows a check landed before it looks.
 */
(window as unknown as { __servedPageAsked: () => number }).__servedPageAsked =
  () =>
    queryClient.getQueryState(deploymentKeys.servedPage())?.dataUpdateCount ??
    0;

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <div className="flex h-svh flex-col bg-background" style={{ width: 630 }}>
        <UpdateBanner />
        <h1 className="p-4 font-semibold text-2xl" data-below="">
          Start a conversation
        </h1>
      </div>
    </QueryClientProvider>,
  );
