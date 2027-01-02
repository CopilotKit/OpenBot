import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { ComputerPanelControl } from "@/components/computer/panel-control";
import type {
  Bot,
  ComputerControl,
  ComputerStatus,
} from "@/lib/api/generated/model";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { computerKeys } from "@/lib/computers/queries";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";

/**
 * STOP STAYS REACHABLE WHILE THE COMPUTER PANEL COVERS THE MESSAGE BOX.
 *
 * Seen on 1.5 at 390 wide: the Computer panel filled the screen, the message box and its Stop under it, and the
 * panel offered "In use" and Take control only. Nobody watching the Bot's computer could stop the run without closing
 * the panel first.
 *
 * Drawn for real at a phone's width: the conversation and the CopilotKit core, and the panel's block for the same
 * Bot's computer, against a runtime that streams a run and keeps it going until it is stopped, as the real one does,
 * and a server stand-in that answers the computer's routes. Stop in the panel is the box's own Stop: it reaches the
 * runtime's stop route for the conversation's thread (the server's one person's Stop), the run ends, Stop goes, and
 * the panel reads Ready. For the built-in Bot and a Bot connected over plain AG-UI alike.
 */

const NativeResponse = globalThis.Response;
const encoder = new TextEncoder();
const frame = (event: unknown) =>
  encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

type Case = { label: string; bot: string; record: Partial<Bot> };
const CASES: Case[] = [
  {
    label: "the built-in Bot",
    bot: "panel-stop-builtin",
    record: { builtIn: true, endpoint: null, runsOnOpenBotModel: true },
  },
  {
    label: "a Bot connected over plain AG-UI",
    bot: "panel-stop-agui",
    record: {
      builtIn: false,
      endpoint: "https://agent.example.test/agui",
      runsOnOpenBotModel: false,
    },
  },
];

let bot = CASES[0]?.bot ?? "";
const channelOf = (id: string): AgentChannel => ({
  id: `${id}-channel`,
  name: "Panel stop",
  agentIds: [id],
  threadId: `${id}-thread`,
  active: true,
  lastMessageAt: "2027-01-02T00:00:00.000Z",
});

let record: Partial<Bot> = {};
let runs: RunAgentInput[] = [];
/** The stops the runtime was asked for, by address. */
let stops: string[] = [];
/** What was asked of the computer's wheel, by method and address. */
let wheel: string[] = [];
/** The run going now, while its stream is open. */
let going: {
  input: RunAgentInput;
  stream: ReadableStreamDefaultController<Uint8Array>;
} | null = null;
let holder: "bot" | "human" = "bot";
/** A take's request is open on the computer. */
let asked = false;
let originalFetch: typeof fetch;

function controlState(): ComputerControl {
  return {
    holder,
    since: "2027-01-02T00:00:00.000Z",
    requested: false,
    transitioning: false,
    resumeSnapshotRequired: false,
    recoveryRequired: false,
    // A take is a request, then the take of it by id (lib/computers/control.ts): the request stands between.
    ...(holder === "human" || asked
      ? {
          request: {
            id: "take-1",
            status: holder === "human" ? "taken" : "waiting",
            reason: "",
            source: "manual",
          },
        }
      : {}),
  } as ComputerControl;
}

/** The computer as the server says it stands: in use while the run is going, idle once it is over. */
function computerStatus(): ComputerStatus {
  return {
    botId: bot,
    state: "ready",
    activity: going
      ? {
          state: "working",
          since: "2027-01-02T00:00:00.000Z",
          conversation: null,
        }
      : { state: "idle", since: null, conversation: null },
  };
}

