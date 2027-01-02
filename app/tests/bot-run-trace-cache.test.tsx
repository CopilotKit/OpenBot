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
 * EVERY RUN OF A CONVERSATION HAS ITS TRACE, AND EACH MODEL CALL SHOWS ITS CACHE.
 *
 * A Bot's Activity tab, talking to the API as the spec serves it: the audit log names the run that
 * started a conversation, and its trace names the runs after it (conversationRun). Each model call's
 * card shows its cache read, cache write, input and output, the share read as a bar, and where its
 * prompt changed against the previous call (prefixChange). Next opens the conversation's next run.
 */

const BOT = "deal-desk";
const RUNS = ["run_8f2c", "run_9a41", "run_a7c3"] as const;
const requests: string[] = [];
/** Whether the first run's provider reported its cache write; an OpenAI-shaped answer may leave it out. */
let firstWriteReported = true;

function modelStep(
  id: string,
  tokens: {
    input: number;
    cacheRead: number;
    cacheWrite: number | null;
    output: number;
  },
  prefixChange: string | null,
): BotRunTraceStep {
  return {
    id,
    kind: "model",
    title: "claude-sonnet-5-5",
    at: "2026-12-16T12:41:03.200Z",
    offsetMs: 200,
    durationMs: 2_100,
    status: "ok",
    model: "claude-sonnet-5-5",
    tokens: { ...tokens, reasoning: null },
    firstTokenMs: 640,
    tool: null,
    toolCallId: null,
    input: { provider: "anthropic", messages: "hidden" },
    output: { text: "hidden" },
    prefixChange,
    prefixChangeAt: null,
  };
}

/** The conversation's three runs: the first writes its cache, the second reads it, the third's tools changed. */
function traceOf(index: number): BotRunTrace {
  const steps = [
    modelStep(
      "model-1",
      {
        input: 1_840,
        cacheRead: 0,
        cacheWrite: firstWriteReported ? 6_000 : null,
        output: 212,
      },
      null,
    ),
    modelStep(
      "model-2",
      { input: 4, cacheRead: 7_500, cacheWrite: 2_496, output: 101 },
      "none",
    ),
    modelStep(
      "model-3",
      { input: 12, cacheRead: 0, cacheWrite: 9_000, output: 80 },
      "tools",
    ),
  ];
  return {
    runId: RUNS[index] as string,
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
      tokens: 8_052,
      estimatedUsd: 0.04,
      modelCalls: 1,
      toolCalls: 0,
      skills: 0,
      codeRuns: 0,
    },
    steps: [steps[index] as BotRunTraceStep],
    toolSteps: "complete",
    retentionDays: 90,
    conversationRun: {
      number: index + 1,
      of: 3,
      previousRunId: index > 0 ? (RUNS[index - 1] as string) : null,
      nextRunId: index < 2 ? (RUNS[index + 1] as string) : null,
    },
  };
}

const server = setupServer(
  getGetBotUsageMockHandler(),
  http.get("*/api/v2/organizations/:organizationId/bots/:botId/audit-log", () =>
    HttpResponse.json(getListBotAuditLogResponseMock()),
  ),
  http.get(
    "*/api/v2/organizations/:organizationId/bots/:botId/runs/:runId/timeline",
    ({ params }) => {
      const index = RUNS.indexOf(params.runId as (typeof RUNS)[number]);
      return index < 0
        ? HttpResponse.json({ code: "BOT_RUN_NOT_FOUND" }, { status: 404 })
        : HttpResponse.json(traceOf(index));
    },
  ),
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({ edition: "team", api: ["v2"], botAdmin: true }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${url.pathname}`);
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  setCurrentOrganization("default");
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  requests.length = 0;
  firstWriteReported = true;
});
afterAll(async () => {
  setCurrentOrganization(undefined);
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** The model call's cache card: its four counts, the share read, and where its prompt changed. */
function cacheCard(trace: HTMLElement) {
  const card = trace.querySelector('[data-slot="trace-cache"]') as HTMLElement;
  expect(card).toBeTruthy();
  const figures = within(card)
    .getAllByRole("definition")
    .map((each) => each.textContent);
  const meter = within(card).queryByRole("progressbar");
  return {
    figures,
    readPercent: meter?.getAttribute("aria-valuenow") ?? null,
    prefixChange: card.getAttribute("data-prefix-change"),
  };
}

const TIMELINE = (runId: string) =>
  `GET /api/v2/organizations/default/bots/${BOT}/runs/${runId}/timeline`;

/** Opens the first run's trace from the audit log, as an admin, once its cache card is drawn. */
async function openFirstTrace() {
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
    expect(trace.querySelector('[data-slot="trace-cache"]')).toBeTruthy(),
  );
  return trace;
}

test("a count the provider left out is a dash named Not reported, never a 0", async () => {
  firstWriteReported = false;
  const trace = await openFirstTrace();
  const card = trace.querySelector('[data-slot="trace-cache"]') as HTMLElement;
  const [, write] = within(card).getAllByRole("definition");
  const missing = within(write as HTMLElement).getByRole("img", {
    name: "Not reported",
  });
  expect(missing.textContent).toBe("—");
  expect(cacheCard(trace).figures).toEqual(["0", "—", "1,840", "212"]);
});

test("a trace shows each model call's cache, and Next and Previous reach every run of its conversation", async () => {
  const trace = await openFirstTrace();

  // Run 1: its cache written, nothing earlier to compare with.
  expect(cacheCard(trace)).toEqual({
    figures: ["0", "6,000", "1,840", "212"],
    readPercent: "0",
    prefixChange: "",
  });
  const runs = within(trace).getByRole("navigation", {
    name: "Runs in this conversation",
  });
  const previous = within(runs).getByRole("button", { name: "Previous run" });
  const next = within(runs).getByRole("button", { name: "Next run" });
  expect(previous.hasAttribute("disabled")).toBe(true);

  // Run 2: read back whole, only added to.
  await userEvent.click(next);
  await waitFor(() => expect(requests).toContain(TIMELINE("run_9a41")));
  await waitFor(() =>
    expect(cacheCard(trace)).toEqual({
      figures: ["7,500", "2,496", "4", "101"],
      readPercent: "75",
      prefixChange: "none",
    }),
  );

  // Run 3: the tools changed, so its cache started over; it is the conversation's last.
  await userEvent.click(
    within(trace).getByRole("button", { name: "Next run" }),
  );
  await waitFor(() => expect(cacheCard(trace).prefixChange).toBe("tools"));
  expect(cacheCard(trace).figures).toEqual(["0", "9,000", "12", "80"]);
  expect(
    within(trace)
      .getByRole("button", { name: "Next run" })
      .hasAttribute("disabled"),
  ).toBe(true);

  // And back.
  await userEvent.click(
    within(trace).getByRole("button", { name: "Previous run" }),
  );
  await waitFor(() => expect(cacheCard(trace).prefixChange).toBe("none"));
});
