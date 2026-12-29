import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotActivity } from "@/components/bot-admin/bot-activity";
import { BotAdminHomeStats } from "@/components/bot-admin/home-stats";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import {
  getGetBotUsageResponseMock,
  getGetOrganizationBotUsageResponseMock,
} from "@/lib/api/generated/bot-admin-usage/bot-admin-usage.msw";
import {
  botUsageQueryOptions,
  organizationBotUsageQueryOptions,
} from "@/lib/bot-usage/queries";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { CALLS } from "./settings-tool-cards-bot-usage.calls";

/**
 * Bot Admin's usage, as a page of its own for bot-admin-usage-layout.test.tsx to bundle and load in
 * a real browser: a Bot's Activity tab and Bot Admin home's stats at a screen's width, from the API's
 * own examples, and `get_bot_usage`'s cards (one Bot, every Bot, refused) at the chat column's.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});

const BOT = getGetBotUsageResponseMock();
// A month of days, so the bars read as the tab reads them by default.
const MONTH = Array.from({ length: 30 }, (_, index) => {
  const date = new Date(Date.UTC(2026, 10, 17 + index))
    .toISOString()
    .slice(0, 10);
  const weekend = index % 7 === 5 || index % 7 === 6;
  return {
    date,
    conversations: weekend ? 2 + (index % 3) : 9 + ((index * 7) % 11),
  };
});
queryClient.setQueryData(botUsageQueryOptions(BOT.botId, 30).queryKey, {
  ...BOT,
  days: 30,
  from: MONTH[0]?.date ?? BOT.from,
  conversations: { value: 268, previous: 227 },
  perDay: MONTH,
  mostActive: [
    ...BOT.mostActive,
    { personId: "user_3c1d", name: "Katherine Johnson", conversations: 7 },
    {
      personId: "user_77aa",
      name: "Maximilian Alexander Featherstonehaugh-Montgomery",
      conversations: 4,
    },
    { personId: "user_0b2e", name: "Alan Turing", conversations: 2 },
  ],
});
// The server offers Bot Admin here.
queryClient.setQueryData(botAdminQueryOptions().queryKey, true);
queryClient.setQueryData(
  organizationBotUsageQueryOptions(30).queryKey,
  getGetOrganizationBotUsageResponseMock(),
);

function Page() {
  return (
    <main className="min-h-screen bg-background p-4 text-foreground">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-12">
        <div data-part="home-stats">
          <BotAdminHomeStats />
        </div>
        <div data-part="activity">
          <BotActivity botId={BOT.botId} />
        </div>
        <section
          aria-label="Conversation"
          className="flex w-full max-w-3xl flex-col gap-4"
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
