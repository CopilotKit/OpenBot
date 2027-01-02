/**
 * The conversation events socket (src/conversation-events.ts): what the phone hears in place of reading every screen on
 * a timer. How it reads each message, when it opens and closes, and what it says to read again.
 */
import { describe, expect, test } from "bun:test";
import {
  type EventsDeps,
  type EventsHandlers,
  type EventsSocket,
  RETRY_MS,
  readMessage,
  watchEvents,
} from "../src/conversation-events";
import {
  onShownConversation,
  showConversation,
  shownConversation,
} from "../src/on-screen";
import { createOrganizationChoice } from "../src/organization";

describe("reading a message", () => {
  test("a resync, whatever else it carries", () => {
    expect(readMessage(JSON.stringify({ resync: true }))).toEqual({
      kind: "resync",
    });
  });

  test("dataChanged: the kinds it names, the organization, and the Bot when it names one", () => {
    expect(
      readMessage(
        JSON.stringify({
          changed: ["approvals", 7, "bots"],
          organizationId: "org-a",
          botId: "ada",
        }),
      ),
    ).toEqual({
      kind: "changed",
      change: { changed: ["approvals", "bots"], botId: "ada" },
      organizationId: "org-a",
    });
    expect(readMessage(JSON.stringify({ changed: ["needsYou"] }))).toEqual({
      kind: "changed",
      change: { changed: ["needsYou"] },
    });
  });

  test("dataChanged naming nothing the phone can read is nothing", () => {
    expect(readMessage(JSON.stringify({ changed: [] }))).toBeUndefined();
    expect(readMessage(JSON.stringify({ changed: [1, null] }))).toBeUndefined();
  });

  test("a conversation's activity, with what the phone reads of it", () => {
    expect(
      readMessage(
        JSON.stringify({
          channelId: "c1",
          organizationId: "org-a",
          memberIds: ["ada"],
          lastMessage: "Hi",
          busy: true,
        }),
      ),
    ).toEqual({
      kind: "activity",
      // Its newest message too, which a search's matches take as said (src/query-client.ts writeNewestMessage).
      activity: {
        channelId: "c1",
        organizationId: "org-a",
        busy: true,
        lastMessage: "Hi",
      },
    });
    expect(
      readMessage(
        JSON.stringify({
          channelId: "c1",
          lastMessage: null,
          lastMessageAt: "2026-12-06T09:00:00.000Z",
        }),
      ),
    ).toEqual({
      kind: "activity",
      activity: {
        channelId: "c1",
        lastMessage: null,
        lastMessageAt: "2026-12-06T09:00:00.000Z",
      },
    });
    // Another person's message in a shared conversation names them, which makes it unread (shared-copy/unread.ts).
    expect(
      readMessage(
        JSON.stringify({
          channelId: "c1",
          lastMessage: "Can you take the launch notes?",
          lastMessageAt: "2026-12-31T10:00:00.000Z",
          lastMessageAgentId: null,
          lastMessagePersonId: "user-ana",
        }),
      ),
    ).toEqual({
      kind: "activity",
      activity: {
        channelId: "c1",
        lastMessage: "Can you take the launch notes?",
        lastMessageAt: "2026-12-31T10:00:00.000Z",
        lastMessageBotId: null,
        lastMessagePersonId: "user-ana",
      },
    });
    // Anything but a string or null isn't said.
    expect(
      readMessage(JSON.stringify({ channelId: "c1", lastMessage: 5 })),
    ).toEqual({ kind: "activity", activity: { channelId: "c1" } });
    expect(
      readMessage(JSON.stringify({ channelId: "c1", deleted: true })),
    ).toEqual({
      kind: "activity",
      activity: { channelId: "c1", deleted: true },
    });
  });

  test("anything else is nothing, and never throws", () => {
    for (const data of [
      "null",
      "5",
      "[]",
      '"text"',
      "{not json",
      JSON.stringify({ hello: "there" }),
      JSON.stringify({ channelId: "" }),
      42,
      undefined,
    ])
      expect(readMessage(data)).toBeUndefined();
  });
});

