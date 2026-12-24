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
 *
 * A SOCKET HELD OPEN THAT PASSES NOTHING IS GONE TOO. Found on a person's cluster, through a
 * `kubectl port-forward` that wedged: the connection the run's events came down stayed open and
 * passed nothing either way, its heartbeats included, while the run failed on the server. The socket
 * still said it was open, so nothing here saw trouble, and the turn sat on "Thinking" until Phoenix's
 * own heartbeat gave up on it or the 45-second quiet watch asked. So a socket that has brought
 * nothing for {@link QUIET_PROBE_MS} is pinged (Phoenix's heartbeat, which the gateway answers at
 * once, whatever the run is doing), and one that leaves the ping unanswered for
 * {@link PROBE_ANSWER_MS} is wedged: trouble, as a socket gone is. A Bot that thinks for minutes on a
 * healthy socket answers every ping, so its silence alone is never trouble.
 */

/**
 * The part of a Phoenix socket read here: whether it is open and, where the socket can say, a ping
 * that is called back when the server answers it, and every message that arrives on it.
 */
type RealtimeSocket = {
  isConnected: () => boolean;
  ping?: (answered: (rtt: number) => void) => boolean;
  onMessage?: (heard: (message: unknown) => void) => string;
  off?: (refs: string[]) => void;
};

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

/**
 * How long an open socket may bring nothing before it is pinged. Phoenix's own heartbeat comes every
 * 15 seconds on CopilotKit's socket and its answer counts as something brought, so a healthy socket
 * is pinged here only while a run is quiet, with a frame of a few bytes, and nothing is asked over
 * HTTP.
 */
export const QUIET_PROBE_MS = 5_000;

/**
 * How long a ping may go unanswered before its socket is wedged. The gateway answers a heartbeat at
 * once, whatever the run is doing; five seconds is far past a slow network's round trip.
 */
export const PROBE_ANSWER_MS = 5_000;

/** What the quiet watch is given: how to hear of trouble, and whether it is still there. */
export type RealtimeTrouble = {
  /** Calls `trouble` each time the socket is found gone, and returns how to stop. */
  watch: (trouble: () => void) => () => void;
  /** Whether the socket is gone now. */
  down: () => boolean;
};

/**
 * Trouble on the socket of `agent`'s thread stream: an open socket gone, an open socket that leaves
 * a ping unanswered (wedged: {@link QUIET_PROBE_MS}), a socket that has not opened within
 * {@link UNOPENED_TROUBLE_MS}, again each {@link TROUBLE_AGAIN_MS} while it stays so, and the browser
 * coming back online while it is so. Never while the page is hidden: Phoenix doesn't reconnect a
 * hidden page, a hidden page's timers are held back, and the page shown again is looked at at once.
 */
export function realtimeTrouble(
  agent: unknown,
  options: {
    socketOf?: (agent: unknown) => RealtimeSocket | null;
    pollMs?: number;
    unopenedMs?: number;
    againMs?: number;
    probeMs?: number;
    probeAnswerMs?: number;
  } = {},
): RealtimeTrouble {
  const socketOf = options.socketOf ?? realtimeSocketOf;
  // Sockets found wedged: open, with a ping unanswered. One that brings anything again is not.
  const wedged = new WeakSet<RealtimeSocket>();
  /*
   * NO SOCKET IS NOT A SOCKET GONE. A run over the plain event stream has none, and a stream between
   * two sockets (the run over, or the join asking for its token) has none for a moment: nothing is
   * said of either. A socket that drops stays the stream's while it tries to come back.
   */
  const down = () => {
    const socket = socketOf(agent);
    return socket !== null && (!socket.isConnected() || wedged.has(socket));
  };
  return {
    down,
    watch: (trouble) => {
      const pollMs = options.pollMs ?? REALTIME_POLL_MS;
      const unopenedMs = options.unopenedMs ?? UNOPENED_TROUBLE_MS;
      const againMs = options.againMs ?? TROUBLE_AGAIN_MS;
      const probeMs = options.probeMs ?? QUIET_PROBE_MS;
      const probeAnswerMs = options.probeAnswerMs ?? PROBE_ANSWER_MS;
      let socket = socketOf(agent);
      // Whether this socket has been open, and since when it has not been.
      let wasOpen = socket?.isConnected() ?? false;
      let downSince: number | null = wasOpen ? null : Date.now();
      let saidAt: number | null = null;
      // When this socket last brought anything, and since when a ping on it has gone unanswered.
      let heardAt = Date.now();
      let pingedAt: number | null = null;
      let forgetHeard = () => {};
      const hearFrom = (current: RealtimeSocket | null) => {
        forgetHeard();
        forgetHeard = () => {};
        heardAt = Date.now();
        pingedAt = null;
        if (!current?.onMessage || !current.off) return;
        const off = current.off.bind(current);
        const ref = current.onMessage(() => {
          heardAt = Date.now();
          pingedAt = null;
          wedged.delete(current);
        });
        forgetHeard = () => off([ref]);
      };
      hearFrom(socket);
      const hidden = () =>
        typeof document !== "undefined" &&
        document.visibilityState === "hidden";
      const offline = () =>
        typeof navigator !== "undefined" && navigator.onLine === false;
      /*
       * Whether an open socket is wedged: pinged once it has brought nothing for `probeMs`, and
       * wedged once that ping goes unanswered for `probeAnswerMs`. Not while the page is hidden or
       * offline, when a ping can't be answered in time; the page back is heard from afresh.
       */
      const probe = (open: RealtimeSocket, now: number): boolean => {
        if (wedged.has(open)) return true;
        if (!open.ping || hidden() || offline()) {
          pingedAt = null;
          return false;
        }
        if (pingedAt !== null) {
          if (now - pingedAt < probeAnswerMs) return false;
          wedged.add(open);
          return true;
        }
        if (now - heardAt >= probeMs && open.ping(() => {})) pingedAt = now;
        return false;
      };
      const look = () => {
        const now = Date.now();
        const current = socketOf(agent);
        if (current !== socket) {
          // A socket of its own: the stream was joined again, or a run started.
          socket = current;
          wasOpen = false;
          downSince = now;
          saidAt = null;
          hearFrom(current);
        }
        if (socket === null || (socket.isConnected() && !probe(socket, now))) {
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
        // Nothing heard while hidden or offline says nothing of the socket: heard from afresh.
        heardAt = Date.now();
        pingedAt = null;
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
        forgetHeard();
        if (typeof window !== "undefined") {
          window.removeEventListener("online", now);
          document.removeEventListener("visibilitychange", shown);
        }
      };
    },
  };
}
