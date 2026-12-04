import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { Composer } from "@/components/channels/composer/composer";
import { authKeys } from "@/lib/auth/queries";
import {
  attachmentLimitsQueryOptions,
  deploymentKeys,
  useAttachmentLimits,
} from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A conversation's message box on a page of its own, for upload-in-parts-browser.test.tsx to bundle
 * and load in a browser against its own server. The box uploads to the conversation `conversation-1`
 * and reads how this OpenBot takes files (`useAttachmentLimits`) from that server's deployment
 * answer, as a conversation's screen does. `?theme=dark` draws it dark.
 */
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");

setCurrentOrganization("default");
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  transcription: false,
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u-1",
  name: "Dana Reyes",
  email: "dana@example.com",
});

function Conversation() {
  const attachmentLimits = useAttachmentLimits();
  // Says when the deployment answer has been read, so the test attaches only after it.
  const read = useQuery(attachmentLimitsQueryOptions()).isSuccess;
  return (
    <div
      className="flex h-svh flex-col bg-background"
      data-deployment-read={read ? "yes" : "no"}
    >
      <div className="min-h-0 flex-1 p-4 text-sm">
        A conversation above the box.
      </div>
      <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] shrink-0 px-4 pb-4">
        <Composer
          attachmentLimits={attachmentLimits}
          channelId="conversation-1"
          className="relative mt-auto w-full"
          compact
          onSubmit={async () => {}}
        />
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <Conversation />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
