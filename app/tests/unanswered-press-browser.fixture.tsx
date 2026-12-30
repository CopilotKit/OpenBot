import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { Composer } from "@/components/channels/composer/composer";
import { deploymentKeys } from "@/lib/deployment/queries";
import { recentProblems } from "@/lib/desktop/problems";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A conversation's message box, for unanswered-press-browser.test.tsx. What the page kept for its own
 * troubleshooting file is read through `window.keptProblems`.
 */
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  transcription: false,
});
setCurrentOrganization("org-1");
Object.assign(window, {
  keptProblems: () => recentProblems().map(({ problem }) => problem),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <div className="flex h-screen flex-col justify-end bg-background p-4">
          <Composer compact onSubmit={() => {}} takesPageTyping />
        </div>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
