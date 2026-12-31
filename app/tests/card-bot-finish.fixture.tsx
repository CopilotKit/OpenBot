import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotLookProvider } from "@/components/agents/bot-look";
import { FinishPickerTrigger } from "@/components/bots/finish-picker";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BOTS, CARD_CALLS } from "./card-bot-finish.calls";
import { readResult } from "./settings-tool-cards-skills.calls";

/**
 * Settings cards that name a Bot, beside each Bot's own orb as its page draws it (the orb colour
 * picker on its setup page), as a page of its own for card-bot-finish-layout.test.tsx to bundle and
 * load in a real browser, in the new design, light and dark.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(agentListQueryOptions().queryKey, BOTS as never);

function Page() {
  return (
    <main className="min-h-screen bg-background p-4 text-foreground">
      <div className="mx-auto flex w-full max-w-[440px] flex-col gap-6">
        <section aria-label="Bots" className="flex flex-wrap gap-4">
          {BOTS.map((bot) => (
            <div
              className="flex flex-col items-center gap-1.5"
              data-page-bot={bot.id}
              key={bot.id}
            >
              <FinishPickerTrigger
                controls={`finish-${bot.id}`}
                expanded={false}
                finish={bot.finish ?? null}
                name={bot.name}
                onToggle={() => {}}
                seed={bot.avatarSeed}
                size={36}
              />
              <span className="max-w-24 truncate text-muted-foreground text-xs">
                {bot.name}
              </span>
            </div>
          ))}
        </section>
        <section aria-label="Conversation" className="flex flex-col gap-4">
          {CARD_CALLS.map((call) => (
            <div data-part={call.id} key={call.id}>
              <SettingsToolCall
                args={JSON.stringify(call.args)}
                name={`mcp__openbot-settings__${call.tool}`}
                result={readResult(call.output)}
              />
            </div>
          ))}
        </section>
      </div>
    </main>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Page }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      {/* OpenBot's own look, where Bots are orbs. */}
      <BotLookProvider value="orb">
        <RouterProvider router={router} />
      </BotLookProvider>
    </QueryClientProvider>,
  );
