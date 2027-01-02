import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { channelKeys } from "@/lib/channels/queries";
import type { ChannelActivityEvent } from "@/lib/channels/use-channel-events";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { refreshNotificationPermission } from "@/lib/notifications/permission";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import { answerBotAttention, attentionOf } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import { awayFromOpenBot } from "./desktop-notifications.fixture";
import {
  type Asked,
  answerServer,
  ORGANIZATION,
  type World,
} from "./inbox-scene";
import { settleReactWork } from "./settle-react-work";

// It reads a directory tree: 5x its slowest test, at least 15 s, not bun's default 5 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * EVERY FRAME IS LIVE, AND SAYS WHAT NEEDS THE PERSON.
 *
 * The conversation events socket and the browser's notices were mounted inside today's sidebar alone.
 * The new design's frame never draws that sidebar, so under it nothing opened the socket: no list,
 * unread, title or working dot moved, a shared conversation's driver and lines stood still until a
 * reload, and no notice said a Bot needed the person. Found on staging, 31 Dec 2026: two people with one
 * shared conversation open, one takes it over, the other's page never changes.
 *
 * So: the app as it ships (its generated route tree, its sign-in gate, its frames and pages) against a
 * fake of OpenBot's API at the fetch boundary, with the new design's switch on and off. In both, the
 * conversation events socket opens once and stays open, a Bot starting to need the person raises one
 * notice, and, in the new design, somebody else taking the shared conversation over shows on the open
 * page at once. And nothing under app/src but the app's one mount opens the socket or sends the notices,
 * so no frame can carry its own copy again.
 */

const CHANNEL = "shared-live";
const MIRA = {
  userId: "mira",
  email: "mira@northwind.example",
  name: "Mira Reyes",
  creator: true,
};
const INES = {
  userId: "ines",
  email: "ines@northwind.example",
  name: "Ines Duarte",
  creator: false,
};
const group: GroupFixture = {
  bots: [{ id: "courier", name: "Courier" }],
  people: [MIRA, INES],
  messages: [
    {
      id: "m1",
      ownerUserId: INES.userId,
      agentId: null,
      text: "Morning, both.",
      status: "completed",
      createdAt: "2026-12-31T09:00:00Z",
    },
  ],
};

/** The browser's sockets, held so the test can speak as the server, and whether the page closed one. */
class ServerSocket extends EventTarget implements WebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static made: ServerSocket[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  binaryType: BinaryType = "blob";
  bufferedAmount = 0;
  extensions = "";
  protocol = "";
  readyState: WebSocket["readyState"] = 0;
  onclose: WebSocket["onclose"] = null;
  onerror: WebSocket["onerror"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onopen: WebSocket["onopen"] = null;
  closed = false;
  readonly url: string;
  constructor(url: string | URL) {
    super();
    this.url = String(url);
    ServerSocket.made.push(this);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  send() {}
  open() {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }
  say(event: ChannelActivityEvent) {
    this.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(event) }),
    );
  }
}

/** The conversation events sockets the page made (not a run's or anything else's). */
const eventSockets = () =>
  ServerSocket.made.filter((socket) =>
    socket.url.includes("/conversation-events"),
  );

/**
 * Stands in for the browser's Notification, recording each one it is asked to show: its title, its
 * words, and the page a click opens (the organization it names left off).
 */
let shown: string[] = [];
let opens: { title: string; body: string; path: string }[] = [];
function allowNotifications() {
  shown = [];
  opens = [];
  globalThis.Notification = Object.assign(
    function (
      this: unknown,
      title: string,
      options: { body?: string; extra?: { path?: string } } = {},
    ) {
      shown.push(title);
      opens.push({
        title,
        body: options.body ?? "",
        path: new URL(options.extra?.path ?? "", "http://openbot.invalid")
          .pathname,
      });
    },
    { permission: "granted" },
  ) as unknown as typeof Notification;
  refreshNotificationPermission();
}

let world: World;
let asked: Asked[];
let questions = 0;
let lastPingId: string | null = null;
/*
 * Who drives the shared conversation and its run, as the server holds them. Held rather than fixed:
 * the app reads the conversation again on a driver event (`driverChanged`), and the real server answers
 * that read with the driver the event named, never the one before it.
 */
