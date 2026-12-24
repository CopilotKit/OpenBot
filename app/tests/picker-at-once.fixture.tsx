import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { usePickedBotModel } from "@/lib/models/run-model";
import { setCurrentOrganization } from "@/lib/organizations/current";
import {
  forgetPersistedReads,
  restorePersistedReads,
} from "@/lib/persisted-reads";
import { queryClient } from "@/query-client";

/**
 * Home's message box and its model picker, as a page of its own for picker-at-once-browser.test.tsx
 * to load and reload in a browser: the catalogue and the Bots read through the app's own queries and
 * query client, and the same model pick home keeps (`usePickedBotModel`). Before it draws, the person
 * is known and their kept lists are put back, as the signed-in gate does (routes/_authed.tsx). The
 * person is `?person=`; Sign out forgets what is kept, as signing out does (lib/auth/mutations.ts).
 */
setCurrentOrganization("default");

function Home() {
  const [signedOut, setSignedOut] = useState(false);
  const models = useQuery(modelCatalogueQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const draft = usePickedBotModel(models.data, agents.data);
  return (
    <div className="flex min-h-svh flex-col items-center justify-center bg-background px-4">
      <div
        className="w-full max-w-3xl rounded-2xl border bg-card p-3"
        data-slot="composer"
      >
        <textarea
          aria-label="Message"
          className="h-16 w-full resize-none bg-transparent text-sm outline-none"
          placeholder="Ask anything"
        />
        <div className="flex items-center justify-end gap-2">
          <ModelPicker
            catalogue={models.data}
            connectMore={false}
            onChange={draft.choose}
            value={draft.value}
          />
        </div>
      </div>
      <button
        className="mt-6 text-muted-foreground text-sm underline"
        // As the sign-out mutation does: the page moves on only once the copy is forgotten.
        onClick={() =>
          void forgetPersistedReads().then(() => setSignedOut(true))
        }
        type="button"
      >
        Sign out
      </button>
      {signedOut ? <p role="status">Signed out</p> : null}
    </div>
  );
}

// All models, with Auto off, so the trigger names the model it runs on.
window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all");
const person = new URLSearchParams(location.search).get("person") ?? "sam";
const root = document.getElementById("root");
if (root)
  void restorePersistedReads(queryClient, person).then(() =>
    createRoot(root).render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Home />
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
