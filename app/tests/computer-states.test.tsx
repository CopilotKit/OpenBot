import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { BotComputerState } from "@/components/bot-profile/computer-state";
import { ComputerSettingsPage } from "@/components/bot-settings/computer-settings";
import { COMPUTER_STATE_NAME } from "@/components/computer/panel-control";
import { ComputerPanelButton } from "@/components/computer/redesign-computer";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { agentQueryOptions } from "@/lib/agents/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { panelViewsLoaded } from "./panel-views";
import { settleReactWork } from "./settle-react-work";

/**
 * ONE COMPUTER, ONE STATE, EVERYWHERE. For each state the server can report for a Bot's computer (off, paused, ready,
 * in a Bot's use, held by the person, and a Bot asking for the person), drawn through the real computer panel, Bot
 * settings' Computer page and today's Computer page, against a stand-in for the server's computer routes answering as
 * the server does (`getComputer`, `getComputerControl`):
 *
 * - every place that names the state names it with the same word;
 * - Take control is offered at most once, and only on a running computer or inside the Bot's request;
 * - the Terminal tab never says who has control of a computer that is off or paused, and never adds a Take control of
 *   its own beside the panel's.
 *
 * Staging drew one off computer as "off" on its screen, "Ready" in the panel's status line and "Asleep" in Bot
 * settings, and its Terminal tab said "The Bot has control." with two Take control buttons.
 */

class SocketDouble {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readyState = SocketDouble.OPEN;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    queueMicrotask(() => this.onopen?.());
  }
  send() {}
  close() {
    this.readyState = SocketDouble.CLOSED;
  }
}

const REQUEST = {
  id: "request-1",
  toolCallId: "call-1",
  reason: "Choose the shared folder.",
  source: "model",
};

/** One state as the server answers it: the computer's status, and who holds its wheel. */
type Case = {
  status: Record<string, unknown>;
  control: Record<string, unknown>;
  /** How many Take control the panel offers, on either tab. */
  takes: 0 | 1;
};

const activity = (state: string) => ({
  state,
  since: state === "idle" ? null : "2026-12-31T00:00:00.000Z",
  conversation: null,
});
const BOT_WHEEL = { holder: "bot", requested: false };

const CASES: Record<string, Case> = {
  // Not running: never started, or asleep after a quiet spell.
  off: { status: { state: "absent" }, control: BOT_WHEEL, takes: 0 },
  // The person paused the Bot's use of it.
  paused: {
    status: { state: "absent", paused: true, pausable: true },
    control: BOT_WHEEL,
    takes: 0,
  },
  ready: {
    status: { state: "ready", activity: activity("idle") },
    control: BOT_WHEEL,
    takes: 1,
  },
  // The Bot has control and is working on it.
  "in use": {
    status: { state: "ready", activity: activity("working") },
    control: BOT_WHEEL,
    takes: 1,
  },
  // The person has control.
  held: {
    status: { state: "ready", activity: activity("held") },
    control: {
      holder: "human",
      requested: false,
      request: { ...REQUEST, status: "taken" },
    },
    takes: 0,
  },
  // The Bot asked the person for help: the request's own Take control.
  waiting: {
    status: { state: "ready", activity: activity("waiting") },
    control: {
      holder: "bot",
      requested: true,
      request: { ...REQUEST, status: "waiting" },
    },
    takes: 1,
  },
};

let current: Case = CASES.off as Case;