/** A socket the test opens and drives. */
class FakeSocket implements EventsSocket {
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
  ) {}
  close() {
    this.closed = true;
  }
  /** What the app told the server on it. */
  sent: string[] = [];
  send(data: string) {
    this.sent.push(data);
  }
  /** The server says `message` on it. */
  hear(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

/** Lets the awaits in `open` run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function harness(
  options: {
    organizationId?: string;
    address?: () => Promise<{ path: string; organizationId: string } | null>;
    onScreen?: EventsDeps["onScreen"];
    /** Each wait's draw: 1 by default, the whole of its ceiling. */
    random?: () => number;
  } = {},
) {
  const sockets: FakeSocket[] = [];
  const waits: { ms: number; run: () => void; cancelled: boolean }[] = [];
  const heard: string[] = [];
  let front = true;
  let frontListener: ((inFront: boolean) => void) | undefined;
  const organizationId = options.organizationId ?? "org-a";
  const handlers: EventsHandlers = {
    onOpened: () => heard.push("opened"),
    onResync: () => heard.push("resync"),
    onUnavailable: () => heard.push("unavailable"),
    onActivity: (activity) => heard.push(`activity:${activity.channelId}`),
    onDataChanged: ({ changed, botId }) =>
      heard.push(`changed:${changed.join(",")}${botId ? `@${botId}` : ""}`),
    onShared: (frame) =>
      heard.push(`shared:${frame.kind}:${frame.conversationId}`),
  };
  const deps: EventsDeps = {
    address:
      options.address ??
      (async () => ({
        path: `/api/v2/organizations/${organizationId}/conversation-events`,
        organizationId,
      })),
    open(url, headers) {
      const socket = new FakeSocket(url, headers);
      sockets.push(socket);
      return socket;
    },
    accessToken: async () => "token-1",
    clientHeaders: () => ({ "OpenBot-Client": "mobile/1.2.0" }),
    server: "https://api.open.bot",
    inFront: () => front,
    onInFront(listener) {
      frontListener = listener;
      return () => {
        frontListener = undefined;
      };
    },
    later(run, ms) {
      const wait = { ms, run, cancelled: false };
      waits.push(wait);
      return () => {
        wait.cancelled = true;
      };
    },
    random: options.random ?? (() => 1),
    ...(options.onScreen ? { onScreen: options.onScreen } : {}),
  };
  const watch = watchEvents(handlers, deps);
  return {
    watch,
    sockets,
    waits,
    heard,
    setFront(inFront: boolean) {
      front = inFront;
      frontListener?.(inFront);
    },
    /** Runs the last wait that is still pending. */
    async runWait() {
      const wait = waits.filter((each) => !each.cancelled).at(-1);
      if (!wait) throw new Error("nothing waits");
      wait.cancelled = true;
      wait.run();
      await settle();
    },
  };
}

