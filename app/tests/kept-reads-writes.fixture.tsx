import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { appsQueryOptions } from "@/lib/apps/queries";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { usePickedBotModel } from "@/lib/models/run-model";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { restorePersistedReads } from "@/lib/persisted-reads";
import { queryClient } from "@/query-client";

/**
 * Home's message box with the person's kept lists (the model catalogue, the Bots and the apps) put
 * back and saved as the signed-in gate does (routes/_authed.tsx), beside reads that change all the
 * time, as the app's are: one polled every second, as the Computer's wheel and a running task are,
 * and one written to many times a second, as a Bot's streamed answer is. For
 * kept-reads-writes-browser.test.tsx, which counts what this browser's storage is written.
 */
setCurrentOrganization("default");

/** How often the busy read is asked again: the Computer's wheel is read every second. */
const POLL_MS = 1_000;

function Busy() {
  useQuery({
    queryKey: ["busy", "polled"],
    queryFn: async () => {
      const response = await fetch("/api/v2/organizations/default/busy");
      return (await response.json()) as { at: number };
    },
    refetchInterval: POLL_MS,
  });
  return null;
}

function Home() {
  const models = useQuery(modelCatalogueQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  useQuery(appsQueryOptions());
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
        onClick={() => {
          // A streamed answer: the cache written to fifty times in a second.
          for (let token = 0; token < 50; token++)
            setTimeout(
              () =>
                queryClient.setQueryData(["busy", "streamed"], {
                  text: "word ".repeat(token + 1),
                }),
              token * 20,
            );
        }}
        type="button"
      >
        Stream an answer
      </button>
      <button
        className="mt-2 text-muted-foreground text-sm underline"
        onClick={() =>
          void queryClient.invalidateQueries({
            queryKey: modelCatalogueQueryOptions().queryKey,
          })
        }
        type="button"
      >
        Read the models again
      </button>
      <Busy />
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
