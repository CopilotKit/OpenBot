import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { ComputerView } from "@/components/computer/computer-view";
import { computerRefusedNow } from "@/lib/computers/access";
import {
  connectScreen,
  type ScreenSocket,
} from "@/lib/computers/screen-connection";
import { ME_PATH, meResponse } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentResponse } from "./admin-settings-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A teammate a private Bot is shared with opens its Computer, and is told it isn't theirs to see.
 *
 * OpenBot lets an admin, anybody on a public Bot, and the Bot's owner see its computer; nobody else. A teammate
 * on a private Bot chats with it, but every call about its computer, and its live screen and terminal sockets, are
 * answered 404 BOT_NOT_FOUND (the server's `canUseComputer`). The panel read those as a computer starting ("Starting
 * Fernhill Guide's computer… The first start takes about a minute") for ever, "Checking who has control…" for ever,
 * and the terminal "Reconnecting…".
 *
 * The Bot read now says so up front (`Bot.computerAccess`), and the panel opens nothing. A server older than that
 * field says it only by the 404, and every view ends on the same honest words instead of a spinner.
 *
 * Drawn for real: the panel, the screen and the terminal's connection with their own queries and the generated
 * client, against a server stand-in at the API's addresses that answers each viewer as the server does and keeps
 * every request and socket it was sent. A refused socket is what a browser sees of the server's 404 to the upgrade:
 * an error and a close, and never an open.
 */

const ORGANIZATION = "/api/v2/organizations/default";
const COMPUTERS_PATH = `${ORGANIZATION}/computers`;
const BOT = "fernhill-guide";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT}`;
const OWNER = "ada";

type Viewer = "owner" | "admin" | "teammate";

/** Whether the server serves `Bot.computerAccess`, or is older than it. */
type Server = "current" | "older";

/** The API's `ComputerBotNotFound`, as api/openapi/computers.yaml gives it. */
function botNotFound() {
  return Response.json(
    {
      type: "https://open.bot/errors/bot-not-found",
      title: "Bot not found.",
      status: 404,
      detail: "Couldn't find that Bot.",
      code: "BOT_NOT_FOUND",
      category: "not_found",
      retryable: false,
    },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}

/** Every socket the screen opened, and whether the server let it through. */
const sockets: string[] = [];
let socketsRefused = false;

class SocketDouble {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    sockets.push(url);
    const refused = socketsRefused;
    queueMicrotask(() => {
      if (refused) {
        // What a browser reports of an upgrade the server answered 404: no status, an error and a close.
        this.readyState = SocketDouble.CLOSED;
        this.onerror?.();
        this.onclose?.();
        return;
      }
      this.readyState = SocketDouble.OPEN;
      this.onopen?.();
    });
  }
  send() {}
  close() {
    this.readyState = SocketDouble.CLOSED;
  }
}

let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;
let originalIntersectionObserver: typeof IntersectionObserver | undefined;
let originalDecode: typeof HTMLImageElement.prototype.decode;

beforeAll(() => {
  GlobalRegistrator.register();
  originalFetch = globalThis.fetch;
  originalWebSocket = globalThis.WebSocket;
  originalIntersectionObserver = globalThis.IntersectionObserver;
  originalDecode = HTMLImageElement.prototype.decode;
  globalThis.WebSocket = SocketDouble as unknown as typeof WebSocket;
  // Without an observer the Bot's screen counts as on screen, so it reads what it would in the app.
  Reflect.deleteProperty(globalThis, "IntersectionObserver");
  HTMLImageElement.prototype.decode = () => Promise.resolve();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  sockets.length = 0;
  socketsRefused = false;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  if (originalIntersectionObserver)
    globalThis.IntersectionObserver = originalIntersectionObserver;
  HTMLImageElement.prototype.decode = originalDecode;
  GlobalRegistrator.unregister();
});

/**
 * The server, as it answers one viewer of Ada's private Bot: Ada, its owner; an admin; or a teammate it is shared
 * with, who may chat with it but not see its computer.
 */
function serve(viewer: Viewer, server: Server = "current") {
  const asked: string[] = [];
  const allowed = viewer !== "teammate";
  socketsRefused = !allowed;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://openbot.test").pathname;
    asked.push(`${init?.method ?? "GET"} ${path}`);
    if (path === DEPLOYMENT_PATH)
      return deploymentResponse({ botComputers: true });
    if (path === ME_PATH)
      return meResponse({
        user: {
          id: viewer === "owner" ? OWNER : viewer,
          name: viewer,
          role: viewer === "admin" ? "admin" : "member",
        },
      });
    if (path === BOT_PATH)
      return Response.json({
        bot: {
          id: BOT,
          name: "Fernhill Guide",
          title: "",
          roleDescription: "Finds walks.",
          avatarSeed: BOT,
          visibility: "private",
          hidden: false,
          pinned: false,
          systemOwned: false,
          endpoint: null,
          hasAuth: false,
          hasCallbackToken: false,
          isolated: false,
          computer: "browser",
          canManage: viewer !== "teammate",
          mine: viewer === "owner",
          assignedToMe: false,
          builtIn: true,
          runsOnOpenBotModel: true,
          keyFromOpenBot: true,
          isolationActive: false,
          isolationOffReason: null,
          ...(server === "current"
            ? { computerAccess: allowed ? "allowed" : "refused" }
            : {}),
        },
      });
    if (path.startsWith(`${COMPUTERS_PATH}/${BOT}`)) {
      if (!allowed) return botNotFound();
      if (path === `${COMPUTERS_PATH}/${BOT}`)
        return Response.json({ botId: BOT, state: "ready" });
      if (path === `${COMPUTERS_PATH}/${BOT}/control`)
        return Response.json({
          holder: "bot",
          since: new Date(0).toISOString(),
          requested: false,
        });
      if (path === `${COMPUTERS_PATH}/${BOT}/screenshot`)
        return Response.json({
          base64: "AAAA",
          width: 320,
          height: 200,
          capturedAt: new Date(0).toISOString(),
          url: "https://example.com/",
        });
      if (path === `${COMPUTERS_PATH}/${BOT}/activity`)
        return Response.json({ items: [], nextCursor: null });
    }
    return Response.json({ detail: "Not here." }, { status: 404 });
  }) as typeof fetch;
  return {
    asked,
    /** Every request about the Bot's computer: its status, control, screenshot, browser and activity. */
    aboutComputer: () =>
      asked.filter((request) => request.includes(`${COMPUTERS_PATH}/${BOT}`)),
  };
}

function draw(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => ui }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

async function settle(ms = 250) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

const TITLE = "This Bot's computer is private";
const LINE = /Only the Bot's owner and admins can see/;

/** What the panel used to say, for ever, to somebody the server refuses. */
function expectNoSpinner(view: ReturnType<typeof draw>) {
  expect(view.queryByText(/^Starting/)).toBeNull();
  expect(view.queryByText(/first start takes/)).toBeNull();
  expect(view.queryByText("Checking who has control…")).toBeNull();
  expect(view.queryByText(/Couldn't load the Bot's browser/)).toBeNull();
  expect(view.queryByText("Reconnecting…")).toBeNull();
  expect(view.queryByText(/Can't show the screen/)).toBeNull();
}

describe("a teammate on a shared private Bot opens its Computer", () => {
  test("is told only its owner and admins can see it, and nothing of the computer is read or opened", async () => {
    const server = serve("teammate");
    const view = draw(
      <ComputerViewPanel agentId={BOT} name="Fernhill Guide" />,
    );

    expect(await view.findByText(TITLE)).toBeTruthy();
    expect(view.getByText(LINE)).toBeTruthy();
    // Past the next second's reads too: who has control and the screen are read every second where they may be.
    await settle(1200);
    expectNoSpinner(view);
    expect(view.queryByRole("tab")).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
    expect(view.queryByText("Activity")).toBeNull();
    expect(server.aboutComputer()).toEqual([]);
    expect(sockets).toEqual([]);
  });

  test("against a server older than the field, ends on the same words once the server refuses, and stops asking", async () => {
    const server = serve("teammate", "older");
    const view = draw(
      <ComputerViewPanel agentId={BOT} name="Fernhill Guide" />,
    );

    expect(await view.findByText(TITLE)).toBeTruthy();
    expect(view.getByText(LINE)).toBeTruthy();
    await settle(1200);
    expectNoSpinner(view);
    expect(view.queryByRole("tab")).toBeNull();
    // Refused once, and that is the answer: nothing is asked again a few seconds later.
    const askedBy = server.aboutComputer().length;
    await settle(2500);
    expect(server.aboutComputer().length).toBe(askedBy);
    expectNoSpinner(view);
  }, 10_000);

  test("a card of the Bot's screen in the conversation says so too, against a server older than the field", async () => {
    const server = serve("teammate", "older");
    const view = draw(
      <ComputerView active computerId={BOT} name="Fernhill Guide" />,
    );

    expect(await view.findByText(LINE)).toBeTruthy();
    await settle(1200);
    expectNoSpinner(view);
    expect(view.queryByRole("button", { name: "Take control" })).toBeNull();
    const askedBy = server.aboutComputer().length;
    await settle(2500);
    expect(server.aboutComputer().length).toBe(askedBy);
  }, 10_000);

  test("the terminal's socket, refused, is not retried as a dropped connection", async () => {
    serve("teammate", "older");
    const said = { reconnecting: false, problem: null as string | null };
    let refused = false;
    let opened = 0;

    const connection = connectScreen({
      open: () => {
        opened += 1;
        return new SocketDouble(
          `${COMPUTERS_PATH}/${BOT}/terminal`,
        ) as unknown as ScreenSocket;
      },
      verifyOwnership: async () => true,
      onReady: () => undefined,
      onProblem: (problem) => {
        said.problem = problem;
      },
      onReconnecting: (reconnecting) => {
        if (reconnecting) said.reconnecting = true;
      },
      onDisconnect: () => undefined,
      onMessage: () => undefined,
      refused: () => computerRefusedNow(BOT),
      onRefused: () => {
        refused = true;
      },
    } as Parameters<typeof connectScreen>[0]);
    await settle(1800);
    connection.stop();

    expect(refused).toBe(true);
    expect(said.reconnecting).toBe(false);
    expect(said.problem).toBeNull();
    expect(opened).toBe(1);
  });
});

describe("the owner and an admin open the same Bot's Computer", () => {
  for (const viewer of ["owner", "admin"] as const) {
    test(`the ${viewer} sees its screen, terminal, wheel and activity, as before`, async () => {
      const server = serve(viewer);
      const view = draw(
        <ComputerViewPanel agentId={BOT} name="Fernhill Guide" />,
      );

      expect(await view.findByRole("tab", { name: "Screen" })).toBeTruthy();
      expect(view.getByRole("tab", { name: "Terminal" })).toBeTruthy();
      expect(
        await view.findByAltText("What the Bot is looking at"),
      ).toBeTruthy();
      expect(
        await view.findByRole("button", { name: "Take control" }),
      ).toBeTruthy();
      expect(view.getByText("Activity")).toBeTruthy();
      expect(view.queryByText(TITLE)).toBeNull();
      const about = new Set(server.aboutComputer());
      expect(about.has(`GET ${COMPUTERS_PATH}/${BOT}/control`)).toBe(true);
      expect(about.has(`GET ${COMPUTERS_PATH}/${BOT}/screenshot`)).toBe(true);
    });
  }

  test("a socket that drops before it opens, for somebody who may see the computer, is retried as before", async () => {
    serve("owner");
    // The server lets the owner in, but this socket never opened: a network that dropped it.
    socketsRefused = true;
    let reconnecting = false;
    let refused = false;
    let opened = 0;

    const connection = connectScreen({
      open: () => {
        opened += 1;
        return new SocketDouble(
          `${COMPUTERS_PATH}/${BOT}/terminal`,
        ) as unknown as ScreenSocket;
      },
      verifyOwnership: async () => true,
      onReady: () => undefined,
      onProblem: () => undefined,
      onReconnecting: (next) => {
        if (next) reconnecting = true;
      },
      onDisconnect: () => undefined,
      onMessage: () => undefined,
      refused: () => computerRefusedNow(BOT),
      onRefused: () => {
        refused = true;
      },
    } as Parameters<typeof connectScreen>[0]);
    await settle(1000);
    connection.stop();

    expect(refused).toBe(false);
    expect(reconnecting).toBe(true);
    expect(opened).toBeGreaterThanOrEqual(2);
  });
});