let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;
let originalDecode: typeof HTMLImageElement.prototype.decode;
let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
let originalIntersectionObserver: typeof IntersectionObserver | undefined;

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  originalFetch = globalThis.fetch;
  originalWebSocket = globalThis.WebSocket;
  originalDecode = HTMLImageElement.prototype.decode;
  originalGetContext = HTMLCanvasElement.prototype.getContext;
  globalThis.WebSocket = SocketDouble as unknown as typeof WebSocket;
  originalIntersectionObserver = globalThis.IntersectionObserver;
  // Without an observer the screen counts as on screen.
  Reflect.deleteProperty(globalThis, "IntersectionObserver");
  HTMLImageElement.prototype.decode = () => Promise.resolve();
  HTMLCanvasElement.prototype.getContext = (() => ({
    drawImage: () => undefined,
    clearRect: () => undefined,
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://openbot.test").pathname;
    const method = init?.method ?? "GET";
    if (path === ME_PATH)
      return meResponse({ user: { id: "ada", name: "Ada" } });
    if (method === "GET" && path.endsWith("/bots/ops"))
      return Response.json({
        bot: {
          id: "ops",
          name: "Operations",
          avatarSeed: "ops",
          computer: "bot",
        },
      });
    if (method === "GET" && path.endsWith("/computers/ops"))
      return Response.json({ botId: "ops", ...current.status });
    if (path.endsWith("/screenshot"))
      return Response.json({
        base64: "AAAA",
        width: 1280,
        height: 800,
        capturedAt: "2026-12-31T00:00:00.000Z",
        url: "https://folio.example/folders",
      });
    if (path.endsWith("/control"))
      return Response.json({
        ...current.control,
        since: "2026-12-31T00:00:00.000Z",
        transitioning: false,
        resumeSnapshotRequired: false,
        recoveryRequired: false,
      });
    if (path.endsWith("/activity"))
      return Response.json({ items: [], nextCursor: null });
    return Response.json({ error: "Not here." }, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  if (originalIntersectionObserver)
    globalThis.IntersectionObserver = originalIntersectionObserver;
  HTMLImageElement.prototype.decode = originalDecode;
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  GlobalRegistrator.unregister();
});

/** Bot settings' Computer page, for the Bot as the server answers it. */
function BotSettingsComputer() {
  const bot = useQuery(agentQueryOptions("ops")).data;
  return bot ? <ComputerSettingsPage bot={bot} chatId={null} /> : null;
}

/**
 * The conversation's Computer button, Bot settings' Computer page and today's Computer page, in the new frame.
 * Resolves once the panel views the frame warms have loaded, as on a person's page before they press
 * (./panel-views.ts).
 */
async function drawEverywhere() {
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    botComputers: true,
  } satisfies DeploymentCapabilities);
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <ComputerPanelButton botId="ops" name="Operations" />
          <section aria-label="Bot settings">
            <BotSettingsComputer />
          </section>
          <section aria-label="Computer page">
            <BotComputerState agentId="ops" />
          </section>
          <SidePanelHost />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await panelViewsLoaded();
  return view;
}

const OPEN_COMPUTER = /^Open computer\s*/;

for (const [name, state] of Object.entries(CASES))
  test(`${name}: every place names the computer's state alike, with at most one Take control and nothing about control on an idle terminal`, async () => {
    current = state;
    const view = await drawEverywhere();

    // Bot settings: Open computer, with how the computer stands under it.
    const settings = await view.findByRole("region", { name: "Bot settings" });
    const open = await within(settings).findByRole("button", {
      name: /^Open computer\s*\S/,
    });
    const settingsSays = open.textContent?.replace(OPEN_COMPUTER, "").trim();
    expect(settingsSays).toBeTruthy();

    // Today's Computer page: its card's title.
    const page = view.getByRole("region", { name: "Computer page" });
    await waitFor(() =>
      expect(
        page.querySelector("[data-computer-state] [data-slot=item-title]"),
      ).not.toBeNull(),
    );
    expect(
      page.querySelector("[data-computer-state] [data-slot=item-title]")
        ?.textContent,
    ).toBe(settingsSays);

    // The panel: its line under the screen says the same word (the Bot's request says what it needs instead).
    fireEvent.click(
      view.getAllByRole("button", { name: "Open computer" })[0] as HTMLElement,
    );
    const panel = await view.findByRole("complementary", { name: "Computer" });
    if (name === "waiting")
      await within(panel).findByRole("button", { name: "Cancel request" });
    else
      expect(
        (
          await within(panel).findByRole("status", {
            name: COMPUTER_STATE_NAME,
          })
        ).textContent?.trim(),
      ).toBe(settingsSays);

    const takes = () =>
      within(panel).queryAllByRole("button", { name: /Take control/ }).length;
    const saysWhoHasControl = () =>
      within(panel).queryAllByText(/has control/).length;
    expect(takes()).toBe(state.takes);
    expect(saysWhoHasControl()).toBe(0);

    // The Terminal tab: the same one control area, and nothing about control on a computer that is off or paused.
    const terminalTab = within(panel).getByRole("tab", { name: /Terminal/ });
    act(() => terminalTab.click());
    await waitFor(() =>
      expect(terminalTab.getAttribute("aria-selected")).toBe("true"),
    );
    const terminal = within(panel).getByRole("tabpanel");
    if (name === "off")
      await within(terminal).findByRole("button", { name: "Turn on" });
    if (name === "paused")
      await within(terminal).findByRole("button", { name: "Resume computer" });
    expect(takes()).toBe(state.takes);
    expect(saysWhoHasControl()).toBe(0);
  });
