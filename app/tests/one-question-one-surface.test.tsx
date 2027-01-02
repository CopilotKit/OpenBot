import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotKitCore,
  EventType,
  type RunAgentInput,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MotionGlobalConfig } from "motion/react";
import { Observable } from "rxjs";
import { BotApprovalNotice } from "@/components/approvals/bot-approval-notice";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { DecisionCard } from "@/components/decisions/decision-card";
import { RunPausedCard } from "@/components/decisions/run-paused-card";
import type { HeldInterrupt } from "@/lib/copilot/bot-raised-interrupts";
import { letGoOfClosedWaits } from "@/lib/copilot/closed-bot-waits";
import { ToolPlaceContext } from "@/lib/copilot/tool-place";
import { deploymentKeys } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import {
  answerSurface,
  useWorkDockValue,
  WorkDockProvider,
} from "@/lib/requests/drawn-once";
import { type BotRequest, requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * ONE QUESTION, ONE SURFACE, LIVE AND AFTER A RELOAD, FOR EVERY KIND OF REQUEST.
 *
 * Found by dogfooding with a stock AG-UI Bot: its question was drawn twice, the conversation's notice
 * ("asks before it goes on") above the dock's card, each with live Allow and Don't allow. After a Stop
 * the notice still offered Allow, and after a reload the question stood open again while the server
 * had closed it.
 *
 * Drawn here as a conversation draws them: the real dock (`useRequestDock`), the same dock handed to
 * the transcript (`WorkDockProvider`), and the real transcript surface of each kind the server lists as
 * answered in the conversation: a connected Bot's own interrupt (a stock AG-UI agent, `AbstractAgent`,
 * that knows nothing about OpenBot), a card a built-in Bot drew, and a run paused at its limit. Every
 * control that answers, anywhere on the page, must be inside the dock. OpenBot's own approvals and
 * questions take the same rule in the conversation (`answerSurface` with the dock on), pinned below.
 * Everything under `fetch` is real.
 */
const NativeResponse = globalThis.Response;
const BOT = "ledger";
const HERE = "conv-here";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

let served: Record<string, unknown>[] = [];

const APPROVED = {
  type: "object",
  properties: { approved: { type: "boolean" } },
  required: ["approved"],
};

const WEEKLY: HeldInterrupt = {
  id: "int-weekly",
  reason: "tool_approval",
  message: "May I send the weekly summary to team@example.com?",
  toolCallId: "call-weekly",
  responseSchema: APPROVED,
};

/** A stock AG-UI agent holding its own wait, counting every run it is given. */
class StockAgent extends AbstractAgent {
  inputs: RunAgentInput[] = [];
  constructor() {
    super({ agentId: BOT, threadId: "thread-here" });
    this.pendingInterrupts = [WEEKLY] as typeof this.pendingInterrupts;
    this.messages = [
      {
        id: "m-weekly",
        role: "assistant",
        toolCalls: [
          {
            id: "call-weekly",
            type: "function",
            function: {
              name: "send_weekly_summary",
              arguments: JSON.stringify({ to: "team@example.com" }),
            },
          },
        ],
      },
    ];
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    this.inputs.push(input);
    return new Observable<BaseEvent>((subscriber) => {
      subscriber.next({
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      } as BaseEvent);
      subscriber.next({
        type: EventType.RUN_FINISHED,
        threadId: input.threadId,
        runId: input.runId,
      } as BaseEvent);
      subscriber.complete();
    });
  }
}

