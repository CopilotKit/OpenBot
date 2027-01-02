import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { BotActivity } from "@/components/bot-admin/bot-activity";
import { getListBotAuditLogResponseMock } from "@/lib/api/generated/bot-admin-audit/bot-admin-audit.msw";
import { getGetBotUsageMockHandler } from "@/lib/api/generated/bot-admin-usage/bot-admin-usage.msw";
import type { BotRunTrace, BotRunTraceStep } from "@/lib/api/generated/model";
import type { AuthenticatedUser } from "@/lib/auth/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

setDefaultTimeout(15_000);

/**
 * A SUMMARY PREPARED AHEAD IS NAMED FOR WHAT IT IS, NEVER AS THE COMPACTION.
 *
 * A Bot's Activity tab, talking to the API as the spec serves it. A run's trace lists its model
 * calls; the one that prepared the conversation's summary ahead, in the background, says "Summary
 * prepared ahead", the one asked at the conversation's limit says "Compaction", and the rest stay
 * a "Model call". Until this change all three read alike, and a summary prepared ahead, recorded
 * as a compaction, looked like a compaction that ran late.
 */

const BOT = "deal-desk";
const RUN = "run_8f2c";

function modelStep(id: string, purpose: string | null): BotRunTraceStep {
  return {
    id,
    kind: "model",
    title: "claude-sonnet-5-5",
    at: "2026-12-16T12:41:03.200Z",
    offsetMs: 200,
    durationMs: 2_100,
    status: "ok",
    model: "claude-sonnet-5-5",
    tokens: {
      input: 12,
      cacheRead: 7_500,
      cacheWrite: 900,
      output: 80,
      reasoning: null,
    },
    firstTokenMs: 640,
    tool: null,
    toolCallId: null,
    input: { provider: "anthropic", messages: "hidden" },
    output: { text: "hidden" },
    prefixChange: null,
    prefixChangeAt: null,
    purpose,
  };
}

const TRACE: BotRunTrace = {
  runId: RUN,
  botId: BOT,
  botName: "Deal Desk",
  threadId: "thread_19ab",
  startedBy: "person",
  person: { id: "user_omar", name: "Omar Haddad" },
  routine: null,
  shared: false,
  startedAt: "2026-12-16T12:41:03.000Z",
  endedAt: "2026-12-16T12:41:10.600Z",
  durationMs: 7_600,
  ending: "succeeded",
  totals: {
    tokens: 25_476,
    estimatedUsd: 0.04,
    modelCalls: 3,
    toolCalls: 0,
    skills: 0,
    codeRuns: 0,
  },
  steps: [
    modelStep("model-1", "conversation"),
    modelStep("model-2", "prepared_summary"),
    modelStep("model-3", "compaction"),
  ],
  toolSteps: "complete",
  retentionDays: 90,
  conversationRun: {
    number: 1,
    of: 1,
    previousRunId: null,
    nextRunId: null,
  },
};

const server = setupServer(
  getGetBotUsageMockHandler(),
  http.get("*/api/v2/organizations/:organizationId/bots/:botId/audit-log", () =>
    HttpResponse.json(getListBotAuditLogResponseMock()),
  ),
  http.get(
    "*/api/v2/organizations/:organizationId/bots/:botId/runs/:runId/timeline",
    () => HttpResponse.json(TRACE),
  ),
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({ edition: "team", api: ["v2"], botAdmin: true }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  setCurrentOrganization("default");
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  setCurrentOrganization(undefined);
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

test("a summary prepared ahead says so, apart from the compaction and the conversation's own calls", async () => {
  queryClient.setQueryData(currentUserQueryOptions().queryKey, {
    id: "person-admin",
    email: "admin@example.com",
    name: "Maya Chen",
    role: "admin",
    onboarding: null,
  } as unknown as AuthenticatedUser);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BotActivity botId={BOT} days={7} />
    </QueryClientProvider>,
  );
  await userEvent.click(
    await view.findByRole("button", { name: /View trace: Omar Haddad/ }),
  );
  const trace = await view.findByRole("region", { name: "Agent trace" });
  await waitFor(() =>
    expect(trace.querySelectorAll('[data-step="model"]')).toHaveLength(3),
  );
  // Each model call's button names the call and what it was for.
  const named = Array.from(
    trace.querySelectorAll<HTMLElement>('[data-step="model"]'),
  ).map((step) => within(step).getAllByRole("button")[0]?.textContent ?? "");
  const saying = (words: string) => named.map((text) => text.includes(words));
  expect(saying("Model call")).toEqual([true, false, false]);
  expect(saying("Summary prepared ahead")).toEqual([false, true, false]);
  expect(saying("Compaction")).toEqual([false, false, true]);
});
