// First, as `main.tsx` has it: Trusted Types' policies.
import "@/lib/trusted-types";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import {
  PAGE_FRAME_ALLOW,
  PAGE_FRAME_SANDBOX,
} from "@/components/artifacts/viewer/page-frame-policy";
import { Composer } from "@/components/channels/composer/composer";
import { SandboxedFrame } from "@/lib/copilot/sandboxed-frame";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { PAGE_MARKUP, PAGE_SCRIPTS } from "./bot-page-focus-browser.data";

/**
 * A page a Bot wrote above a conversation's message box, for bot-page-focus-browser.test.tsx.
 * `?kind=drawn` is an interface drawn in the conversation (`SandboxedFrame`); `?kind=artifact` a page
 * artifact, framed as the viewer frames one, which the test serves with the real page runtime.
 * `&page=<name>` picks what its script does (`PAGE_SCRIPTS`).
 */
const params = new URLSearchParams(location.search);
const name = params.get("page") as keyof typeof PAGE_SCRIPTS;
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  transcription: false,
});
setCurrentOrganization("org-1");

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <div className="flex h-screen flex-col justify-between bg-background">
          <div className="p-4">
            {params.get("kind") === "artifact" ? (
              <iframe
                allow={PAGE_FRAME_ALLOW}
                className="block h-48 w-full border-0"
                sandbox={PAGE_FRAME_SANDBOX}
                src={`/content?page=${name}`}
                title="Trip map"
              />
            ) : (
              <SandboxedFrame
                content={{
                  html: [`<head></head><body>${PAGE_MARKUP}</body>`],
                  htmlComplete: true,
                  jsFunctions: PAGE_SCRIPTS[name],
                  jsFunctionsComplete: true,
                  generating: false,
                  initialHeight: 180,
                }}
              />
            )}
          </div>
          <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pb-4">
            <Composer compact onSubmit={() => {}} takesPageTyping />
          </div>
        </div>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