let raised = 0;
function request(over: Record<string, unknown> & { id: string }) {
  raised += 1;
  const at = new Date(Date.UTC(2026, 11, 31, 10, raised)).toISOString();
  return {
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT,
    askingBotId: BOT,
    conversationId: HERE,
    askedFor: "sam",
    canAnswer: false,
    answeredIn: "conversation",
    subject: "Include drafts?",
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

const ownApproval = (over: Record<string, unknown> = {}) =>
  request({
    id: "ia",
    kind: "approval",
    subject: "May I send the weekly summary to team@example.com?",
    interruptId: "int-weekly",
    toolCallId: "call-weekly",
    responseSchema: APPROVED,
    source: { kind: "interrupt", id: "thread:run:int-weekly" },
    ...over,
  });

const drawnCard = () =>
  request({
    id: "c",
    subject: "Refund the customer?",
    message: "The customer was charged twice.",
    options: ["Refund", "Decline"],
    toolCallId: "call-c",
    source: { kind: "card", id: "thread:call-c" },
  });

const PAUSED = {
  reason: "step_limit" as const,
  verdict: "progressing" as const,
  steps: 25,
  summary: "Read 40 of the 120 invoices and matched 38 of them.",
};
const pausedRun = () =>
  request({
    id: "rr",
    kind: "run_limit",
    answeredIn: "here",
    canAnswer: true,
    subject: "Keep reading the invoices?",
    allowedChoices: ["keep_going", "stop"],
    toolCallId: "call-r",
    source: { kind: "paused_run", id: "interrupt-rr" },
    pausedRun: {
      id: "0123456789abcdef0123456789abcdef",
      ...PAUSED,
      host: { kind: "conversation", title: null },
    },
  });

/** The server closed the Bot's own wait as stopped: the person's answer to it was stopped. */
const stoppedApproval = () =>
  ownApproval({
    state: "withdrawn",
    receipt: {
      closedAt: "2026-12-31T10:30:00.000Z",
      answeredBy: null,
      via: null,
      version: null,
      reason: "stopped",
      outcome: "unknown",
      message: null,
    },
  });

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // A card's answers fold away once the dock lists it; done at once here, so what is left is what stays.
  MotionGlobalConfig.skipAnimations = true;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === REQUESTS && method === "GET") {
        const open = url.searchParams.get("state") !== "closed";
        const requests = served.filter(
          (one) => (one.state === "open") === open,
        );
        return NativeResponse.json({
          requests,
          counts: { open: requests.length, later: 0 },
          nextCursor: null,
        });
      }
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  MotionGlobalConfig.skipAnimations = false;
  await GlobalRegistrator.unregister();
});

/** A conversation's screen: its dock, and the transcript reading the same dock. */
function Conversation({ agent }: { agent: StockAgent }) {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  const dock = useRequestDock({
    conversationId: channelId,
    botId: BOT,
    botName: "Ledger",
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
  });
  const workDock = useWorkDockValue(dock);
  const copilotkit = new CopilotKitCore({});
  return (
    <WorkDockProvider value={workDock}>
      <section aria-label="Transcript">
        <ToolPlaceContext.Provider
          value={{ toolCallId: "call-c", latest: true, spokeAfter: false }}
        >
          <DecisionCard
            onSubmit={() => undefined}
            options={[
              { value: "Refund", label: "Refund" },
              { value: "Decline", label: "Decline" },
            ]}
            title="Refund the customer?"
          />
        </ToolPlaceContext.Provider>
        <ToolPlaceContext.Provider
          value={{ toolCallId: "call-r", latest: true, spokeAfter: false }}
        >
          <RunPausedCard args={PAUSED} onAnswer={() => undefined} />
        </ToolPlaceContext.Provider>
        <BotApprovalNotice
          agent={agent as never}
          botName="Ledger"
          conversationId={channelId}
          ready
          run={(input) => copilotkit.runAgent({ agent, ...input })}
        />
      </section>
      {dock.dock}
    </WorkDockProvider>
  );
}

