import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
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
import type { ReactNode } from "react";
import { BrowserWaitCard } from "@/components/computer/help-request-card";
import { COMPUTER_STATE_NAME } from "@/components/computer/panel-control";
import { ComputerPanelButton } from "@/components/computer/redesign-computer";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { COMPUTER_STATE_WORDS } from "@/lib/computers/state-words";
import { useComputerControl } from "@/lib/computers/use-control";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { INBOX_WORDS } from "@/lib/inbox/words";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { panelViewsLoaded } from "./panel-views";
import { settleReactWork } from "./settle-react-work";

/**
 * The computer in the new design, through its real panel, card and control store, against a stand-in for the server's
 * computer routes that records every call:
 *
 * - WATCHING NEVER TAKES. Opening the panel, Expand and the request card's View the computer open the Bot's screen
 *   and never ask for the wheel: no control/take, no control/request.
 * - LEAVING WHILE HOLDING ASKS. Close, Escape and the backdrop all ask "Hand the computer back?": Stay keeps the
 *   screen open, Keep control closes it with the wheel kept, Hand back releases the request the person holds.
 * - ONLY THE CURRENT REQUEST IS ANSWERED. A card drawn for an earlier request can't cancel the one open now, and the
 *   store ignores an action that names an ended request without sending anything.
 * - NOTHING OPENS ITSELF. A Bot asking for the person badges the heading's button; the panel stays closed.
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

type Wheel = {
  holder: "bot" | "human";
  requested: boolean;
  /** Why the open request asks, in the Bot's words, as the server says it beside the request. */
  reason?: string;
  request?: {
    id: string;
    status: string;
    toolCallId?: string;
    reason: string;
    source: string;
  };
};

/** The computer's wheel as the server holds it now. */
let wheel: Wheel = { holder: "bot", requested: false };
/** What the server says the computer is doing (`ComputerStatus.activity`), or nothing, as an older server. */
let activity:
  | { state: string; since: string | null; conversation: null }
  | undefined;
/** Every call the app made, as `METHOD path` with the body it sent. */
const calls: { line: string; body: unknown }[] = [];

const WAITING: Wheel = {
  holder: "bot",
  requested: true,
  request: {
    id: "request-2",
    status: "waiting",
    toolCallId: "call-2",
    reason: "Choose the shared folder.",
    source: "model",
  },
};
const HELD: Wheel = {
  holder: "human",
  requested: false,
  request: {
    id: "request-2",
    status: "taken",
    toolCallId: "call-2",
    reason: "Choose the shared folder.",
    source: "model",
  },
};

const state = () => ({
  ...wheel,
  since: "2026-12-31T00:00:00.000Z",
  transitioning: false,
  resumeSnapshotRequired: false,
  recoveryRequired: false,
});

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
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ line: `${method} ${path}`, body });
    if (path === ME_PATH)
      return meResponse({ user: { id: "ada", name: "Ada" } });
    if (path.endsWith("/bots/ops"))
      return Response.json({
        bot: {
          id: "ops",
          name: "Operations",
          avatarSeed: "ops",
          computer: "bot",
        },
      });
    // The computer's status: running, and in use as `activity` says; an older server sends no activity.
    if (path.endsWith("/computers/ops"))
      return Response.json({
        botId: "ops",
        state: "ready",
        ...(activity ? { activity } : {}),
      });
    if (path.endsWith("/screenshot"))
      return Response.json({
        base64: "AAAA",
        width: 1280,
        height: 800,
        capturedAt: "2026-12-31T00:00:00.000Z",
        url: "https://folio.example/folders",
      });
    if (path.endsWith("/control/take") && wheel.request)
      wheel = { ...wheel, holder: "human", requested: false };
    if (path.endsWith("/control/release"))
      wheel = { holder: "bot", requested: false };
    if (path.endsWith("/control/cancel"))
      wheel = { holder: "bot", requested: false };
    if (path.includes("/control")) return Response.json(state());
    return Response.json({ error: "Not here." }, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  calls.length = 0;
  wheel = { holder: "bot", requested: false };
  activity = undefined;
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

/**
 * Draw `ui` in the new design's frame: its shell state, its side panel and a router for the panel's links. Resolves
 * once the panel views the frame warms have loaded, as on a person's page before they press (./panel-views.ts).
 */
async function inFrame(ui: ReactNode) {
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  // An OpenBot with computers for Bots, as the server says on its deployment read.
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
          {ui}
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

/** Whether anything asked the server for the wheel. */
const asksForTheWheel = () =>
  calls.filter(
    ({ line }) =>
      line.endsWith("/control/take") || line.endsWith("/control/request"),
  );

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

test("opening the computer panel and expanding its screen only watches: the wheel is never asked for", async () => {
  wheel = WAITING;
  const view = await inFrame(
    <ComputerPanelButton botId="ops" name="Operations" />,
  );
  fireEvent.click(await view.findByRole("button", { name: "Open computer" }));
  const panel = await view.findByRole("complementary", { name: "Computer" });
  // The panel says what the Bot needs, with Take control, and has taken nothing.
  await within(panel).findByRole("button", { name: "Take control" });
  await within(panel).findByAltText("What the Bot is looking at");
  fireEvent.click(
    within(panel).getByRole("button", { name: "Expand computer" }),
  );
  await view.findByRole("dialog", { name: "The Bot's screen" });
  await settle();
  expect(asksForTheWheel()).toEqual([]);
  // Closing the screen it only watched asks nothing: nobody holds the wheel.
  fireEvent.click(view.getByRole("button", { name: "Close the Bot's screen" }));
  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "The Bot's screen" })).toBeNull(),
  );
  expect(view.queryByRole("dialog", { name: "Hand the computer back?" })).toBe(
    null,
  );
  expect(asksForTheWheel()).toEqual([]);
});