describe("the socket", () => {
  test("opens at the organization's address, asking for dataChanged and shared conversations, signed in with the access token on the upgrade", async () => {
    const h = harness();
    await settle();
    expect(h.sockets).toHaveLength(1);
    // Without the capabilities, the server sends no dataChanged and nothing of shared conversations (api/asyncapi.yaml).
    expect(h.sockets[0]?.url).toBe(
      "wss://api.open.bot/api/v2/organizations/org-a/conversation-events?capabilities=data-changed%20shared-conversations",
    );
    expect(h.sockets[0]?.headers).toEqual({
      "OpenBot-Client": "mobile/1.2.0",
      Authorization: "Bearer token-1",
    });
    h.watch.stop();
  });

  test("passes on a shared conversation's frames in its own organization only", async () => {
    const h = harness();
    await settle();
    const socket = h.sockets[0] as FakeSocket;
    socket.onopen?.();
    socket.hear({
      conversationId: "c1",
      organizationId: "org-a",
      turn: { messageId: "m1", botId: "b1", status: "queued" },
    });
    socket.hear({
      conversationId: "c1",
      organizationId: "org-b",
      typing: { personId: "p1", name: "Ada" },
    });
    socket.hear({
      conversationId: "c1",
      organizationId: "org-a",
      typing: { personId: "p1", name: "Ada" },
    });
    expect(h.heard).toEqual(["opened", "shared:turn:c1", "shared:typing:c1"]);
    h.watch.stop();
  });

  test("says to read again when it opens, then passes on what it hears", async () => {
    const h = harness();
    await settle();
    const socket = h.sockets[0] as FakeSocket;
    socket.onopen?.();
    socket.hear({ channelId: "c1", memberIds: ["ada"] });
    socket.hear({ changed: ["approvals"], organizationId: "org-a" });
    socket.hear({ changed: ["bots"], botId: "ada" });
    socket.hear({ resync: true });
    expect(h.heard).toEqual([
      "opened",
      "activity:c1",
      "changed:approvals",
      "changed:bots@ada",
      "resync",
    ]);
    h.watch.stop();
  });

  test("ignores what was said for another organization", async () => {
    const h = harness();
    await settle();
    const socket = h.sockets[0] as FakeSocket;
    socket.hear({ channelId: "c1", organizationId: "org-b" });
    socket.hear({ changed: ["needsYou"], organizationId: "org-b" });
    expect(h.heard).toEqual([]);
    h.watch.stop();
  });

  test("one that can't open says once to read without it, and tries again, waiting longer each time", async () => {
    const h = harness();
    await settle();
    (h.sockets[0] as FakeSocket).onerror?.();
    expect(h.heard).toEqual(["unavailable"]);
    expect(h.waits.at(-1)?.ms).toBe(RETRY_MS[0]);
    await h.runWait();
    expect(h.sockets).toHaveLength(2);
    (h.sockets[1] as FakeSocket).onclose?.();
    expect(h.heard).toEqual(["unavailable"]);
    expect(h.waits.at(-1)?.ms).toBe(RETRY_MS[1]);
    await h.runWait();
    // Open again: the waits start over.
    (h.sockets[2] as FakeSocket).onopen?.();
    (h.sockets[2] as FakeSocket).onclose?.();
    expect(h.waits.at(-1)?.ms).toBe(RETRY_MS[0]);
    h.watch.stop();
  });

  test("never waits longer than the last wait", async () => {
    const h = harness();
    await settle();
    for (let i = 0; i < RETRY_MS.length + 3; i++) {
      (h.sockets.at(-1) as FakeSocket).onerror?.();
      await h.runWait();
    }
    expect(Math.max(...h.waits.map((wait) => wait.ms))).toBe(RETRY_MS.at(-1));
    h.watch.stop();
  });

  test("waits a random time under each wait, so phones a deploy cut off don't all open again at once", async () => {
    const h = harness({ random: () => 0.25 });
    await settle();
    (h.sockets[0] as FakeSocket).onerror?.();
    expect(h.waits.at(-1)?.ms).toBe((RETRY_MS[0] ?? 0) / 4);
    await h.runWait();
    (h.sockets[1] as FakeSocket).onclose?.();
    expect(h.waits.at(-1)?.ms).toBe((RETRY_MS[1] ?? 0) / 4);
    h.watch.stop();
  });

  test("closes in the background, and opens again in front, where it says to read again", async () => {
    const h = harness();
    await settle();
    (h.sockets[0] as FakeSocket).onopen?.();
    h.setFront(false);
    expect(h.sockets[0]?.closed).toBe(true);
    // Its closing is not a failure: nothing waits to open it in the background.
    expect(h.waits.filter((wait) => !wait.cancelled)).toHaveLength(0);
    h.setFront(true);
    await settle();
    expect(h.sockets).toHaveLength(2);
    (h.sockets[1] as FakeSocket).onopen?.();
    expect(h.heard).toEqual(["opened", "opened"]);
    h.watch.stop();
  });

  test("put in the background while it was opening, it doesn't open", async () => {
    let answer: (value: { path: string; organizationId: string }) => void =
      () => {};
    const h = harness({
      address: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    h.setFront(false);
    answer({ path: "/x", organizationId: "org-a" });
    await settle();
    expect(h.sockets).toHaveLength(0);
    h.watch.stop();
  });

  test("somebody in no organization has no socket, and it isn't asked again on a timer", async () => {
    const h = harness({ address: async () => null });
    await settle();
    expect(h.sockets).toHaveLength(0);
    expect(h.waits).toHaveLength(0);
    expect(h.heard).toEqual([]);
    h.watch.stop();
  });

  test("restart opens it again at once, as for another organization", async () => {
    const h = harness();
    await settle();
    h.watch.restart();
    await settle();
    expect(h.sockets[0]?.closed).toBe(true);
    expect(h.sockets).toHaveLength(2);
    h.watch.stop();
  });

  test("stopped, it closes and opens nothing more", async () => {
    const h = harness();
    await settle();
    h.watch.stop();
    expect(h.sockets[0]?.closed).toBe(true);
    h.setFront(true);
    await settle();
    expect(h.sockets).toHaveLength(1);
  });
});

describe("working in another organization", () => {
  const listed = [{ id: "org-a", active: true }, { id: "org-b" }];

  test("is said when the same person picks another, and not on their first answer", async () => {
    const moves: string[] = [];
    const choice = createOrganizationChoice(
      async () => listed,
      undefined,
      () => "ada",
      (id) => moves.push(id),
    );
    expect(await choice.current("token-1")).toBe("org-a");
    expect(moves).toEqual([]);
    await choice.choose("org-b", "token-1");
    expect(moves).toEqual(["org-b"]);
    // The same again is no move.
    await choice.choose("org-b", "token-1");
    expect(moves).toEqual(["org-b"]);
  });

  test("is not said for another person signing in", async () => {
    const moves: string[] = [];
    let person = "ada";
    let organizations = listed;
    const choice = createOrganizationChoice(
      async () => organizations,
      undefined,
      () => person,
      (id) => moves.push(id),
    );
    await choice.current("token-ada");
    person = "grace";
    organizations = [{ id: "org-c", active: true }];
    expect(await choice.current("token-grace")).toBe("org-c");
    expect(moves).toEqual([]);
  });

  test("is said when the one they worked in went, and another of theirs took its place", async () => {
    const moves: string[] = [];
    let organizations = listed;
    const choice = createOrganizationChoice(
      async () => organizations,
      undefined,
      () => "ada",
      (id) => moves.push(id),
    );
    await choice.current("token-1");
    organizations = [{ id: "org-b" }];
    expect(await choice.gone("org-a", "token-1")).toBe(true);
    expect(await choice.current("token-1")).toBe("org-b");
    expect(moves).toEqual(["org-b"]);
  });
});

describe("what is on screen, told to the server", () => {
  /** The phone's own record of the conversation on screen (src/on-screen.ts), as live-updates.ts hands it. */
  const onScreen: EventsDeps["onScreen"] = {
    conversations: () => {
      const shown = shownConversation();
      return shown ? [shown] : [];
    },
    onChange: onShownConversation,
  };
  const views = (socket: FakeSocket) =>
    socket.sent.map((data) => JSON.parse(data));

  test("as the socket opens, and each time the conversation on screen changes, never the same twice", async () => {
    const leaveFirst = showConversation("c1");
    const h = harness({ onScreen });
    await settle();
    const socket = h.sockets[0] as FakeSocket;
    // Nothing before it opens: there is nobody to tell.
    expect(socket.sent).toEqual([]);
    socket.onopen?.();
    expect(views(socket)).toEqual([
      { type: "conversationView", conversationIds: ["c1"], visible: true },
    ]);
    // Back to the list, then into another conversation.
    leaveFirst();
    const leaveSecond = showConversation("c2");
    showConversation("c2");
    expect(views(socket).slice(1)).toEqual([
      { type: "conversationView", conversationIds: [], visible: true },
      { type: "conversationView", conversationIds: ["c2"], visible: true },
    ]);
    leaveSecond();
    h.watch.stop();
    // Stopped: no longer told.
    showConversation("c3")();
    expect(socket.sent).toHaveLength(4);
  });

  test("the app in the background closes the socket; back in front, the new socket is told again", async () => {
    const leave = showConversation("c1");
    const h = harness({ onScreen });
    await settle();
    (h.sockets[0] as FakeSocket).onopen?.();
    h.setFront(false);
    expect((h.sockets[0] as FakeSocket).closed).toBe(true);
    h.setFront(true);
    await settle();
    const again = h.sockets[1] as FakeSocket;
    again.onopen?.();
    expect(views(again)).toEqual([
      { type: "conversationView", conversationIds: ["c1"], visible: true },
    ]);
    leave();
    h.watch.stop();
  });
});
