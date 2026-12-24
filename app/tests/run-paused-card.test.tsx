import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { forgetAgents } from "@/lib/copilot/kept-agents";
import {
  type PauseVerdict,
  RUN_PAUSED_TOOL,
  type RunPausedArgs,
} from "@/lib/copilot/run-paused";
import { RunPausedTool } from "@/lib/copilot/run-paused-tool";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";

/**
 * A RUN NOBODY WAS WATCHING, PAUSED AT ITS LIMIT, IS ANSWERED FROM ITS CARD.
 *
 * On 11 Dec 2026 a person's computer task ran 384 model steps after they put their phone away, and
 * the same day a sweep was hard-stopped at 100 steps while its person watched. Now the harness pauses
 * the run at its limit and puts one call on it, `openbot_run_paused`, which ends the run as a wait on
 * the person, the way an approval card does. This is the card's half: it draws for each verdict, Keep
 * going and Stop here go back as the call's result in the conversation's next run, a conversation
 * opened later can still answer it, and once answered it stays answered after a reload.
 *
 * The runtime is played at the HTTP boundary as the server streams it; everything above it is the
 * real provider, the real ChannelChat, the real transcript and the card as the app registers it.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const BOT = "paused-bot";
const channel: AgentChannel = {
  id: "paused-channel",
  name: "Weekly report",
  agentIds: [BOT],
  threadId: "paused-thread",
  active: true,
  lastMessageAt: "2026-12-11T10:00:00.000Z",
};

const PERSON: Message = {
  id: "person",
  role: "user",
  content: "Pull together this week's numbers from the dashboard",
};
const CALL_ID = "pause-call";

const PAUSES: Record<PauseVerdict, RunPausedArgs> = {
  progressing: {
    reason: "step_limit",
    verdict: "progressing",
    summary: "Read 6 of the 9 dashboard pages and noted each total.",
    steps: 120,
  },
  found: {
    reason: "cost_limit",
    verdict: "found",
    summary: "Has this week's revenue and sign-ups; churn is still missing.",
    found: "- Revenue: $48,200\n- Sign-ups: 312",
    steps: 96,
    inputTokens: 4_000_000,
  },
  looping: {
    reason: "step_limit",
    verdict: "looping",
    summary: "It kept opening the same page without getting further.",
    repeated: "Clicked Next on the dashboard's last page, 40 times.",
    steps: 120,
  },
};

/** The assistant message the harness puts its call on, as the thread stores it. */
function pausedStep(args: RunPausedArgs): Message {
  return {
    id: "paused",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: CALL_ID,
        type: "function",
        function: { name: RUN_PAUSED_TOOL, arguments: JSON.stringify(args) },
      },
    ],
  };
}

function frames(events: unknown[]) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}

/**
 * The run that pauses, as the server's step loop ends it (toolkit `HeadlessToolsMiddleware`, its
 * `run-pause-agui` test): the guard's call streams, and the run finishes successfully with that call
 * left pending, waiting on whoever answers it.
 */
function pausingRun(
  threadId: string,
  runId: string,
  args: RunPausedArgs,
): unknown[] {
  return [
    { type: "RUN_STARTED", threadId, runId },
    {
      type: "TOOL_CALL_START",
      toolCallId: CALL_ID,
      toolCallName: RUN_PAUSED_TOOL,
      parentMessageId: "paused",
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: CALL_ID,
      delta: JSON.stringify(args),
    },
    { type: "TOOL_CALL_END", toolCallId: CALL_ID },
    {
      type: "RUN_FINISHED",
      threadId,
      runId,
      outcome: { type: "success", pendingToolCallIds: [CALL_ID] },
    },
  ];
}

let originalFetch: typeof fetch;
/** What a conversation opened now replays: the thread's runs, as events. */
let replay: unknown[] = [];
/** The thread's stored messages, as a reload reads them. */
let history: Message[] = [];
/** The person's message streams a run that pauses with these arguments. */
let nextRunPauses: RunPausedArgs | null = null;
let runs: RunAgentInput[] = [];

