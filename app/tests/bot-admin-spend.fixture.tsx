import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Fragment } from "react";
import { createRoot } from "react-dom/client";
import {
  BotSpendLimitForm,
  BotSpendRow,
} from "@/components/bot-admin/bot-spend";
import { PageRows, PageSection } from "@/components/layout/page-parts";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import { Separator } from "@/components/ui/separator";
import { getGetBotSpendLimitResponseMock } from "@/lib/api/generated/bot-admin-spend-limit/bot-admin-spend-limit.msw";
import type { BotSpendLimit } from "@/lib/api/generated/model";
import { botSpendQueryOptions } from "@/lib/bot-spend/queries";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { CALLS } from "./settings-tool-cards-bot-spend.calls";

/**
 * A Bot's spend limit, as a page of its own for bot-admin-spend-layout.test.tsx to bundle and load in
 * a real browser: the Overview's "Spend this month" row under, near (amber) and at the limit (red),
 * an admin's limit form, and `manage_bot_spend_limit`'s cards at the chat column's width.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(botAdminQueryOptions().queryKey, true);

const MONTH = {
  ...getGetBotSpendLimitResponseMock(),
  periodStart: "2026-12-01T00:00:00.000Z",
  resetsAt: "2027-01-01T00:00:00.000Z",
  warnAt: 0.85,
  unpricedRequests: 0,
  changed: null,
};
const BOTS: BotSpendLimit[] = [
  {
    ...MONTH,
    botId: "under",
    monthlyLimitUsd: 150,
    spentUsd: 51.07,
    state: "under",
    canChange: true,
  },
  {
    ...MONTH,
    botId: "near",
    monthlyLimitUsd: 50,
    spentUsd: 44.2,
    state: "near",
    canChange: true,
  },
  {
    ...MONTH,
    botId: "reached",
    monthlyLimitUsd: 50,
    spentUsd: 51.07,
    state: "reached",
    canChange: false,
  },
  {
    ...MONTH,
    botId: "none",
    monthlyLimitUsd: null,
    spentUsd: 1234.5,
    state: "none",
    canChange: false,
  },
];
for (const bot of BOTS)
  queryClient.setQueryData(botSpendQueryOptions(bot.botId).queryKey, bot);

function Page() {
  return (
    <main className="min-h-screen bg-background p-4 text-foreground">
      <div className="mx-auto flex w-full max-w-3xl flex-col">
        <PageSection title="Overview">
          <div data-part="overview">
            <PageRows>
              {BOTS.map((bot, index) => (
                <Fragment key={bot.botId}>
                  {index > 0 ? <Separator /> : null}
                  <BotSpendRow
                    botId={bot.botId}
                    render={<a href={`#${bot.botId}`} />}
                  />
                </Fragment>
              ))}
            </PageRows>
          </div>
        </PageSection>
        <PageSection title="Monthly spend limit">
          <div className="mt-2" data-part="form">
            <BotSpendLimitForm botId="near" />
          </div>
        </PageSection>
        <section
          aria-label="Conversation"
          className="mt-12 flex w-full flex-col gap-4"
        >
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
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
