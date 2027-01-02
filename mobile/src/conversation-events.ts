/**
 * What changed for the signed-in person, as it happens: the conversationEvents channel of api/asyncapi.yaml, one socket
 * in the organization they work in. A conversation's activity (a message, a Bot starting or finishing, a rename, a pin,
 * a removal), `dataChanged` (their approvals, what needs them, the Bots, a Bot's Activity, the routines, a Bot's
 * computer), which the server sends only to a socket opened with the capability `data-changed`, and `resync` when the
 * server lost changes it can't send again. The server replays nothing: what changed while the socket was closed was
 * said to nobody, so each time it opens, the app reads again what it shows.
 *
 * The app says one thing back: which conversation is on screen (`conversationView`), as the socket opens and each time
 * it changes, so the server counts a Bot's run as watched only while its own conversation is in front of the person.
 * The socket is open only while the app is in front, so a phone in the background watches nothing.
 *
 * It closes while the app is in the background (a phone drops it anyway) and opens again when the app is back, which
 * is when the app reads everything again. A socket that drops is opened again, waiting longer each time it fails. The
 * server pings it, and the phone's socket answers, so a quiet socket stays open.
 *
 * An OpenBot without this socket, or a socket that can't open, leaves the app reading when it opens, when it comes
 * back to the front, on a pull and on the person's own changes: `onUnavailable` says when to.
 *
 * Everything it reaches the app and the phone through is handed to it ({@link EventsDeps}); ./live-updates.ts hands it
 * the real ones. It imports nothing from the phone, so it can be tested without one.
 */
import {
  readSharedFrame,
  type SharedLiveFrame,
} from "./shared-conversation/live";
import { fullJitter } from "./shared-copy/retry-wait";

/** A conversation's activity, as much of it as the app reads. */
export type ConversationActivity = {
  channelId: string;
  organizationId?: string;
  deleted?: boolean;
  /** A shared conversation: deleted, or the person taken out of it, the screen that has it open says so in place. */
  shared?: boolean;
  busy?: boolean;
  /** Its newest message on one line, or null when it has none; absent when the message didn't say. */
  lastMessage?: string | null;
  /** When the newest message was written; absent when the message didn't say. */
  lastMessageAt?: string | null;
  /**
   * The Bot that wrote the newest message, or null when a person did (the socket's `lastMessageAgentId`); absent when
   * the message didn't say. Whether the conversation is unread turns on it (shared-copy/unread.ts).
   */
  lastMessageBotId?: string | null;
  /**
   * The person who wrote the newest message when it is somebody other than the signed-in person (the socket's
   * `lastMessagePersonId`), which makes the conversation unread too; null for a Bot's, their own, or a notice. Absent
   * when the message didn't say, which a server older than it never does.
   */
  lastMessagePersonId?: string | null;
};

/** A string, or null, as the message carries it; anything else is not said. */
const stringOrNull = (value: unknown): string | null | undefined =>
  typeof value === "string" || value === null ? value : undefined;

/** `dataChanged`: what changed, by kind, and the Bot it is about when it is about one. */
export type DataChanged = { changed: string[]; botId?: string };

export type EventsHandlers = {
  /** The socket opened, at `openedAt`: read again what was read before it, as nobody said what changed meanwhile. */
  onOpened(openedAt: number): void;
  /** The server lost changes it can't send again: read everything again. */
  onResync(): void;
  onActivity(activity: ConversationActivity): void;
  onDataChanged(change: DataChanged): void;
  /** A shared conversation's turn, who has it open, or who is typing in it (./shared-conversation/live.ts). */
  onShared?(frame: SharedLiveFrame): void;
  /** The socket couldn't open since the app came to the front: read again what may have changed, without it. */
  onUnavailable(): void;
};