function draw(agent: StockAgent) {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  const root = createRootRoute({ component: Outlet });
  const routeTree = root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/channel/$channelId",
      component: () => <Conversation agent={agent} />,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [`/channel/${HERE}`] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** How the Bot's own closed wait is drawn in the conversation: its receipt, once the lists are read. */
async function closedCard(container: HTMLElement): Promise<HTMLElement> {
  let found: HTMLElement | null = null;
  await waitFor(() => {
    found = container.querySelector<HTMLElement>(
      '[data-bot-approval-closed] [data-slot="request-receipt"]',
    );
    expect(found).not.toBeNull();
  });
  return found as unknown as HTMLElement;
}

/** Every control that gives an answer, by its name: enabled buttons and radios. */
function answerControls(root: HTMLElement): string[] {
  return [
    ...within(root).queryAllByRole("button"),
    ...within(root).queryAllByRole("radio"),
  ]
    .filter((control) => !(control as HTMLButtonElement).disabled)
    .map(
      (control) =>
        control.getAttribute("aria-label") ?? control.textContent ?? "",
    );
}

const KINDS: Record<string, () => Record<string, unknown>[]> = {
  "a stock AG-UI Bot's own approval (its interrupt)": () => [ownApproval()],
  "a card a built-in Bot drew": () => [drawnCard()],
  "a run paused at its limit": () => [pausedRun()],
};

for (const [kind, list] of Object.entries(KINDS)) {
  test(`${kind}: only the dock offers its answers`, async () => {
    served = list();
    const view = draw(new StockAgent());
    const dock = await view.findByRole("region", { name: "Pending requests" });
    await act(() => settleReactWork());
    const inDock = answerControls(dock);
    const transcript = view.getByRole("region", { name: "Transcript" });
    const twice = answerControls(transcript).filter((name) =>
      inDock.includes(name),
    );
    expect(inDock.length).toBeGreaterThan(0);
    expect({ kind, answeredOutsideTheDock: twice }).toEqual({
      kind,
      answeredOutsideTheDock: [],
    });
  });
}

test("OpenBot's own approvals and questions: the dock alone answers them while it is on", () => {
  expect(answerSurface({ closed: false, dockInCharge: true })).toBe("dock");
  expect(answerSurface({ closed: false, dockInCharge: false })).toBe("here");
  expect(answerSurface({ closed: true, dockInCharge: true })).toBe("closed");
  expect(answerSurface({ closed: true, dockInCharge: false })).toBe("closed");
});

test("a stock AG-UI Bot's approval: two quick presses of Allow send one answer", async () => {
  served = [ownApproval()];
  const agent = new StockAgent();
  const view = draw(agent);
  const dock = await view.findByRole("region", { name: "Pending requests" });
  const allow = await within(dock).findByRole("button", { name: "Allow" });
  const user = userEvent.setup({ document });
  await Promise.all([user.click(allow), user.click(allow)]);
  await act(() => settleReactWork());
  expect(agent.inputs.map((input) => input.resume)).toEqual([
    [
      {
        interruptId: "int-weekly",
        status: "resolved",
        payload: { approved: true },
      },
    ],
  ]);
});

/*
 * A STOPPED ANSWER IS CLOSED, LIVE AND AFTER A RELOAD. The server closed the Bot's wait as stopped;
 * the agent still holds it (live, after the Stop; after a reload, replayed from the run that asked).
 * Both draw the same: how it closed, with no Allow and no Don't allow anywhere, and the next message
 * lets it go as `cancelled`.
 */
test("a stopped answer to a stock AG-UI Bot's question reads stopped, the same live and after a reload", async () => {
  served = [stoppedApproval()];
  const live = draw(new StockAgent());
  const closedLive = await closedCard(live.container);
  expect(closedLive.getAttribute("data-state")).toBe("withdrawn");
  expect(live.queryByRole("button", { name: "Allow" })).toBeNull();
  expect(live.queryByRole("button", { name: "Don't allow" })).toBeNull();
  const drawnLive = closedLive.outerHTML;
  cleanup();
  queryClient.clear();

  // The reload: a new page, its agent holding the wait again from the replayed run.
  const reloaded = draw(new StockAgent());
  const closedAgain = await closedCard(reloaded.container);
  expect(reloaded.queryByRole("button", { name: "Allow" })).toBeNull();
  expect(reloaded.queryByRole("button", { name: "Don't allow" })).toBeNull();
  expect(closedAgain.outerHTML).toBe(drawnLive);

  expect(
    letGoOfClosedWaits(
      [WEEKLY],
      [stoppedApproval()] as unknown as BotRequest[],
      HERE,
    ),
  ).toEqual([{ interruptId: "int-weekly", status: "cancelled" }]);
  // Never on "not listed": a question asked a moment ago isn't closed.
  expect(letGoOfClosedWaits([WEEKLY], [], HERE)).toEqual([]);
  expect(
    letGoOfClosedWaits(
      [WEEKLY],
      [stoppedApproval()] as unknown as BotRequest[],
      "conv-elsewhere",
    ),
  ).toEqual([]);
});