let driving = { personId: MIRA.userId, run: 3 };

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const originalNotification = globalThis.Notification;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  awayFromOpenBot();
});
beforeEach(() => {
  world = { scene: "inbox", usedUp: false, redesign: true };
  asked = [];
  questions = 0;
  lastPingId = null;
  driving = { personId: MIRA.userId, run: 3 };
  ServerSocket.made = [];
  queryClient.clear();
  hideCardNeeded();
  setCurrentOrganization("default");
  globalThis.WebSocket = ServerSocket as unknown as typeof WebSocket;
  allowNotifications();
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        location.origin,
      );
      const method = (init?.method ?? "GET").toUpperCase();
      // What each Bot waits on the person for: Expenses asks nothing, until it asks one question.
      const attention = answerBotAttention(url.href, init, {
        bots: [attentionOf("expenses", "Expenses", { questions })],
        lastPingId,
      });
      if (attention) return attention;
      // What Expenses' checks found, carried by the ping the test sends.
      if (url.pathname === `${ORGANIZATION}/check-in-items` && method === "GET")
        return Response.json({
          checkInItems: [
            {
              id: "item-1",
              botId: "expenses",
              title: "Approve the March invoice",
              pingId: "ping-1",
              originBots: [],
            },
          ],
          nextCursor: null,
        });
      // The shared conversation Mira has open, driven by whoever the server holds (Mira until taken).
      if (url.pathname === conversationPath(CHANNEL) && method === "GET")
        return Response.json({
          conversation: {
            id: CHANNEL,
            name: "Launch plan",
            botIds: ["courier"],
            threadId: "t",
            active: true,
            lastMessageAt: "2026-12-31T09:00:00Z",
            shared: true,
            driver: "person",
            driverPersonId: driving.personId,
            run: driving.run,
          },
        });
      if (
        url.pathname.endsWith("/typing") ||
        url.pathname.endsWith("/presence")
      )
        return new Response(null, { status: 204 });
      const read = answerGroupRead(url.href, init, CHANNEL, group);
      if (read) return read;
      const answered = await answerServer(world, input, init, {
        asked,
        unanswered: [],
      });
      // The deployment offers shared conversations to Mira's organization, as it does everywhere at 1.5.
      if (url.pathname === `${ORGANIZATION}/deployment`)
        return Response.json({
          ...(await answered.json()),
          sharedConversations: true,
        });
      return answered;
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  hideCardNeeded();
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  globalThis.Notification = originalNotification;
  refreshNotificationPermission();
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function openApp(at: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

const LONG = { timeout: 10_000 };

/** Every read the app started has come back, and what came of it is drawn. */
async function settled() {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), LONG);
  await settleReactWork();
}

/** The app opened on the shared conversation: its one events socket, opened as the server would. */
async function openConversation() {
  const opened = openApp(`/group/${CHANNEL}`);
  await waitFor(() => {
    if (!document.body.textContent?.includes("Morning, both."))
      throw new Error("no conversation yet");
  }, LONG);
  await settled();
  expect(eventSockets()).toHaveLength(1);
  const socket = eventSockets()[0] as ServerSocket;
  act(() => socket.open());
  await settled();
  return { ...opened, socket };
}

/** Expenses starts asking one question, and the app reads what waits on the person again. */
async function expensesAsks() {
  questions = 1;
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: botLifecycleKeys.attention });
  });
  await settled();
}

for (const redesign of [true, false]) {
  const frame = redesign ? "the new design's frame" : "today's frame";

  test(`in ${frame} the conversation events socket opens once and stays open, and a Bot needing the person raises one notice`, async () => {
    world.redesign = redesign;
    await openConversation();
    // Drawn in the frame the switch asks for.
    expect(document.documentElement.hasAttribute("data-redesign")).toBe(
      redesign,
    );

    await expensesAsks();
    await waitFor(() => expect(shown).toEqual(["Expenses needs you"]), LONG);
    // A click lands where this frame lists what Expenses waits on, with no hop: the new design's
    // Inbox, or the Bot's own page in today's.
    expect(opens[0]?.path).toBe(redesign ? "/inbox" : "/bots/expenses");

    // A ping: one notice, opening where this frame lists what it carried.
    lastPingId = "ping-1";
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: botLifecycleKeys.attention,
      });
    });
    await waitFor(() => expect(opens).toHaveLength(2), LONG);
    expect(opens[1]).toEqual({
      title: "One thing needs you",
      body: "Expenses: Approve the March invoice",
      path: redesign ? "/inbox" : "/bots",
    });

    // Still the one socket, never closed and opened again by the frame being drawn.
    expect(eventSockets()).toHaveLength(1);
    expect(eventSockets().some((socket) => socket.closed)).toBe(false);
  }, 30_000);
}

test("in the new design's frame, somebody else taking the shared conversation over shows on the open page at once", async () => {
  const { socket } = await openConversation();
  const drivingLine = () =>
    document.querySelector<HTMLElement>("[data-slot=driving-line]");
  // Mira drives it: nothing is said above the box.
  expect(drivingLine()).toBeNull();

  // Ines takes it over in her own browser: the server records it, then tells everybody in it.
  driving = { personId: INES.userId, run: 4 };
  act(() =>
    socket.say({
      channelId: CHANNEL,
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      driver: "person",
      driverPersonId: driving.personId,
      run: driving.run,
    }),
  );

  // Onto the conversation as the app holds it, then onto the page.
  await waitFor(
    () =>
      expect(
        queryClient.getQueryData<{ driverPersonId?: string }>(
          channelKeys.detail(CHANNEL),
        )?.driverPersonId,
      ).toBe(INES.userId),
    LONG,
  );
  await waitFor(
    () => expect(drivingLine()?.getAttribute("data-driver-id")).toBe("ines"),
    LONG,
  );
}, 30_000);

/*
 * The app's one mount is the only place that opens the socket or sends the notices. A frame that
 * opened its own would open a second socket beside the app's; one that relied on its own would go dark
 * the day it isn't drawn.
 */
test("only the app's one mount opens the conversation events socket or sends the notices", () => {
  const source = join(import.meta.dir, "../src");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !name.endsWith(".gen.ts"))
        files.push(path);
    }
  };
  walk(source);
  const mounting = files
    .filter((path) =>
      /(?<!function )useChannelEvents\(\)|<AttentionNotices\b/.test(
        readFileSync(path, "utf8"),
      ),
    )
    .map((path) => relative(source, path));
  expect(mounting).toEqual(["components/layout/live-updates.tsx"]);
});
