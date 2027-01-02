/**
 * Which of the page's requests go out first when more are asked than it sends at once
 * (`REQUESTS_AT_ONCE`, lib/client.ts).
 *
 * WHY. The page sends only a few requests at once, so a screen's own reads wait behind whatever was
 * asked before them. FOUND ON STAGING (build 345, 1 Jan 2027): in a Bot's chat opened cold, the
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
 * - `first`: what a screen shows. Every request is in it unless it says otherwise.
 * - `later`: what nobody looks at yet (a read marked {@link AFTER_FIRST_CONTENT}, telemetry). It goes
 *   out only when no `now` or `first` request is waiting or in flight, and goes to the browser as
 *   `priority: "low"`.
 */

export type Lane = "now" | "first" | "later";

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

/** The lane of whatever is being asked right now, synchronously (`askedIn`). */
let asking: Lane = "first";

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
 * cancelled when its screen closes.
 */
export function withLane<Context extends object>(
  context: Context,
  lane: Lane,
): Context {
  if (lane === "first") return context;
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
  return (signal ? signalLanes.get(signal) : undefined) ?? asking;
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
 * At most `places` requests in flight at once. When one place frees, the longest-waiting `now`
 * request goes, else the longest-waiting `first` one; a `later` request goes only when no `now` or
 * `first` request is waiting or in flight (for up to {@link FIRST_HOLDS_LATER_MS} each).
 */
export function laneLimit(places: number): LaneLimit {
  const waiting: Record<Lane, (() => void)[]> = {
    now: [],
    first: [],
    later: [],
  };
  let active = 0;
  let holding = 0;
  const next = () => {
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
        active += 1;
        const release = lane === "later" ? undefined : hold();
        let sent: Promise<T>;
        try {
          sent = send();
        } catch (error) {
          sent = Promise.reject(error);
        }
        sent.then(resolve, reject).finally(() => {
          active -= 1;
          release?.();
          next();
        });
      });
      next();
    });
  return Object.assign(limit, {
    clearQueue: () => {
      waiting.now.length = 0;
      waiting.first.length = 0;
      waiting.later.length = 0;
    },
  });
}
