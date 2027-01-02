import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotKitCore,
  EventType,
  type RunAgentInput,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { interruptChoices } from "@openbot/shared/interrupt-choices";
import {
  INTERRUPT_VERSIONS_PROP,
  interruptVersion,
} from "@openbot/shared/interrupt-version";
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
import { Observable } from "rxjs";
import { BotApprovalNotice } from "@/components/approvals/bot-approval-notice";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import type { BotRequest } from "@/lib/api/generated/model";
import type {
  HeldInterrupt,
  InterruptRunInput,
} from "@/lib/copilot/bot-raised-interrupts";
import { deploymentKeys } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A STOCK AG-UI BOT'S QUESTION OFFERS THE ANSWERS ITS SCHEMA LISTS, AS A BUILT-IN BOT'S DOES.
 *
 * Found on staging (2 Jan 2027): a stock AG-UI Bot paused its run asking "Which venue should I book?"
 * with the venues as an enum in its interrupt's `responseSchema`. The dock offered only "Write a
 * reply" and "Later", and the conversation's card said the Bot waited "for an answer this app can't
 * give". The same question from a built-in Bot offers one answer per venue. AG-UI's `responseSchema`
 * is the schema of the `resume.payload`, and the client draws its answers from it
 * (docs.ag-ui.com, concepts/interrupts).
 *
 * Real: the conversation's card (`BotApprovalNotice`), the dock (`useRequestDock`) with its cards, the
 * SDK's core that starts the run (`copilotkit.runAgent`, as channel-chat.tsx answers a Bot's wait) and
 * the AG-UI agent, which checks that the run addresses every wait it holds and records the
 * `RunAgentInput` the server is sent. Only `fetch` is a stand-in, serving the request as the API shapes
 * it (`BotRequest`, with the options the server fills from the same rule).
 */
const NativeResponse = globalThis.Response;
const BOT = "stock";
const HERE = "conv-venue";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

/** What the stock agent asks: an object answer whose one field is the venue, from a list. */
const VENUE_SCHEMA = {
  type: "object",
  properties: {
    venue: { type: "string", enum: ["Lisbon", "Porto", "Madrid"] },
  },
  required: ["venue"],
};
const QUESTION =
  "Which venue should I book for the offsite?\n\n- Lisbon: river view, 40 seats\n- Porto: old town, 30 seats\n- Madrid: near the airport, 50 seats";

const venueQuestion = (): HeldInterrupt => ({
  id: "int-venue",
  reason: "input_required",
  message: QUESTION,
  toolCallId: "call-venue",
  responseSchema: VENUE_SCHEMA,
});