/** A run that streams its start and goes on until it is stopped. */
function run(input: RunAgentInput): Response {
  runs.push(input);
  return new NativeResponse(
    new ReadableStream<Uint8Array>({
      start(stream) {
        going = { input, stream };
        stream.enqueue(
          frame({
            type: "RUN_STARTED",
            threadId: input.threadId,
            runId: input.runId,
          }),
        );
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** The runtime's stop: the run going on the thread ends, stopped, as the real runtime answers it. */
function stop(path: string): Response {
  stops.push(path);
  const stopped = going;
  going = null;
  if (stopped) {
    try {
      stopped.stream.enqueue(
        frame({
          type: "RUN_ERROR",
          message: "Run stopped by user",
          code: "STOPPED",
        }),
      );
      stopped.stream.close();
    } catch {
      // The page let go of it already.
    }
  }
  return NativeResponse.json({
    stopped: true,
    runId: stopped?.input.runId,
    interrupt: {
      type: "RUN_ERROR",
      message: "Run stopped by user",
      code: "STOPPED",
    },
  });
}

beforeAll(() => {
  // A phone: the panel opens over the page, the message box under it.
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 390,
    height: 844,
  });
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
      const request = () =>
        input instanceof Request ? input : new Request(url, init);
      const channel = channelOf(bot);
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [bot]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return new NativeResponse("", {
          headers: { "content-type": "text/event-stream" },
        });
      if (url.pathname.endsWith("/run"))
        return run(RunAgentInputSchema.parse(await request().json()));
      if (/\/agent\/[^/]+\/stop\//.test(url.pathname))
        return stop(url.pathname);
      const computer = `/api/v2/organizations/default/computers/${bot}`;
      if (url.pathname.startsWith(`${computer}/control`)) {
        if (method !== "GET") wheel.push(`${method} ${url.pathname}`);
        if (url.pathname.endsWith("/control/request")) asked = true;
        if (url.pathname.endsWith("/control/take")) holder = "human";
        if (url.pathname.endsWith("/control/release")) holder = "bot";
        return NativeResponse.json(controlState());
      }
      if (url.pathname === computer)
        return NativeResponse.json(computerStatus());
      if (url.pathname === ME_PATH)
        return meResponse({ user: { id: "ada", name: "Ada" } });
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      if (url.pathname === botGrantsPath(bot)) return botGrantsResponse();
      if (url.pathname === botPath(bot))
        return NativeResponse.json({
          bot: { id: bot, visibility: "public", canManage: true, ...record },
        });
      if (url.pathname === botComponentsPath(bot))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      const thread = url.pathname.match(/\/threads\/([^/]+)\/messages$/);
      if (thread)
        return NativeResponse.json({
          messages: going?.input.messages ?? runs.at(-1)?.messages ?? [],
        });
      if (
        url.pathname ===
        `/api/v2/organizations/default/conversations/${channel.id}/run-status`
      )
        return NativeResponse.json({ runId: going?.input.runId ?? null });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(activity|signal-busy)$/.test(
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
      return NativeResponse.json({ error: "Not here." }, { status: 404 });
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
beforeEach(() => queryClient.clear());
afterEach(() => {
  cleanup();
  queryClient.clear();
  try {
    going?.stream.close();
  } catch {
    // Closed already.
  }
  going = null;
  runs = [];
  stops = [];
  wheel = [];
  holder = "bot";
  asked = false;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The conversation, and the Computer panel's block for its Bot's computer, over it as on a phone. */
function open(which: Case) {
  bot = which.bot;
  record = which.record;
  const channel = channelOf(which.bot);
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2027-01-02T00:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat
          channel={channel}
          key={channel.id}
          runtimeAgentId={which.bot}
        />
        <section aria-label="Computer sidebar">
          <ComputerPanelControl botId={which.bot} name="Sam" />
        </section>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return {
    view,
    panel: () => within(view.getByRole("region", { name: "Computer sidebar" })),
  };
}

/**
 * A control that takes a press now: drawn within a second of Send's press, it waits that second out first
 * (shared/swap-press.ts), as it does for a person.
 */
function ready(button: HTMLElement): HTMLElement {
  // As ./stop-when-ready.ts reads it, inside the lookup that finds the control.
  expect({
    disabled: button.hasAttribute("disabled"),
    ariaDisabled: button.getAttribute("aria-disabled") === "true",
  }).toEqual({ disabled: false, ariaDisabled: false });
  return button;
}

async function sendAndRun(view: ReturnType<typeof open>["view"]) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, "Count to a million on your computer");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(going).not.toBeNull(), { timeout: 8000 });
  // The server says the computer is in use, as its pushed hint does once the run takes a step on it.
  await act(() =>
    queryClient.invalidateQueries({ queryKey: computerKeys.status(bot) }),
  );
}

for (const which of CASES) {
  describe(which.label, () => {
    test("with the panel over the box, Stop is offered in the panel; it is the box's Stop, the run ends, and the panel reads Ready", async () => {
      const { view, panel } = open(which);
      await sendAndRun(view);
      const stopHere = await waitFor(
        () => {
          // The computer is in use, with Take control, and Stop beside it.
          expect(
            panel().getByRole("status", { name: "Computer state" }).textContent,
          ).toContain("In use");
          expect(
            panel().getByRole("button", { name: "Take control" }),
          ).toBeTruthy();
          return ready(panel().getByRole("button", { name: "Stop the Bot" }));
        },
        { timeout: 8000 },
      );

      fireEvent.click(stopHere);
      // The one Stop: the runtime's stop route for this conversation's thread, as the box's Stop goes.
      await waitFor(() =>
        expect(stops).toEqual([
          expect.stringMatching(
            new RegExp(`/agent/${which.bot}/stop/${which.bot}-thread$`),
          ),
        ]),
      );
      // The run ended: Stop goes from the panel and the box alike.
      await waitFor(
        () => {
          expect(
            panel().queryByRole("button", { name: "Stop the Bot" }),
          ).toBeNull();
          expect(
            view.queryAllByRole("button", { name: "Stop the Bot" }),
          ).toEqual([]);
        },
        { timeout: 8000 },
      );
      // The server says the computer is idle, as its pushed hint does at the run's end: the panel reads Ready.
      await act(() =>
        queryClient.invalidateQueries({ queryKey: computerKeys.status(bot) }),
      );
      await waitFor(() =>
        expect(
          panel().getByRole("status", { name: "Computer state" }).textContent,
        ).toContain("Ready"),
      );
      // Nothing was taken on the way.
      expect(wheel).toEqual([]);
    });

    test("a double click from Stop onto Take control does only the Stop", async () => {
      const { view, panel } = open(which);
      await sendAndRun(view);
      const [stopHere, take] = await waitFor(
        () => [
          ready(panel().getByRole("button", { name: "Stop the Bot" })),
          ready(panel().getByRole("button", { name: "Take control" })),
        ],
        { timeout: 8000 },
      );
      fireEvent.click(stopHere, { detail: 1 });
      // The second click of the double click (its detail counts 2), once the page has drawn the first.
      await act(async () => {});
      fireEvent.click(take, { detail: 2 });
      await waitFor(() => expect(stops).toHaveLength(1));
      await act(async () => {});
      expect(wheel).toEqual([]);
    });

    test("a double click from Take control onto Stop does only the take", async () => {
      const { view, panel } = open(which);
      await sendAndRun(view);
      const take = await waitFor(
        () => {
          ready(panel().getByRole("button", { name: "Stop the Bot" }));
          return ready(panel().getByRole("button", { name: "Take control" }));
        },
        { timeout: 8000 },
      );
      fireEvent.click(take, { detail: 1 });
      await act(async () => {});
      // The double click's second click on Stop, wherever it is drawn now: beside Take control, or beside Hand back.
      fireEvent.click(panel().getByRole("button", { name: "Stop the Bot" }), {
        detail: 2,
      });
      await waitFor(() =>
        expect(wheel).toEqual([
          `POST /api/v2/organizations/default/computers/${which.bot}/control/request`,
          `POST /api/v2/organizations/default/computers/${which.bot}/control/take`,
        ]),
      );
      await act(async () => {});
      expect(stops).toEqual([]);
      // The run goes on: it was never stopped.
      expect(going).not.toBeNull();
    });
  });
}