/** The part of a socket used here. React Native's WebSocket is one. */
export type EventsSocket = {
  close(): void;
  send(data: string): void;
  onopen: (() => void) | null;
  onmessage: ((message: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
};

export type EventsDeps = {
  /**
   * The socket's path in the organization the person works in now, and that organization. Null when there is none to
   * open: the person is in no organization. It isn't asked again until the app comes back to the front or `restart`.
   */
  address(): Promise<{ path: string; organizationId: string } | null>;
  /** Opens a socket with headers on the upgrade, as React Native's WebSocket does: how the access token reaches it. */
  open(url: string, headers: Record<string, string>): EventsSocket;
  accessToken(): Promise<string | null>;
  /** The headers every request names the app with. */
  clientHeaders(): Record<string, string>;
  /** The API's address. */
  server: string;
  /** Whether the app is in front, and word when that changes. */
  inFront(): boolean;
  onInFront(listener: (inFront: boolean) => void): () => void;
  /** Waits, as setTimeout does. Handed in so a test can run the waits at once. */
  later?(run: () => void, ms: number): () => void;
  /** A draw in [0, 1) for each wait before opening again (`fullJitter`). Math.random unless a test hands its own. */
  random?(): number;
  /**
   * The conversations on screen now (./on-screen.ts), and word when they change: told to the server on the socket
   * (`conversationView`). Absent, the app says nothing, and the server counts it as watching every conversation.
   */
  onScreen?: {
    conversations(): readonly string[];
    onChange(listener: () => void): () => void;
  };
};

/** What the app tells the server it has on screen (`conversationView` in api/asyncapi.yaml). */
export function conversationView(
  conversationIds: readonly string[],
  visible: boolean,
): string {
  return JSON.stringify({
    type: "conversationView",
    conversationIds: [...conversationIds],
    visible,
  });
}

/** The socket's path under the organization's address. */
export const EVENTS_PATH = "/conversation-events";

/**
 * What the app reads on the socket, as its `capabilities` query names it (api/asyncapi.yaml), separated by spaces:
 * `dataChanged`, and shared conversations (their activity, a Bot's turn, who has one open, who is typing), which the
 * server tells no socket about that doesn't ask. Releases up to v0.0.7 read every message there as a conversation's,
 * so a server sends each only to a socket that asks. A server from before them sends none, and the app reads when it
 * opens, comes to the front, and on a pull.
 */
export const CAPABILITIES = "data-changed shared-conversations";

/**
 * The longest to wait before opening a dropped socket again, growing to the last. Each wait is drawn at random up to
 * it (`fullJitter`): a deploy drops every phone's socket at once, and they mustn't all come back at once.
 */
export const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000];

/** One message off the socket, as the app reads it, or nothing for one it doesn't know. */
export function readMessage(
  data: unknown,
):
  | { kind: "resync" }
  | { kind: "changed"; change: DataChanged; organizationId?: string }
  | { kind: "activity"; activity: ConversationActivity }
  | { kind: "shared"; frame: SharedLiveFrame; organizationId: string }
  | undefined {
  if (typeof data !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return undefined;
  }
  // JSON.parse answers `null` and numbers too.
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return undefined;
  const message = parsed as Record<string, unknown>;
  if (message.resync === true) return { kind: "resync" };
  const organizationId =
    typeof message.organizationId === "string"
      ? message.organizationId
      : undefined;
  if (Array.isArray(message.changed)) {
    const changed = message.changed.filter(
      (kind): kind is string => typeof kind === "string",
    );
    if (!changed.length) return undefined;
    return {
      kind: "changed",
      change: {
        changed,
        ...(typeof message.botId === "string" && message.botId
          ? { botId: message.botId }
          : {}),
      },
      ...(organizationId ? { organizationId } : {}),
    };
  }
  if (typeof message.channelId === "string" && message.channelId) {
    const lastMessage = stringOrNull(message.lastMessage);
    const lastMessageAt = stringOrNull(message.lastMessageAt);
    const lastMessageBotId = stringOrNull(message.lastMessageAgentId);
    const lastMessagePersonId = stringOrNull(message.lastMessagePersonId);
    return {
      kind: "activity",
      activity: {
        channelId: message.channelId,
        ...(organizationId ? { organizationId } : {}),
        ...(message.deleted === true ? { deleted: true } : {}),
        ...(message.shared === true ? { shared: true } : {}),
        ...(typeof message.busy === "boolean" ? { busy: message.busy } : {}),
        ...(lastMessage !== undefined ? { lastMessage } : {}),
        ...(lastMessageAt !== undefined ? { lastMessageAt } : {}),
        ...(lastMessageBotId !== undefined ? { lastMessageBotId } : {}),
        ...(lastMessagePersonId !== undefined ? { lastMessagePersonId } : {}),
      },
    };
  }
  // A shared conversation's frames carry no channelId, so a release from before them never reads one as activity.
  const shared = readSharedFrame(message);
  if (shared) return { kind: "shared", ...shared };
  return undefined;
}

/**
 * Hear what changes for the signed-in person until `stop`. `restart` closes the socket and opens it again at once: the
 * person works in another organization now, and the socket is the organization's.
 */
export function watchEvents(
  handlers: EventsHandlers,
  deps: EventsDeps,
): { stop(): void; restart(): void } {
  const wait =
    deps.later ??
    ((run: () => void, ms: number) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });
  let socket: EventsSocket | undefined;
  let stopped = false;
  let tries = 0;
  /** Whether the app was told the socket couldn't open, since it came to the front. Told once each time. */
  let toldUnavailable = false;
  let cancelRetry: (() => void) | undefined;
  /** Each opening, so an answer for an earlier one is dropped. */
  let attempt = 0;
  /** The socket that has opened, which can be told what is on screen. */
  let speaking: EventsSocket | undefined;
  /** What it was last told, so the same view is not told twice. */
  let told: string | undefined;

  /** Tell the open socket what is on screen, when that changed since it was last told. */
  const tellView = () => {
    if (!speaking || !deps.onScreen) return;
    const view = conversationView(
      deps.onScreen.conversations(),
      deps.inFront(),
    );
    if (view === told) return;
    told = view;
    try {
      speaking.send(view);
    } catch {
      // A socket closing as it is told: the next one is told as it opens.
    }
  };
  const leaveScreen = deps.onScreen?.onChange(tellView);

  const close = () => {
    attempt += 1;
    cancelRetry?.();
    cancelRetry = undefined;
    speaking = undefined;
    told = undefined;
    const open = socket;
    socket = undefined;
    if (open) {
      open.onopen = open.onmessage = open.onerror = open.onclose = null;
      try {
        open.close();
      } catch {}
    }
  };

  const failed = () => {
    close();
    if (stopped || !deps.inFront()) return;
    if (!toldUnavailable) {
      toldUnavailable = true;
      handlers.onUnavailable();
    }
    const ms = fullJitter(
      RETRY_MS[Math.min(tries, RETRY_MS.length - 1)] ?? 0,
      (deps.random ?? Math.random)(),
    );
    tries += 1;
    cancelRetry = wait(() => {
      cancelRetry = undefined;
      void open();
    }, ms);
  };

  async function open() {
    if (stopped || socket || !deps.inFront()) return;
    const mine = ++attempt;
    let address: { path: string; organizationId: string } | null;
    let bearer: string | null;
    try {
      address = await deps.address();
      bearer = address ? await deps.accessToken() : null;
    } catch {
      if (mine === attempt) failed();
      return;
    }
    // Closed, stopped, sent to the background or opened again on the way.
    if (mine !== attempt || stopped || socket || !deps.inFront()) return;
    // Nowhere to open it, or nobody to open it for.
    if (!address || !bearer) return;
    const where = address;
    const url = `${deps.server.replace(/^http/, "ws").replace(/\/+$/, "")}${where.path}${where.path.includes("?") ? "&" : "?"}capabilities=${encodeURIComponent(CAPABILITIES)}`;
    const opened = deps.open(url, {
      ...deps.clientHeaders(),
      Authorization: `Bearer ${bearer}`,
    });
    socket = opened;
    const ours = (organizationId?: string) =>
      !organizationId || organizationId === where.organizationId;
    opened.onopen = () => {
      tries = 0;
      speaking = opened;
      tellView();
      handlers.onOpened(Date.now());
    };
    opened.onmessage = (message) => {
      const read = readMessage(message.data);
      if (!read) return;
      if (read.kind === "resync") handlers.onResync();
      else if (read.kind === "changed") {
        if (ours(read.organizationId)) handlers.onDataChanged(read.change);
      } else if (read.kind === "shared") {
        if (ours(read.organizationId)) handlers.onShared?.(read.frame);
      } else if (ours(read.activity.organizationId))
        handlers.onActivity(read.activity);
    };
    opened.onerror = () => failed();
    opened.onclose = () => failed();
  }

  const leaveFront = deps.onInFront((inFront) => {
    if (inFront) {
      toldUnavailable = false;
      tries = 0;
      void open();
    } else close();
  });
  void open();
  return {
    stop() {
      stopped = true;
      leaveFront();
      leaveScreen?.();
      close();
    },
    restart() {
      close();
      tries = 0;
      toldUnavailable = false;
      void open();
    },
  };
}