/** A stock AG-UI agent holding its own wait, recording each run's input. */
class Held extends AbstractAgent {
  inputs: RunAgentInput[] = [];
  constructor(interrupts: HeldInterrupt[]) {
    super({ agentId: BOT, threadId: "thread-venue" });
    this.pendingInterrupts = interrupts as typeof this.pendingInterrupts;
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

/** The request the server lists for the stock agent's question, in the API's shape. */
function venueRequest(): BotRequest {
  const at = "2027-01-02T10:00:00.000Z";
  return {
    id: "rq-venue",
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT,
    askingBotId: BOT,
    conversationId: HERE,
    askedFor: "sam",
    canAnswer: false,
    answeredIn: "conversation",
    subject: QUESTION,
    message: null,
    options: (interruptChoices(VENUE_SCHEMA) ?? []).map(
      (choice) => choice.label,
    ),
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: "int-venue",
    toolCallId: "call-venue",
    responseSchema: VENUE_SCHEMA,
    source: { kind: "interrupt", id: "thread-venue:run-1:int-venue" },
    job: null,
    later: null,
    receipt: null,
  };
}

let served: BotRequest[] = [];
let writes: { method: string; path: string }[] = [];
let said: string[] = [];
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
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
      if (url.pathname === REQUESTS && method === "GET")
        return NativeResponse.json({
          requests: served,
          counts: { open: served.length, later: 0 },
          nextCursor: null,
        });
      if (url.pathname.startsWith(REQUESTS)) {
        writes.push({ method, path: url.pathname });
        return problem(404, "Not here.");
      }
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  served = [];
  writes = [];
  said = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** How channel-chat.tsx starts the run that answers a Bot's wait: the SDK's core, with its agent. */
function runOf(agent: Held) {
  const copilotkit = new CopilotKitCore({});
  return (input: InterruptRunInput) => copilotkit.runAgent({ agent, ...input });
}

/** A conversation's screen with a stock Bot's wait: its card in the transcript, and the dock. */
function drawConversation(agent: Held) {
  const run = runOf(agent);
  function Conversation() {
    const { channelId } = useParams({ strict: false }) as {
      channelId: string;
    };
    const dock = useRequestDock({
      conversationId: channelId,
      botId: BOT,
      botName: "Stock AGUI",
      savedFinishOf: () => null,
      active: true,
      onReplyMessage: async (_request, text) => {
        said.push(text);
      },
    });
    return (
      <div>
        <BotApprovalNotice
          agent={agent as never}
          botName="Stock AGUI"
          ready
          run={run}
        />
        {dock.dock}
        {dock.reply ? <p data-testid="reply">{dock.reply.label}</p> : null}
      </div>
    );
  }
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: Conversation,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/channel/${HERE}`] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

test("the dock offers one answer per venue and a reply, and the one picked resumes the stock agent with it", async () => {
  served = [venueRequest()];
  const shown = venueQuestion();
  const agent = new Held([shown]);
  const view = drawConversation(agent);
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await within(dock).findByRole("button", { name: "Porto" });
  expect(
    within(dock)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent)
      .filter((name) => name !== "Later" && !name?.startsWith("Minimize")),
  ).toEqual(["Lisbon", "Porto", "Madrid", "Write a reply"]);

  await userEvent
    .setup({ document })
    .click(within(dock).getByRole("button", { name: "Porto" }));
  await waitFor(() => expect(agent.inputs.length).toBe(1));
  const input = agent.inputs[0] as RunAgentInput;
  // The payload itself, as the schema shapes it, at the version the card showed.
  expect(input.resume).toEqual([
    {
      interruptId: "int-venue",
      status: "resolved",
      payload: { venue: "Porto" },
    },
  ]);
  expect(
    (input.forwardedProps as Record<string, unknown>)[INTERRUPT_VERSIONS_PROP],
  ).toEqual({ "int-venue": interruptVersion(shown) });
  // Nothing goes to the server by id: a Bot's own wait is answered by its thread's next run.
  expect(writes).toEqual([]);
});

test("a reply to it in words goes as the conversation's next message", async () => {
  served = [venueRequest()];
  const agent = new Held([venueQuestion()]);
  const view = drawConversation(agent);
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await userEvent
    .setup({ document })
    .click(await within(dock).findByRole("button", { name: "Write a reply" }));
  expect(await view.findByTestId("reply")).toBeTruthy();
  expect(agent.inputs).toEqual([]);
});

test("with no dock listing it, the conversation's card offers the answers itself and sends the one picked", async () => {
  const agent = new Held([venueQuestion()]);
  const view = render(
    <BotApprovalNotice
      agent={agent as never}
      botName="Stock AGUI"
      ready
      run={runOf(agent)}
    />,
  );
  const answers = view.getByRole("group", {
    name: /Which venue should I book/,
  });
  expect(
    within(answers)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Lisbon", "Porto", "Madrid"]);
  expect(
    view.queryByRole("button", { name: "Continue without it" }),
  ).toBeNull();
  await userEvent
    .setup({ document })
    .click(within(answers).getByRole("button", { name: "Madrid" }));
  await waitFor(() => expect(agent.inputs.length).toBe(1));
  expect((agent.inputs[0] as RunAgentInput).resume).toEqual([
    {
      interruptId: "int-venue",
      status: "resolved",
      payload: { venue: "Madrid" },
    },
  ]);
  await act(() => settleReactWork());
});

test("two questions in one step are sent together, once each has its answer", async () => {
  const size: HeldInterrupt = {
    id: "int-size",
    reason: "input_required",
    message: "How many rooms?",
    responseSchema: {
      oneOf: [
        { const: 1, title: "One room" },
        { const: 2, title: "Two rooms" },
      ],
    },
  };
  const agent = new Held([venueQuestion(), size]);
  const view = render(
    <BotApprovalNotice
      agent={agent as never}
      botName="Stock AGUI"
      ready
      run={runOf(agent)}
    />,
  );
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Lisbon" }));
  await act(() => settleReactWork());
  expect(agent.inputs).toEqual([]);
  expect(
    view.getByRole("button", { name: "Lisbon" }).getAttribute("aria-pressed"),
  ).toBe("true");
  await user.click(view.getByRole("button", { name: "Two rooms" }));
  await waitFor(() => expect(agent.inputs.length).toBe(1));
  expect((agent.inputs[0] as RunAgentInput).resume).toEqual([
    {
      interruptId: "int-venue",
      status: "resolved",
      payload: { venue: "Lisbon" },
    },
    { interruptId: "int-size", status: "resolved", payload: 2 },
  ]);
});

/*
 * The one rule (shared/interrupt-choices.ts), on the shapes AG-UI Bots send: an enum on the answer, a
 * oneOf of titled consts, either as an object's one field; and what it must leave alone.
 */
test("the rule reads the answers a schema lists, and nothing else", () => {
  expect(
    interruptChoices({ type: "string", enum: ["Lisbon", "Porto"] }),
  ).toEqual([
    { label: "Lisbon", payload: "Lisbon" },
    { label: "Porto", payload: "Porto" },
  ]);
  expect(interruptChoices({ type: "number", enum: [30, 40] })).toEqual([
    { label: "30", payload: 30 },
    { label: "40", payload: 40 },
  ]);
  expect(
    interruptChoices({
      anyOf: [
        { const: "lis", title: "Lisbon" },
        { const: "opo", title: "Porto" },
      ],
    }),
  ).toEqual([
    { label: "Lisbon", payload: "lis" },
    { label: "Porto", payload: "opo" },
  ]);
  expect(interruptChoices(VENUE_SCHEMA)?.map((one) => one.payload)).toEqual([
    { venue: "Lisbon" },
    { venue: "Porto" },
    { venue: "Madrid" },
  ]);
  // Yes or no, free text, a form of several fields, an array of picks, an empty or doubled list: none.
  for (const schema of [
    {
      type: "object",
      properties: { approved: { type: "boolean" } },
      required: ["approved"],
    },
    { type: "string" },
    {
      type: "object",
      properties: {
        venue: { enum: ["Lisbon"] },
        seats: { type: "number" },
      },
    },
    { type: "array", items: { enum: ["Lisbon", "Porto"] } },
    { enum: [] },
    { enum: ["Lisbon", "Lisbon"] },
    { enum: [true, false] },
    null,
  ])
    expect(interruptChoices(schema)).toBeNull();
});
