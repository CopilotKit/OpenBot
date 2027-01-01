import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotLookProvider } from "@/components/agents/bot-look";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  ESTIMATE_NOTE,
  PriceBreakdown,
} from "@/components/org-pages/bill-estimate-page";
import {
  BotRunRow,
  RunDays,
  RunsTotal,
} from "@/components/org-pages/run-usage-page";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BOTS } from "./card-bot-finish.calls";
import {
  CALLS,
  ORGANIZATION_RUNS,
  PRICED,
} from "./settings-tool-cards-org-usage.calls";

/**
 * get_run_usage's and get_plan_price's cards at the chat column's width, beside the Usage and
 * Estimate your bill pages' own parts drawn as the pages draw them, for org-usage-cards-layout.test.tsx
 * to load in a real browser, light and dark, in the new design and today's.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(agentListQueryOptions().queryKey, BOTS as never);

const [ruby] = ORGANIZATION_RUNS.byBot;

/** The pages' parts, as the pages draw them (run-usage-page.tsx, bill-estimate-page.tsx). */
function PageParts() {
  return (
    <section aria-label="Pages" className="flex flex-col gap-4" data-page="">
      <div data-page-part="usage">
        <RunsTotal
          days={ORGANIZATION_RUNS.days}
          total={ORGANIZATION_RUNS.total}
        />
        <RunDays perDay={ORGANIZATION_RUNS.perDay} />
        {ruby ? (
          <BotRunRow
            botId={ruby.botId}
            count={ruby.runs}
            finish={ruby.finish}
            name={ruby.name}
            orb={
              <BotOrb
                finish={ruby.finish}
                name={ruby.name}
                seed={ruby.avatarSeed}
                size={22}
              />
            }
            seed={ruby.avatarSeed}
            total={ORGANIZATION_RUNS.total}
          />
        ) : null}
      </div>
      <div data-page-part="estimate">
        <PriceBreakdown price={PRICED.price} />
        <p className="org-estimate-note">{ESTIMATE_NOTE}</p>
      </div>
    </section>
  );
}

function Page() {
  return (
    <main className="min-h-screen bg-background p-4 text-foreground">
      <div className="mx-auto flex w-full max-w-[440px] flex-col gap-6">
        {document.documentElement.hasAttribute("data-redesign") ? (
          <PageParts />
        ) : null}
        <section aria-label="Conversation" className="flex flex-col gap-4">
          {CALLS.map((call) => (
            <div data-part={call.id} key={call.id}>
              <SettingsToolCall
                args={JSON.stringify(call.args)}
                name={`mcp__openbot-settings__${call.tool}`}
                result={call.result}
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
      <BotLookProvider value="orb">
        <RouterProvider router={router} />
      </BotLookProvider>
    </QueryClientProvider>,
  );