test("the request card's View the computer opens the panel and takes nothing; Control computer takes that request", async () => {
  wheel = WAITING;
  const view = await inFrame(
    <BrowserWaitCard botId="ops" reason={undefined} toolCallId="call-2" />,
  );
  const card = await view.findByRole("region", {
    name: /Computer request from/,
  });
  fireEvent.click(
    within(card).getByRole("button", { name: "View the computer" }),
  );
  await view.findByRole("complementary", { name: "Computer" });
  await settle();
  expect(asksForTheWheel()).toEqual([]);

  // With the panel open the card points at it; the panel's own block answers the same request.
  const panel = view.getByRole("complementary", { name: "Computer" });
  fireEvent.click(
    await within(panel).findByRole("button", { name: "Take control" }),
  );
  await waitFor(() => expect(asksForTheWheel()).toHaveLength(1));
  const [take] = asksForTheWheel();
  expect(take?.line).toStartWith("POST ");
  expect(take?.body).toEqual({ requestId: "request-2" });
});

test("closing the screen while holding the wheel asks to hand it back: Escape asks too, Stay stays, Keep control keeps it, Hand back releases", async () => {
  wheel = HELD;
  const view = await inFrame(
    <ComputerPanelButton botId="ops" name="Operations" />,
  );
  fireEvent.click(await view.findByRole("button", { name: "Open computer" }));
  const panel = await view.findByRole("complementary", { name: "Computer" });
  await within(panel).findByRole("button", { name: "Hand back" });
  await within(panel).findByAltText("What the Bot is looking at");
  const openScreen = async () => {
    fireEvent.click(
      within(panel).getByRole("button", { name: "Open computer" }),
    );
    return view.findByRole("dialog", { name: "The Bot's screen" });
  };

  // Close asks; Stay keeps the person on the screen, the wheel theirs.
  await openScreen();
  fireEvent.click(view.getByRole("button", { name: "Close the Bot's screen" }));
  await view.findByRole("dialog", { name: "Hand the computer back?" });
  fireEvent.click(view.getByRole("button", { name: "Stay" }));
  await waitFor(() =>
    expect(
      view.queryByRole("dialog", { name: "Hand the computer back?" }),
    ).toBeNull(),
  );
  expect(view.getByRole("dialog", { name: "The Bot's screen" })).toBeDefined();

  // Escape goes through the same question; Keep control closes the screen and releases nothing.
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "Escape",
  });
  await view.findByRole("dialog", { name: "Hand the computer back?" });
  fireEvent.click(view.getByRole("button", { name: "Keep control" }));
  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "The Bot's screen" })).toBeNull(),
  );
  const releases = () =>
    calls.filter(({ line }) => line.endsWith("/control/release"));
  expect(releases()).toEqual([]);

  // Hand back releases the request the person holds, and closes.
  await openScreen();
  fireEvent.click(view.getByRole("button", { name: "Close the Bot's screen" }));
  const ask = await view.findByRole("dialog", {
    name: "Hand the computer back?",
  });
  fireEvent.click(within(ask).getByRole("button", { name: "Hand back" }));
  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "The Bot's screen" })).toBeNull(),
  );
  expect(releases()).toHaveLength(1);
  expect(releases()[0]?.body).toEqual({ requestId: "request-2" });
});

/** A surface still holding an ended request's id, pressing Cancel with it. */
function StaleCancel({ onDone }: { onDone: (answered: boolean) => void }) {
  const { control, change } = useComputerControl("ops");
  return (
    <button
      disabled={!control}
      onClick={async () =>
        onDone((await change?.("cancel", "request-1")) ?? false)
      }
      type="button"
    >
      Cancel the old request
    </button>
  );
}

