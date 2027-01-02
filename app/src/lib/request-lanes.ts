/**
 * Which of the page's requests go out first when more are asked than it sends at once
 * (`REQUESTS_AT_ONCE`, lib/client.ts).
 *
 * WHY. The page sends only a few requests at once, so a screen's own reads wait behind whatever was
 * asked before them. SEEN IN REAL USE (1 Jan 2027): in a Bot's chat opened cold, the
 * conversation's messages waited behind about 35 reads nobody was looking at yet (the Bot's grants, the
 * skills, the imports, the approval rules, the task list, the product events), going out one or two at
 * a time: the server answered the messages in about 176 ms, and the last message showed about 2 s after
 * the message box.
 *
 * HOW THE LEADERS DO IT (read 1 Jan 2027).
 * - Browsers: a request asked with `priority: "low"` goes after the page's own, and Chrome's guidance
 *   is to ask that way for telemetry and for data a person may want later
 *   (web.dev/articles/fetch-priority; developer.chrome.com/docs/modern-web-guidance/guides/performance/
 *   deprioritize-background-fetches). Chrome itself holds such "delayable" requests back while the
 *   page's own are loading ("tight mode": smashingmagazine.com/2025/01/tight-mode-why-browsers-produce-
 *   different-performance-results; services/network/resource_scheduler in Chromium).
 * - TanStack Query: a read that should wait for another waits on it (`enabled`, "Dependent Queries",
 *   tanstack.com/query/v5/docs/framework/react/guides/dependent-queries).
 * The browser's own priority can't reorder what waits here, before it reaches the browser, so the same
 * rule is kept here: the lanes go in order, and the last holds back while the others have anything to
 * do.
 *
 * - `now`: the one read a screen is there to show, its largest content: a conversation's messages.
 *   It goes ahead of every `first` request waiting, and to the browser as `priority: "high"`, as a
 *   page asks for its largest image (`fetchpriority="high"` on the LCP element, web.dev/articles/
 *   fetch-priority, read 1 Jan 2027: "use it sparingly", one resource a screen, or nothing is first).
 *   FOUND IN A COLD LOAD MEASURED IN CHROMIUM AND WEBKIT (1 Jan 2027): in WebKit the messages read
 *   went out about 500 ms after the message box showed, queued behind seven other reads of the
 *   screen's asked a moment before it (the approval mode, the approvals, the questions, the Bot's
 *   components, the Bot, what the person may use, the voice chats), each answered slower there than
 *   in Chromium. The place it waited for was ours, not the browser's.
 * - `first`: what a screen shows. Every read is in it unless it says otherwise.
 * - `later`: what nobody looks at yet (a read marked {@link AFTER_FIRST_CONTENT}, telemetry). It goes
 *   out only when no `now` or `first` request is waiting or in flight, and goes to the browser as
 *   `priority: "low"`.
 * - `act`: what the person pressed: a send, Stop, Take over, Hand back, Allow, an answer. Every write
 *   is in it unless it says otherwise ({@link laneOfRequest}). It has places of its own, so it never
 *   waits behind a read, and goes to the browser as `priority: "high"`.
 *
 * WHY `act` HAS PLACES OF ITS OWN (2 Jan 2027). A screen opens with about 35 reads, and the page sends
 * only a few at once, so a Stop, a send or a Take over pressed while it loaded waited first in first
 * out behind every read asked before it: on a slow server, seconds before the press left the page,
 * and a Stop that lands late lets the Bot go on. A lane ahead of the reads is not enough: while every
 * place is held by a read the server is slow to answer, the press still waits for one of them. So the
 * person's writes are counted apart, as Chrome counts its requests: it holds back only "delayable"
 * ones (below medium priority) and starts every other at once ("high-priority requests are never
 * marked delayable", services/network/resource_scheduler/resource_scheduler.cc, read 2 Jan 2027), and
 * HTTP's own priorities put what is urgent ahead of the rest on one connection (RFC 9218, urgency).
 */

export type Lane = "act" | "now" | "first" | "later";

/** Where a read says it can wait: its query's `meta`. */
export const READ_LANE = "readLane";

/**
 * The `meta` of a read nobody looks at as a screen opens: spread into its query's `meta`. It goes out
 * once what the screen shows has been answered, and never ahead of it.
 */
export const AFTER_FIRST_CONTENT = { [READ_LANE]: "later" } as const;

/**
 * A read's options, marked as one nobody looks at as a screen opens ({@link AFTER_FIRST_CONTENT}), with
 * whatever `meta` they already carry kept (a hint-fed read's kinds, `hinted` in lib/live/hinted.ts).
 * Wrapped around what a `queryOptions` factory is given.
 */
export function afterFirstContent<Options extends object>(
  options: Options & { meta?: Record<string, unknown> },
): Options & { meta: Record<string, unknown> } {
  return { ...options, meta: { ...options.meta, ...AFTER_FIRST_CONTENT } };
}

/** The lane a read's `meta` asks for. */
export function laneOfRead(meta: Record<string, unknown> | undefined): Lane {
  const asked = meta?.[READ_LANE];
  return asked === "later" || asked === "now" ? asked : "first";
}

/** The lane of whatever is being asked right now, synchronously (`askedIn`); none outside it. */
let asking: Lane | undefined;

/**
 * Runs `ask` with every request it sends before its first `await` in `lane`. For telemetry and the
 * like, which have no query to say so.
 */
export function askedIn<T>(lane: Lane, ask: () => T): T {
  const before = asking;
  asking = lane;
  try {
    return ask();
  } finally {
    asking = before;
  }
}

/** The lane of each read's signal, so a read keeps its lane past an `await` (a second page, a retry). */
const signalLanes = new WeakMap<AbortSignal, Lane>();

