import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotActivity } from "@/components/bot-admin/bot-activity";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import {
  getGetBotRunTraceResponseMock,
  getListBotAuditLogResponseMock,
} from "@/lib/api/generated/bot-admin-audit/bot-admin-audit.msw";
import { getGetBotUsageResponseMock } from "@/lib/api/generated/bot-admin-usage/bot-admin-usage.msw";
import type { AuthenticatedUser } from "@/lib/auth/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  botAuditLogQueryOptions,
  botRunTraceQueryOptions,
} from "@/lib/bot-audit/queries";
import { botUsageQueryOptions } from "@/lib/bot-usage/queries";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { CALLS } from "./settings-tool-cards-bot-audit.calls";

/**
 * Bot Admin's audit log and traces, as a page of their own for bot-admin-audit-layout.test.tsx to
 * bundle and load in a real browser: a Bot's Activity tab with its Audit log for an admin, the same
 * tab with a run's trace open (a step opened to its Input and Output), and `get_bot_audit_log`'s
 * cards at the chat column's width, from the API's own examples.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(botAdminQueryOptions().queryKey, true);
queryClient.setQueryData(currentUserQueryOptions().queryKey, {
  id: "user_maya",
  email: "maya@example.com",
  name: "Maya Chen",
  role: "admin",
  onboarding: null,
} as unknown as AuthenticatedUser);

const USAGE = getGetBotUsageResponseMock();
queryClient.setQueryData(botUsageQueryOptions(USAGE.botId, 30).queryKey, {
  ...USAGE,
  days: 30,
});

const PAGE = getListBotAuditLogResponseMock();
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();
queryClient.setQueryData(botAuditLogQueryOptions(USAGE.botId, "all").queryKey, {
  pages: [
    {
      ...PAGE,
      entries: [
        { ...PAGE.entries[0], at: ago(4) },
        {
          id: "conv_run_77aa",
          kind: "conversation",
          eventType: "bot_conversation.replied",
          at: ago(38),
          actor: {
            type: "person",
            id: "user_77aa",
            name: "Maximilian Alexander Featherstonehaugh-Montgomery",
          },
          runId: "run_77aa",
          conversation: {
            threadId: "thread_77",
            shared: true,
            ownerName: "Omar Haddad",
          },
          details: {},
        },
        {
          id: "conv_run_1b2c",
          kind: "conversation",
          eventType: "bot_conversation.routine_started",
          at: ago(70),
          actor: {
            type: "routine",
            id: "routine_9",
            name: "Morning deal brief",
          },
          runId: "run_1b2c",
          conversation: {
            threadId: "thread_9",
            shared: false,
            ownerName: null,
          },
          details: {},
        },
        { ...PAGE.entries[1], at: ago(26 * 60) },
        {
          id: "5c1e0a9b-0d3f-4e21-8a77-3c8d2f61b001",
          kind: "change",
          eventType: "bot.trace_exported",
          at: ago(27 * 60),
          actor: { type: "person", id: "user_maya", name: "Maya Chen" },
          runId: null,
          conversation: null,
          details: { format: "opentelemetry" },
        },
      ],
    },
  ],
  pageParams: [null],
});

const TRACE = getGetBotRunTraceResponseMock();
queryClient.setQueryData(
  botRunTraceQueryOptions(USAGE.botId, TRACE.runId).queryKey,
  {
    ...TRACE,
    startedAt: ago(4),
    steps: [
      ...TRACE.steps,
      {
        id: "tool_1",
        kind: "tool",
        title: "HubSpot · deals.get",
        at: ago(4),
        offsetMs: 2400,
        durationMs: 800,
        status: "ok",
        model: null,
        tokens: null,
        firstTokenMs: null,
        tool: "hubspot/deals.get",
        toolCallId: "call_1",
        input: { arguments: "hidden" },
        output: { result: "hidden" },
      },
      {
        id: "skill_1",
        kind: "skill",
        title: "load_skill",
        at: ago(4),
        offsetMs: 3300,
        durationMs: 100,
        status: "ok",
        model: null,
        tokens: null,
        firstTokenMs: null,
        tool: "load_skill",
        toolCallId: "call_2",
        input: { arguments: "hidden" },
        output: { result: "hidden" },
      },
      {
        id: "model_2",
        kind: "model",
        title: "claude-sonnet-5-5",
        at: ago(4),
        offsetMs: 4400,
        durationMs: 3200,
        status: "ok",
        model: "claude-sonnet-5-5",
        tokens: {
          input: 4120,
          output: 486,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: null,
        },
        firstTokenMs: 910,
        tool: null,
        toolCallId: null,
        input: { provider: "anthropic", inputTokens: 4120, messages: "hidden" },
        output: { outputTokens: 486, text: "hidden" },
      },
      {
        id: "reply",
        kind: "reply",
        title: "Deal Desk",
        at: ago(4),
        offsetMs: 7600,
        durationMs: null,
        status: "ok",
        model: null,
        tokens: null,
        firstTokenMs: null,
        tool: null,
        toolCallId: null,
        input: {},
        output: { ending: "succeeded", reply: "hidden" },
      },
    ],
  },
);

function Page() {
  return (
    <main className="min-h-screen bg-background p-4 text-foreground">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-12">
        <div data-part="activity">
          <BotActivity botId={USAGE.botId} />
        </div>
        <div data-part="trace">
          <BotActivity botId={USAGE.botId} trace={TRACE.runId} />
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
