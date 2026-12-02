/**
 * Whether the socket a run's events come down has gone, so the run can be joined again with a fresh
 * join token instead of waiting for the socket to come back on the one it has spent.
 *
 * A JOIN TOKEN OPENS ONE SOCKET, ONCE. The thread's gateway takes the token as the socket opens and
 * refuses it after that (Intelligence's `RealtimeGateway.Client.Socket`, and the API says so of a
 * conversation's join token). CopilotKit's Intelligence agent opens its Phoenix socket with the token
 * in the socket's address, so every reconnect after a drop offers the spent token and is refused. It
 * asks for a fresh one only after five refusals in a row, and never when the socket stops trying:
 * Phoenix doesn't reconnect a page that is hidden, and a connection attempt that hangs is never
 * refused at all.
 *
 * FOUND BY THE NIGHTLY SOAK against Intelligence staging. In Chromium, a page in view had its sockets
 * dropped part way through a long reply: it never joined the thread again, and the reply read whole
 * only when the 45-second quiet watch asked about the run, 28 seconds after the run had ended. In
 * WebKit, a page hidden with no network and shown again before the network came back made three
 * tries while there was no network and none after, and the reply stalled part way for the whole
 * quiet period.
 *
 * So the page watches the socket itself. A socket that was open and has gone, one that has not
 * opened for a while, or the browser coming back online, is trouble (`watch`), and the quiet watch
 * asks the server about the run a moment later (`watchQuietRun`'s `realtime`): a run going that has
 * not been heard since is joined again, which asks for a fresh token. A socket that comes back by
 * itself and brings the run is heard, and nothing is joined again.
 */

/** The part of a Phoenix socket read here. */
type RealtimeSocket = { isConnected: () => boolean };

/**
 * The socket the agent's thread stream goes over now, when it has one. The app's agents are
 * CopilotKit's runtime proxy, whose Intelligence agent (`delegate`) holds the socket of the stream
 * it has open (`socket`); an Intelligence agent used directly holds its own.
 */
export function realtimeSocketOf(agent: unknown): RealtimeSocket | null {
  if (!agent || typeof agent !== "object") return null;
  const delegate = (agent as { delegate?: unknown }).delegate ?? agent;
  if (!delegate || typeof delegate !== "object") return null;
  const socket = (delegate as { socket?: unknown }).socket;
  return socket &&
    typeof socket === "object" &&
    typeof (socket as RealtimeSocket).isConnected === "function"
    ? (socket as RealtimeSocket)
    : null;
}

/**
 * How long after an open socket is seen gone it is trouble. A socket that drops can't come back on
 * its spent token, so there is nothing to wait for but the poll that saw it.
 */
export const DROPPED_TROUBLE_MS = 0;

/**
 * How long a socket may be without opening before that is trouble: a run's socket opens a moment
 * after the run is sent, and on a slow network a moment can be a few seconds.
 */
export const UNOPENED_TROUBLE_MS = 5_000;

/** How often trouble is said again while the socket stays gone. */
export const TROUBLE_AGAIN_MS = 5_000;

/** How often the socket is looked at. */
export const REALTIME_POLL_MS = 250;

/** What the quiet watch is given: how to hear of trouble, and whether it is still there. */
export type RealtimeTrouble = {
  /** Calls `trouble` each time the socket is found gone, and returns how to stop. */
  watch: (trouble: () => void) => () => void;
  /** Whether the socket is gone now. */
  down: () => boolean;
};

/**
 * Trouble on the socket of `agent`'s thread stream: an open socket gone, a socket that has not
 * opened within {@link UNOPENED_TROUBLE_MS}, again each {@link TROUBLE_AGAIN_MS} while it stays so,
 * and the browser coming back online while it is so. Never while the page is hidden: Phoenix doesn't
 * reconnect a hidden page, and the page shown again is looked at at once.
 */
export function realtimeTrouble(
  agent: unknown,
  options: {
    socketOf?: (agent: unknown) => RealtimeSocket | null;
    pollMs?: number;
    unopenedMs?: number;
    againMs?: number;
  } = {},
): RealtimeTrouble {
  const socketOf = options.socketOf ?? realtimeSocketOf;
  /*
   * NO SOCKET IS NOT A SOCKET GONE. A run over the plain event stream has none, and a stream between
   * two sockets (the run over, or the join asking for its token) has none for a moment: nothing is
   * said of either. A socket that drops stays the stream's while it tries to come back.
   */
  const down = () => {
    const socket = socketOf(agent);
    return socket !== null && !socket.isConnected();
  };
  return {
    down,
    watch: (trouble) => {
      const pollMs = options.pollMs ?? REALTIME_POLL_MS;
      const unopenedMs = options.unopenedMs ?? UNOPENED_TROUBLE_MS;
      const againMs = options.againMs ?? TROUBLE_AGAIN_MS;
      let socket = socketOf(agent);
      // Whether this socket has been open, and since when it has not been.
      let wasOpen = socket?.isConnected() ?? false;
      let downSince: number | null = wasOpen ? null : Date.now();
      let saidAt: number | null = null;
      const hidden = () =>
        typeof document !== "undefined" &&
        document.visibilityState === "hidden";
      const offline = () =>
        typeof navigator !== "undefined" && navigator.onLine === false;
      const look = () => {
        const now = Date.now();
        const current = socketOf(agent);
        if (current !== socket) {
          // A socket of its own: the stream was joined again, or a run started.
          socket = current;
          wasOpen = false;
          downSince = now;
          saidAt = null;
        }
        if (socket === null || socket.isConnected()) {
          wasOpen = socket !== null;
          downSince = null;
          saidAt = null;
          return;
        }
        downSince ??= now;
        if (hidden() || offline()) return;
        const after = wasOpen ? DROPPED_TROUBLE_MS : unopenedMs;
        if (now - downSince < after) return;
        if (saidAt !== null && now - saidAt < againMs) return;
        saidAt = now;
        trouble();
      };
      const timer = setInterval(look, pollMs);
      // Shown again, or back online: looked at now, not a poll later, and said again at once.
      const now = () => {
        saidAt = null;
        look();
      };
      const shown = () => {
        if (!hidden()) now();
      };
      if (typeof window !== "undefined") {
        window.addEventListener("online", now);
        document.addEventListener("visibilitychange", shown);
      }
      return () => {
        clearInterval(timer);
        if (typeof window !== "undefined") {
          window.removeEventListener("online", now);
          document.removeEventListener("visibilitychange", shown);
        }
      };
    },
  };
}
