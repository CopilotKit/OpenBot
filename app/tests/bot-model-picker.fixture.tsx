import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { useConversationModel } from "@/lib/models/run-model";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A conversation with a Bot whose Bot admin allows only some models, as a page of its own for
 * bot-model-picker-layout.test.tsx to bundle and load in a browser: the real picker, wired as
 * `channel-chat.tsx` wires it (the conversation's catalogue, its saved pick, the save and its
 * toast). The test's page routes answer the API as the server does: the Bot's list for this
 * conversation, and BOT_MODEL_NOT_ALLOWED for a save of any other model.
 */
const CONVERSATION = "conversation-deal-desk";

function Conversation() {
  const models = useQuery(modelCatalogueQueryOptions(CONVERSATION));
  const run = useConversationModel(CONVERSATION, models.data);
  return (
    <div className="flex min-h-svh flex-col justify-end bg-background px-4 pb-24">
      <div
        className="mx-auto w-full max-w-3xl rounded-2xl border bg-card p-3"
        data-slot="composer"
      >
        <div className="h-16 text-muted-foreground text-sm">
          Ask Deal Desk anything
        </div>
        <div className="flex items-center gap-2">
          <span className="size-9 shrink-0" />
          <ModelPicker
            catalogue={models.data}
            onChange={run.choose}
            saving={run.saving}
            value={run.value}
          />
        </div>
      </div>
    </div>
  );
}

setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });
window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all");
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster>
          <Conversation />
        </Toaster>
      </TooltipProvider>
    </QueryClientProvider>,
  );