function respondToRun(input: RunAgentInput): Response {
  runs.push(input);
  const events = nextRunPauses
    ? pausingRun(input.threadId, input.runId, nextRunPauses)
    : [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
      ];
  nextRunPauses = null;
  return new NativeResponse(frames(events), {
    headers: { "content-type": "text/event-stream" },
  });
}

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
      const request = () =>
        input instanceof Request ? input : new Request(url, init);
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      if (url.pathname === botGrantsPath(BOT)) return botGrantsResponse();
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({
          bot: { id: BOT, visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath(BOT))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: true,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      });
      if (approvals) return approvals;
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return new NativeResponse(frames(replay), {
          headers: { "content-type": "text/event-stream" },
        });
      if (url.pathname.endsWith("/run"))
        return respondToRun(RunAgentInputSchema.parse(await request().json()));
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(
          url.pathname,
        )
      )
        return new NativeResponse(null, { status: 204 });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/voice-sessions$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: history });
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
beforeEach(() => {
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  forgetAgents();
  queryClient.clear();
  replay = [];
  history = [];
  nextRunPauses = null;
  runs = [];
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The thread as a conversation opened later finds it: the person's message and the paused run. */
function pausedThread(args: RunPausedArgs, answer?: unknown) {
  const stored: Message[] = [PERSON, pausedStep(args)];
  const runInput = { threadId: channel.threadId, runId: "run-1" };
  replay = [
    {
      type: "RUN_STARTED",
      ...runInput,
      input: { ...runInput, messages: [PERSON] },
    },
    ...pausingRun(channel.threadId, "run-1", args).slice(1, -1),
    { type: "MESSAGES_SNAPSHOT", messages: stored },
    { type: "RUN_FINISHED", ...runInput },
  ];
  if (answer !== undefined) {
    // The answer, as the server carried the turn on with it: the call's result, then the Bot's words.
    const result: Message = {
      id: "pause-answer",
      role: "tool",
      toolCallId: CALL_ID,
      content: JSON.stringify(answer),
    };
    const words: Message = {
      id: "after",
      role: "assistant",
      content: "Here is what I have so far.",
    };
    stored.push(result, words);
    const second = { threadId: channel.threadId, runId: "run-2" };
    replay.push(
      {
        type: "RUN_STARTED",
        ...second,
        input: { ...second, messages: [result] },
      },
      { type: "MESSAGES_SNAPSHOT", messages: stored },
      { type: "RUN_FINISHED", ...second },
    );
  }
  history = stored;
}

function conversation() {
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-12-11T10:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <RunPausedTool />
        <ChannelChat channel={channel} runtimeAgentId={BOT} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

const card = (view: ReturnType<typeof render>) =>
  view.container.querySelector<HTMLElement>('[data-slot="run-paused-card"]');

/** The answer the run after the card carries: the call's result, as the server reads it. */
function sentAnswer(input: RunAgentInput | undefined) {
  const result = input?.messages.find(
    (message) => message.role === "tool" && message.toolCallId === CALL_ID,
  );
  return result && typeof result.content === "string"
    ? JSON.parse(result.content)
    : undefined;
}

for (const verdict of ["progressing", "found", "looping"] as const)
  test(`a conversation opened on a paused run draws the ${verdict} card, waiting on the person`, async () => {
    pausedThread(PAUSES[verdict]);
    const view = conversation();
    await waitFor(() => expect(card(view)).not.toBeNull(), { timeout: 5_000 });
    const drawn = card(view) as HTMLElement;
    expect(drawn.dataset.verdict).toBe(verdict);
    expect(drawn.dataset.answered).toBeUndefined();
    const inCard = within(drawn);
    // Both answers, as rows, and the one button that sends the picked one, live: it can answer now.
    expect(inCard.getByRole("radio", { name: "Keep going" })).toBeTruthy();
    expect(inCard.getByRole("radio", { name: "Stop here" })).toBeTruthy();
    await waitFor(() =>
      expect(
        inCard
          .getAllByRole("button")
          .some(
            (button) =>
              !button.hasAttribute("disabled") &&
              ["Keep going", "Stop here"].includes(button.textContent ?? ""),
          ),
      ).toBe(true),
    );
    // What the check found is there to read, for the verdict that has it.
    if (verdict === "found")
      expect(
        inCard.getByRole("region", { name: "What it found" }),
      ).toBeTruthy();
    // Nothing is sent until the person answers.
    expect(runs).toHaveLength(0);
  });

test("a run that pauses while the person watches is answered Stop here from its card", async () => {
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  nextRunPauses = PAUSES.progressing;
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "Pull together this week's numbers",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(card(view)).not.toBeNull(), { timeout: 5_000 });
  const inCard = within(card(view) as HTMLElement);
  // The Bot is never offered the call: only OpenBot pauses a run.
  expect(runs[0]?.tools.map((tool) => tool.name)).not.toContain(
    RUN_PAUSED_TOOL,
  );

  await user.click(inCard.getByRole("radio", { name: "Stop here" }));
  await user.click(
    await waitFor(() => {
      const button = inCard.getByRole("button", { name: "Stop here" });
      expect(button.hasAttribute("disabled")).toBe(false);
      return button;
    }),
  );

  // The answer is the call's result, in the conversation's next run.
  await waitFor(() => expect(runs).toHaveLength(2));
  expect(sentAnswer(runs[1])).toEqual({ choice: "stop" });
  await waitFor(() => expect(card(view)?.dataset.answered).toBe("stop"));
  expect(inCard.queryByRole("button", { name: "Stop here" })).toBeNull();
});

test("a paused run found when the conversation is opened later is answered Keep going from its card", async () => {
  pausedThread(PAUSES.found);
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await waitFor(() => expect(card(view)).not.toBeNull(), { timeout: 5_000 });
  const inCard = within(card(view) as HTMLElement);

  await user.click(inCard.getByRole("radio", { name: "Keep going" }));
  await user.click(
    await waitFor(() => {
      const button = inCard.getByRole("button", { name: "Keep going" });
      expect(button.hasAttribute("disabled")).toBe(false);
      return button;
    }),
  );

  await waitFor(() => expect(runs).toHaveLength(1));
  expect(sentAnswer(runs[0])).toEqual({ choice: "keep_going" });
  await waitFor(() => expect(card(view)?.dataset.answered).toBe("keep_going"));
});

for (const choice of ["keep_going", "stop"] as const)
  test(`a run answered ${choice} stays answered when the conversation is opened again, wherever it was answered`, async () => {
    // Answered here or in Slack, Teams or Tasks alike: the thread holds the call's result.
    pausedThread(PAUSES.looping, { choice });
    const view = conversation();
    await waitFor(() => expect(card(view)?.dataset.answered).toBe(choice), {
      timeout: 5_000,
    });
    const inCard = within(card(view) as HTMLElement);
    expect(inCard.queryByRole("radio")).toBeNull();
    expect(inCard.queryByRole("button", { name: "Keep going" })).toBeNull();
    expect(inCard.queryByRole("button", { name: "Stop here" })).toBeNull();
    // Nothing is asked or sent again.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(runs).toHaveLength(0);
  });