/**
 * A query function's context, whose `signal` is known as `lane`'s when the query function reads it.
 * Read lazily, as TanStack Query's own getter is, so a read that never reads its signal is still not
 * cancelled when its screen closes. A `first` read's signal is known too, so a read sent as a POST (a
 * batch of Bots, `readBots`) stays a read past an `await`, and never takes a press's place.
 */
export function withLane<Context extends object>(
  context: Context,
  lane: Lane,
): Context {
  const descriptors = Object.getOwnPropertyDescriptors(context);
  const signal = descriptors.signal;
  if (!signal) return context;
  return Object.defineProperties(
    {},
    {
      ...descriptors,
      signal: {
        enumerable: true,
        get: () => {
          const read: unknown = signal.get
            ? signal.get.call(context)
            : signal.value;
          if (read instanceof AbortSignal) signalLanes.set(read, lane);
          return read;
        },
      },
    },
  ) as Context;
}

/**
 * The lane a request being sent now is in: its read's (by its signal), else whatever is being asked
 * (`askedIn`), else `first`.
 */
export function laneNow(signal?: AbortSignal | null): Lane {
  return askedLane(signal) ?? "first";
}

/** The lane a request's read or its asker said, if either did. */
function askedLane(signal?: AbortSignal | null): Lane | undefined {
  return (signal ? signalLanes.get(signal) : undefined) ?? asking;
}

/**
 * Writes the app sends by itself, that nobody pressed and nobody waits on: they go in the `later`
 * lane, whoever sends them, and never take a press's place. The app's own reports (a product event,
 * an app opened) and the "I have this open" heartbeat of a shared conversation or an artifact. SEEN
 * ON A RELOAD (2 Jan 2027): a product event's POST got no answer for a minute; in a press's place it
 * would have held it all that time. Chrome's guidance is the same: ask for telemetry at low priority
 * (developer.chrome.com/docs/modern-web-guidance/guides/performance/deprioritize-background-fetches).
 */
const SENT_BY_ITSELF: readonly { method: string; path: RegExp }[] = [
  { method: "POST", path: /\/product-events$/ },
  { method: "POST", path: /\/app-opens$/ },
  { method: "PUT", path: /\/presence$/ },
];

/**
 * The lane of a request about to be sent: what its read or its asker said (`askedIn`, a read's
 * signal), else `later` for a write the app sends by itself ({@link SENT_BY_ITSELF}), else `act` for
 * any other write (a method other than GET or HEAD: what the person pressed), else `first`.
 */
export function laneOfRequest(
  method: string | undefined,
  path: string,
  signal?: AbortSignal | null,
): Lane {
  const asked = askedLane(signal);
  if (asked) return asked;
  const verb = (method ?? "GET").toUpperCase();
  if (verb === "GET" || verb === "HEAD") return "first";
  const bare = path.split("?")[0] ?? path;
  if (SENT_BY_ITSELF.some((one) => one.method === verb && one.path.test(bare)))
    return "later";
  return "act";
}

/**
 * The longest one `first` request holds the `later` lane back. One that gets no answer for longer (a
 * server that is slow, a request that waits on purpose) still holds its place, but no longer keeps what
 * can wait from going: Chrome's own hold ends too, once the page is under way.
 */
export const FIRST_HOLDS_LATER_MS = 2_000;

/** A page's places in flight, shared by two lanes. */
export type LaneLimit = {
  <T>(send: () => Promise<T>, lane: Lane): Promise<T>;
  /** What was waiting is never sent. What is in flight goes on. */
  clearQueue(): void;
};

/**
 * At most `places` reads in flight at once. When one place frees, the longest-waiting `now`
 * request goes, else the longest-waiting `first` one; a `later` request goes only when no `now` or
 * `first` request is waiting or in flight (for up to {@link FIRST_HOLDS_LATER_MS} each).
 *
 * And at most `actPlaces` of the person's writes (`act`) at once, in places of their own: one goes
 * the moment it is asked while fewer are in flight, however many reads wait or are in flight, and
 * frees no read's place nor takes one.
 */
export function laneLimit(places: number, actPlaces: number): LaneLimit {
  const waiting: Record<Lane, (() => void)[]> = {
    act: [],
    now: [],
    first: [],
    later: [],
  };
  let active = 0;
  let acting = 0;
  let holding = 0;
  const next = () => {
    while (acting < actPlaces) {
      const go = waiting.act.shift();
      if (!go) break;
      go();
    }
    while (active < places) {
      const go =
        waiting.now.shift() ??
        waiting.first.shift() ??
        (holding === 0 ? waiting.later.shift() : undefined);
      if (!go) return;
      go();
    }
  };
  /** A `first` request in flight, holding the `later` lane until it is answered or has held it long enough. */
  const hold = (): (() => void) => {
    holding += 1;
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      clearTimeout(timer);
      holding -= 1;
      next();
    };
    const timer = setTimeout(release, FIRST_HOLDS_LATER_MS);
    return release;
  };
  const limit = <T>(send: () => Promise<T>, lane: Lane): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      waiting[lane].push(() => {
        const act = lane === "act";
        if (act) acting += 1;
        else active += 1;
        // A press holds nothing back: what can wait waits for the screen's reads, not for it.
        const release = lane === "later" || act ? undefined : hold();
        let sent: Promise<T>;
        try {
          sent = send();
        } catch (error) {
          sent = Promise.reject(error);
        }
        sent.then(resolve, reject).finally(() => {
          if (act) acting -= 1;
          else active -= 1;
          release?.();
          next();
        });
      });
      next();
    });
  return Object.assign(limit, {
    clearQueue: () => {
      waiting.act.length = 0;
      waiting.now.length = 0;
      waiting.first.length = 0;
      waiting.later.length = 0;
    },
  });
}