test("an action carrying an ended request's id is ignored: nothing is sent, and the open request stays open", async () => {
  wheel = WAITING;
  let answered: boolean | undefined;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <StaleCancel onDone={(done) => (answered = done)} />
    </QueryClientProvider>,
  );
  const button = await view.findByRole("button", {
    name: "Cancel the old request",
  });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.click(button);
  await waitFor(() => expect(answered).toBe(false));
  expect(calls.filter(({ line }) => line.endsWith("/control/cancel"))).toEqual(
    [],
  );
});

test("a card drawn for an earlier step can't cancel the request open now", async () => {
  wheel = WAITING;
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    false,
  );
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BrowserWaitCard botId="ops" reason="Sign in." toolCallId="call-1" />
    </QueryClientProvider>,
  );
  const cancel = await view.findByRole("button", { name: "Cancel request" });
  expect(cancel.hasAttribute("disabled")).toBe(true);
  fireEvent.click(cancel);
  await settle();
  expect(calls.filter(({ line }) => line.endsWith("/control/cancel"))).toEqual(
    [],
  );
});

test("a Bot asking for the person badges the heading's button and opens nothing by itself", async () => {
  wheel = WAITING;
  const view = await inFrame(
    <ComputerPanelButton botId="ops" name="Operations" />,
  );
  const button = await view.findByRole("button", { name: "Open computer" });
  await within(button).findByRole("img", { name: INBOX_WORDS.input });
  await settle();
  expect(view.queryByRole("complementary")).toBeNull();
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(asksForTheWheel()).toEqual([]);
});

/** What a Bot writes when its computer needs the person: a line with bold, then the steps as a list. */
const ASKED_WITH_STEPS =
  "The site asks for a **verification code**.\n\n- Open the Computer\n- Type the code from your phone\n- Hand control back";

test("what the Bot asks its person on the computer is drawn as the chat draws it, in both designs: bold bold, a list a list, no marks", async () => {
  const lists = (card: HTMLElement) => {
    expect(
      within(card)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Open the Computer",
      "Type the code from your phone",
      "Hand control back",
    ]);
    expect(card.querySelector("strong")?.textContent).toBe("verification code");
    expect(card.textContent).not.toContain("**");
    expect(card.textContent).not.toContain("- Open");
  };
  // The new design's card, from the server's wheel: the reason it gives for the open request.
  wheel = {
    ...WAITING,
    reason: ASKED_WITH_STEPS,
    request: {
      ...(WAITING.request as NonNullable<Wheel["request"]>),
      reason: ASKED_WITH_STEPS,
    },
  };
  const view = await inFrame(
    <BrowserWaitCard botId="ops" reason={undefined} toolCallId="call-2" />,
  );
  lists(
    await waitFor(async () => {
      const card = await view.findByRole("region", {
        name: /Computer request from/,
      });
      within(card).getAllByRole("listitem");
      return card;
    }),
  );
  cleanup();
  queryClient.clear();

  // The first design's card says the same.
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    false,
  );
  const first = render(
    <QueryClientProvider client={queryClient}>
      <BrowserWaitCard botId="ops" reason={undefined} toolCallId="call-2" />
    </QueryClientProvider>,
  );
  lists(
    await waitFor(async () => {
      const card = await first.findByRole("region", {
        name: "The Bot needs you",
      });
      within(card).getAllByRole("listitem");
      return card;
    }),
  );
});

test("the panel says the computer is in use only where the server says so; an older server's says the computer's own state", async () => {
  const said = async () => {
    const panel = await inFrame(
      <ComputerPanelButton botId="ops" name="Operations" />,
    );
    fireEvent.click(
      await panel.findByRole("button", { name: "Open computer" }),
    );
    const status = await within(
      await panel.findByRole("complementary", { name: "Computer" }),
    ).findByRole("status", { name: COMPUTER_STATE_NAME });
    const text = status.textContent;
    cleanup();
    queryClient.clear();
    return text;
  };
  activity = {
    state: "working",
    since: "2026-12-31T00:00:00.000Z",
    conversation: null,
  };
  expect(await said()).toBe(COMPUTER_STATE_WORDS["in-use"]);

  // A state this app doesn't know reads as in use; idle is Ready.
  activity = { state: "streaming", since: null, conversation: null };
  expect(await said()).toBe(COMPUTER_STATE_WORDS["in-use"]);
  activity = { state: "idle", since: null, conversation: null };
  expect(await said()).toBe(COMPUTER_STATE_WORDS.ready);

  // No activity at all: nothing is claimed about use, only the computer's own state.
  activity = undefined;
  expect(await said()).toBe(COMPUTER_STATE_WORDS.ready);
});
