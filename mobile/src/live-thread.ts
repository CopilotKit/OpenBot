/**
 * A conversation, live: the Bot's runs as they happen, over the threadStream channel of api/asyncapi.yaml.
 *
 * The server hands out a join token for the conversation (createConversationJoinToken), which opens one socket once,
 * for about half a minute; the socket speaks Phoenix Channels v2, every frame `[join ref, ref, topic, event, payload]`.
 * The gateway replays what the thread holds, says `replay_complete`, then sends events as they happen. Every event
 * carries an id, so a socket that drops is opened again with a new token and the last id drawn, and an id already
 * drawn is dropped.
 *
 * Live is an extra, never a need: the conversation's messages are also read again when the conversation events socket
 * says it moved (./live-updates.ts), when the app comes back to the front, and on a pull. So a server that has no join
 * tokens (older than the operation) or a socket that can't be held is quietly given up on, and nothing on screen says
 * so.
 *
 * Everything it reaches the app and the phone through is handed to it ({@link LiveDeps}); ./watch-conversation.ts hands
 * it the real ones.
 */
import type { ConversationJoinToken } from "./api/generated/model";
import {
  FIRST_RUN_WAITS_MS,
  firstRunWaitMs,
  type RunStatusForJoin,
  runStatusUnserved,
  threadToJoin,
} from "./shared-copy/live-join";
import { fullJitter } from "./shared-copy/retry-wait";
import { lastRunStopped } from "./shared-copy/turn-stopped";

/** One AG-UI event as the gateway sends it: a type, and whatever members that type has. */
export type LiveEvent = {
  type: string;
  metadata?: { cpki_event_id?: string };
  [member: string]: unknown;
};

export type LiveHandlers = {
  /** A run's event. `replayed` is true for what the thread held before this socket joined. */
  onEvent(event: LiveEvent, replayed: boolean): void;
  /** The replay is over: what follows is live. `runId` is the run in progress when the token was made, if any. */
  onCaughtUp(runId: string | null): void;
  /** The gateway says no run is in progress in the thread (`stream_idle`), as after a run ends. */
  onIdle?(): void;
  /**
   * The conversation's last run failed, and this is what the conversation said when it did. The messages hold no
   * failure, and a run that ended before the socket joined isn't drawn, so a conversation opened again said nothing of
   * a run its provider refused. Never called once the person has sent again or another run has started.
   */
  onLastRunFailed?(runId: string, message: string): void;
  /**
   * The conversation's last run was stopped before it finished (the server keeps it as `cancelled`), by the person's
   * Stop or on the server. Said before the socket joins, so it is never said once another run has started.
   */
  onLastRunStopped?(runId: string): void;
};

/** The socket answered nothing for this long: it is dead, and opened again. The gateway's own timeout. */
const HEARTBEAT_MS = 25_000;
/**
 * The longest to wait before opening a dropped socket again, growing to the last. Each wait is drawn at random up to
 * it (`fullJitter`): a deploy drops every phone's socket at once, and they mustn't all come back at once.
 */
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/**
 * After a message is sent, the ceilings of the waits before reading the run status again while there is nothing to
 * join yet: the Bot's run starts a moment after the message is taken, and until it has there is no thread. Read a few
 * times over the first seconds, each wait drawn under its ceiling, so the reply to a conversation's first message is
 * watched from its start (shared/live-join.ts).
 */
const JOIN_SOON_MS = FIRST_RUN_WAITS_MS;
/** Statuses that mean this server will never give this conversation a join token: stop asking. */
const NEVER = new Set([404, 405, 501]);
/**
 * The API's code for a conversation with no single thread to join: a group, or a shared conversation asked for without
 * naming a Bot. It comes with the same status (409) as a Bot that hasn't started yet (CONVERSATION_NOT_STARTED), and
 * only that one is worth asking again. A server that sends no code is read as "not started", as it always was.
 */
const NOT_JOINABLE = "CONVERSATION_NOT_JOINABLE";

/** The socket's address: the REST answer's clientUrl, on this server when it is a path, ending in /websocket. */
export function socketAddress(
  token: Pick<ConversationJoinToken, "joinToken" | "realtime">,
  server: string,
): { url: string; ours: boolean } {
  const base = token.realtime.clientUrl.replace(/\/+$/, "");
  const query = `join_token=${encodeURIComponent(token.joinToken)}&vsn=2.0.0`;
  const serverWs = server.replace(/^http/, "ws").replace(/\/+$/, "");
  if (base.startsWith("/"))
    return { url: `${serverWs}${base}/websocket?${query}`, ours: true };
  const url = `${base}/websocket?${query}`;
  return { url, ours: url.startsWith(`${serverWs}/`) };
}

type Frame = [string | null, string | null, string, string, unknown];

function parse(data: unknown): Frame | undefined {
  if (typeof data !== "string") return undefined;
  try {
    const frame: unknown = JSON.parse(data);
    return Array.isArray(frame) && frame.length === 5
      ? (frame as Frame)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The part of a socket used here. React Native's WebSocket is one. */
export type LiveSocket = {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((message: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
};

/** What the socket reaches the app and the phone through. */
export type LiveDeps = {
  /** The conversation's join token (createConversationJoinToken); a refusal carries the HTTP status as `status`, and
   * the API's problem code as `code` when the server gave one. */
  joinToken(conversationId: string): Promise<ConversationJoinToken>;
  /**
   * The conversation's run status (getConversationRunStatus): asked before the token, which a conversation no Bot has
   * run in yet refuses (409). "No run yet" is its ordinary answer. Left out, the token is asked for straight away.
   */
  runStatus?(conversationId: string): Promise<RunStatusForJoin>;
  /** Why a run failed, as the conversation said it when it did, or null when the server doesn't say. */
  whyFailed?(conversationId: string, runId: string): Promise<string | null>;
  /** Opens a socket with headers on the upgrade, as React Native's WebSocket does: how the access token reaches it. */
  open(url: string, headers: Record<string, string>): LiveSocket;
  accessToken(): Promise<string | null>;
  /** The headers every request names the app with. */
  clientHeaders(): Record<string, string>;
  /** The API's address. */
  server: string;
  /** Whether the app is in front, and word when that changes. */
  inFront(): boolean;
  onInFront(listener: (inFront: boolean) => void): () => void;
  /** {@link JOIN_SOON_MS}, for a test that can't wait seconds. */
  joinSoonMs?: readonly number[];
};

const statusOf = (error: unknown): number | undefined =>
  typeof error === "object" &&
  error !== null &&
  typeof (error as { status?: unknown }).status === "number"
    ? (error as { status: number }).status
    : undefined;

/** Whether asking again can never be answered with a token, by the refusal's code first and then its status. */
const isFinal = (error: unknown): boolean => {
  if ((error as { code?: unknown } | null)?.code === NOT_JOINABLE) return true;
  const status = statusOf(error);
  return status !== undefined && NEVER.has(status);
};

/**
 * Watch a conversation's runs until `stop`. Opens again after a drop, and closes while the app is in the background (a
 * phone drops it anyway), opening again when it is back. A conversation no Bot has run in yet has nothing to join: the
 * screen calls `reconnect` once a message is sent, and the token is then asked for until the run it started is there.
 */
export function watchConversation(
  conversationId: string,
  handlers: LiveHandlers,
  deps: LiveDeps,
): { stop(): void; reconnect(): void } {
  let socket: LiveSocket | undefined;
  let stopped = false;
  let given = false;
  let tries = 0;
  let lastSeen: string | null = null;
  const drawn = new Set<string>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;
  let ref = 0;
  const joinSoon = deps.joinSoonMs ?? JOIN_SOON_MS;
  // Counts what puts an old failure away: a run that starts, and a message sent.
  let turns = 0;
  // The runs already asked about: a socket opened again asks nothing more of them.
  const explained = new Set<string>();
  /*
   * How the thread's last run ended, as the server keeps it: a run that failed says why, and one that was stopped says
   * so quietly, as a stop heard live does (shared/turn-stopped.ts). A conversation opened again after its run was
   * stopped said nothing here, where the web app said the turn was stopped. Only for the run the conversation was
   * opened on: once the person has sent again or a run has started (`turns`), the server's last run is one their message
   * has put away, or one this socket heard itself.
   */
  const explain = async ({ runId, lastRun }: ConversationJoinToken) => {
    if (runId || !lastRun || explained.has(lastRun.id) || turns > 0) return;
    const at = turns;
    if (lastRunStopped(lastRun)) {
      explained.add(lastRun.id);
      handlers.onLastRunStopped?.(lastRun.id);
      return;
    }
    if (lastRun.outcome !== "failed") return;
    explained.add(lastRun.id);
    const said = await deps
      .whyFailed?.(conversationId, lastRun.id)
      .catch(() => null);
    if (said && !stopped && at === turns)
      handlers.onLastRunFailed?.(lastRun.id, said);
  };
  // How many times a "nothing to join yet" has been asked through since a message was sent: none until one is.
  let soon = joinSoon.length;

  const close = () => {
    if (beat) clearInterval(beat);
    beat = undefined;
    if (retry) clearTimeout(retry);
    retry = undefined;
    const open = socket;
    socket = undefined;
    if (open) {
      open.onopen = open.onmessage = open.onerror = open.onclose = null;
      try {
        open.close();
      } catch {}
    }
  };

  const later = () => {
    close();
    if (stopped || given) return;
    const wait = fullJitter(
      RETRY_MS[Math.min(tries, RETRY_MS.length - 1)] ?? 0,
    );
    tries += 1;
    retry = setTimeout(() => void open(), wait);
  };

  // No Bot has run here yet: nothing to join until a message is sent, which opens it again. Just after one is sent the
  // run may not have started: asked again shortly, a few times.
  const notYet = () => {
    // Drawn under its ceiling, as the web app draws it: phones that sent together don't read together.
    const wait = firstRunWaitMs(soon, joinSoon);
    if (wait === undefined) return;
    soon += 1;
    retry = setTimeout(() => void open(), wait);
  };

  /** Whether the status read says there is a thread to join; a server without the read is asked for the token. */
  const ready = async (): Promise<boolean | "failed"> => {
    if (!deps.runStatus) return true;
    try {
      return threadToJoin(await deps.runStatus(conversationId));
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (
        runStatusUnserved(
          statusOf(error),
          typeof code === "string" ? code : undefined,
        )
      )
        return true;
      if (statusOf(error) === 404) {
        given = true;
        return false;
      }
      return "failed";
    }
  };

  async function open() {
    if (stopped || given || socket) return;
    if (!deps.inFront()) return;
    const canJoin = await ready();
    if (stopped || given || socket) return;
    if (canJoin === "failed") {
      later();
      return;
    }
    if (!canJoin) {
      notYet();
      return;
    }
    let token: ConversationJoinToken;
    try {
      token = await deps.joinToken(conversationId);
    } catch (error) {
      if (isFinal(error)) {
        given = true;
        return;
      }
      // Refused as not started after all (a server that answered no status): the same as no thread yet.
      if (statusOf(error) === 409) {
        notYet();
        return;
      }
      later();
      return;
    }
    if (!stopped) void explain(token);
    // Stopped, opened again, or sent to the background on the way: a socket opened now would be left open behind it.
    if (stopped || socket || !deps.inFront()) return;
    const { url, ours } = socketAddress(token, deps.server);
    const bearer = ours ? await deps.accessToken() : null;
    if (stopped || socket || !deps.inFront()) return;
    const headers: Record<string, string> = { ...deps.clientHeaders() };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const topic = token.realtime.topic;
    const joinRef = String(++ref);
    let replaying = true;
    const opened = deps.open(url, headers);
    socket = opened;
    const send = (frame: Frame) => opened.send(JSON.stringify(frame));
    let heard = Date.now();
    opened.onopen = () => {
      send([
        joinRef,
        joinRef,
        topic,
        "phx_join",
        lastSeen ? { last_seen_event_id: lastSeen } : {},
      ]);
      beat = setInterval(() => {
        if (Date.now() - heard > HEARTBEAT_MS * 2) return later();
        send([null, String(++ref), "phoenix", "heartbeat", {}]);
      }, HEARTBEAT_MS);
    };
    opened.onmessage = (message) => {
      heard = Date.now();
      const frame = parse(message.data);
      if (!frame || frame[2] !== topic) return;
      const [, , , event, payload] = frame;
      if (event === "phx_reply") {
        const status = (payload as { status?: string } | null)?.status;
        if (status === "error") later();
        else {
          tries = 0;
          soon = joinSoon.length;
        }
        return;
      }
      if (event === "ag_ui_event") {
        const live = payload as LiveEvent | null;
        if (!live || typeof live.type !== "string") return;
        const id = live.metadata?.cpki_event_id;
        if (id) {
          if (drawn.has(id)) return;
          drawn.add(id);
          lastSeen = id;
        }
        if (live.type === "RUN_STARTED" && !replaying) turns += 1;
        handlers.onEvent(live, replaying);
        return;
      }
      if (event === "replay_complete") {
        replaying = false;
        handlers.onCaughtUp(token.runId);
        return;
      }
      if (event === "stream_idle") {
        handlers.onIdle?.();
        return;
      }
      // Its time is up, its replay failed, or its topic failed or closed: open it again with a new token.
      if (
        event === "expired" ||
        event === "replay_failed" ||
        event === "phx_error" ||
        event === "phx_close"
      )
        later();
    };
    opened.onerror = () => later();
    opened.onclose = () => later();
  }

  const leaveFront = deps.onInFront((inFront) => {
    if (inFront) void open();
    else close();
  });
  void open();
  return {
    stop() {
      stopped = true;
      leaveFront();
      close();
    },
    reconnect() {
      turns += 1;
      if (!socket) {
        tries = 0;
        soon = 0;
        if (retry) clearTimeout(retry);
        retry = undefined;
        void open();
      }
    },
  };
}
