/**
 * HOW MANY READS THIS TAB MAY HAVE IN FLIGHT: its share of one budget all this browser's OpenBot tabs
 * split between them ({@link READS_ACROSS_TABS}), by which of them are in use.
 *
 * WHY. OpenBot answers one person only so many requests at once on each server (12 on OpenBot Cloud),
 * and refuses one more ("Try again in a second"). Each tab used to hold a fixed number of reads of its
 * own, blind to its other tabs, so each got a fraction in case others were open: 12, then 6 when one
 * tab opening a conversation reached Cloud's 12, then 4 when two tabs at 6 reached 30 between them
 * (1 Jan 2027). A tab alone then read its screen 4 at a time, and on a cold load the list of chats
 * waited seconds behind the open chat's reads. The browser's own pool of connections to one site is
 * shared by all its tabs, by what each uses, not set per tab; so is this. The tab the person is looking
 * at reads with what the hidden ones leave, and a tab alone reads with the whole budget.
 *
 * THE SHARES ({@link shareOf}). The visible tabs have {@link LEAST_READS_VISIBLE} each first. The hidden
 * tabs share what that leaves, at most 2 together and never none, taking turns on the `hidden-read`
 * locks, so a background tab's count of what waits for the person still comes in. The visible tabs
 * split the rest. One tab: 8. One visible and any number hidden: 6, and 2 for the hidden ones. Up to 3
 * visible windows the tabs hold 8 together. At 4 visible or more each still has 2, and the hidden ones
 * 1 between them: 9 at 4, 11 at 5, inside the server's 12 up to 5 visible windows at once.
 *
 * HOW. Each tab holds one lock named for whether it is visible (the Web Locks API, in every browser
 * since March 2022), and reads the others' from the locks held. A tab opening, closing, hiding or
 * showing tells the others at once (a BroadcastChannel), and every tab counts again now and then, so a
 * tab that crashed is let go of. The lock is let go when the page is hidden for going, and taken again
 * if it comes back from the back/forward cache: a page still holding a lock is never kept there. Where
 * there are no Web Locks (an older Safari), a tab can't count, and keeps {@link READS_UNCOUNTED}, as if
 * one more tab were open.
 */

/** The reads all of this browser's OpenBot tabs have in flight at once, together. */
export const READS_ACROSS_TABS = 8;

/** The fewest reads a visible tab has while at most four are visible: a screen opens at a fair pace. */
export const LEAST_READS_VISIBLE = 2;

/** The most the hidden tabs hold together: never more than one visible tab's least. */
export const READS_HIDDEN_AT_MOST = LEAST_READS_VISIBLE;

/** A tab's share where it can't count its tabs: as if one more were open. */
export const READS_UNCOUNTED = READS_ACROSS_TABS / 2;

export type Visibility = "visible" | "hidden";

/** Which tabs are open, by whether each is visible, and which this one is. */
export type Tabs = { visible: number; hidden: number; mine: Visibility };

/**
 * The reads all hidden tabs hold together, taken in turn through the `hidden-read` locks: what the
 * visible tabs' least leaves, at most {@link READS_HIDDEN_AT_MOST}, one per hidden tab, and never none.
 */
export function hiddenReads({ visible, hidden, mine }: Tabs): number {
  const seen = Math.max(visible, mine === "visible" ? 1 : 0);
  const unseen = Math.max(hidden, mine === "hidden" ? 1 : 0);
  if (unseen === 0) return 0;
  const left = READS_ACROSS_TABS - LEAST_READS_VISIBLE * seen;
  return Math.max(1, Math.min(unseen, READS_HIDDEN_AT_MOST, left));
}

/**
 * This tab's places (see THE SHARES above). A visible tab's: the budget less the hidden tabs' reads,
 * split by the visible tabs, at least {@link LEAST_READS_VISIBLE}. A hidden tab's: the hidden tabs'
 * reads, which each of its reads also takes one of in turn with the other hidden tabs (`hiddenRead`).
 */
export function shareOf(tabs: Tabs): number {
  const hidden = hiddenReads(tabs);
  if (tabs.mine === "hidden") return hidden;
  const seen = Math.max(1, tabs.visible);
  return Math.max(
    LEAST_READS_VISIBLE,
    Math.floor((READS_ACROSS_TABS - hidden) / seen),
  );
}

let tabs: Tabs | undefined;
const listeners = new Set<() => void>();

/** This tab's share now: by the tabs it counted, else {@link READS_UNCOUNTED}. */
export function readsForThisTab(): number {
  return tabs ? shareOf(tabs) : READS_UNCOUNTED;
}

const HIDDEN_READ = "openbot-hidden-read:";
let pageLocks: Locks | undefined;

/**
 * `send`, a read, as this tab may send it now: while it is hidden among counted tabs, holding one of
 * the hidden tabs' places ({@link hiddenReads}), taken in turn with the other hidden tabs, until
 * `send` settles. Otherwise `send` at once.
 */
export function hiddenRead<T>(send: () => Promise<T>): Promise<T> {
  const locks = pageLocks;
  if (!locks || !tabs || tabs.mine !== "hidden") return send();
  const places = hiddenReads(tabs);
  const run = (place: number, ifAvailable: boolean) =>
    locks.request(`${HIDDEN_READ}${place}`, { ifAvailable }, async (lock) =>
      lock === null ? NOT_FREE : { sent: await send() },
    ) as Promise<typeof NOT_FREE | { sent: T }>;
  return (async () => {
    for (let place = 0; place < places; place += 1) {
      const got = await run(place, true);
      if (got !== NOT_FREE) return got.sent;
    }
    // Every place taken: wait a turn on one of them.
    const got = await run(Math.floor(Math.random() * places), false);
    if (got === NOT_FREE) return send();
    return got.sent;
  })();
}
const NOT_FREE = Symbol("not free");

/** `listener` is told whenever this tab's share may have changed. Returns how to stop. */
export function onShareChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setTabs(next: Tabs | undefined) {
  const was = readsForThisTab();
  tabs = next;
  if (readsForThisTab() !== was) for (const listener of listeners) listener();
}

/** The part of the Web Locks API this uses (`navigator.locks`). */
export type Locks = {
  request(
    name: string,
    options: { signal?: AbortSignal; ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<unknown>,
  ): Promise<unknown>;
  query(): Promise<{ held?: { name?: string }[] }>;
};

const LOCK_PREFIX = "openbot-tab:";
const CHANNEL = "openbot-tabs";
/** Now and then, every tab counts again: a tab closed without a word is let go of. Jittered. */
const RECOUNT_MS = 10_000;
/** A tab going says so while it still holds its lock: the others count a moment later. */
const AFTER_GOING_MS = 300;

type Page = {
  locks: Locks;
  visibility: () => Visibility;
  channel?: {
    postMessage(message: string): void;
    onMessage(listen: (message: unknown) => void): void;
  };
  on(
    event: "pagehide" | "pageshow" | "visibilitychange",
    listen: (event: Event) => void,
  ): void;
};

/** What the page gives: its locks, whether it is visible, its tabs' channel and its events. */
function thisPage(): Page | undefined {
  const locks = (globalThis.navigator as { locks?: Locks } | undefined)?.locks;
  if (!locks || typeof locks.query !== "function") return undefined;
  const channel =
    typeof BroadcastChannel === "function"
      ? new BroadcastChannel(CHANNEL)
      : undefined;
  return {
    locks,
    visibility: () =>
      document.visibilityState === "hidden" ? "hidden" : "visible",
    channel: channel && {
      postMessage: (message) => channel.postMessage(message),
      onMessage: (listen) =>
        channel.addEventListener("message", (event) => listen(event.data)),
    },
    on: (event, listen) =>
      (event === "visibilitychange" ? document : globalThis).addEventListener(
        event,
        listen,
      ),
  };
}

let stop: (() => void) | undefined;

/**
 * Starts counting this browser's tabs: holds this tab's lock and listens for the others. Once, as the
 * page starts; where there are no Web Locks, the tab stays uncounted. Returns how to stop (the tests).
 */
export function countTabs(page: Page | undefined = thisPage()): () => void {
  if (stop) return stop;
  if (!page) return () => undefined;
  const { locks } = page;
  pageLocks = locks;
  const id = `${LOCK_PREFIX}${globalThis.crypto?.randomUUID?.() ?? Math.random()}`;
  /** This tab's lock, held while `letGo` isn't aborted, and the visibility it is named for. */
  let held: { letGo: AbortController; as: Visibility } | undefined;
  let stopped = false;

  const count = async () => {
    if (stopped) return;
    try {
      const { held: locked = [] } = await locks.query();
      const others = new Map<string, Visibility>();
      for (const lock of locked) {
        const name = lock.name ?? "";
        if (!name.startsWith(LOCK_PREFIX)) continue;
        const [tab, as] = name.slice(LOCK_PREFIX.length).split("|");
        if (`${LOCK_PREFIX}${tab}` === id || !tab) continue;
        // A tab caught between two locks (hidden, then shown) counts once, as visible.
        if (others.get(tab) !== "visible")
          others.set(tab, as === "hidden" ? "hidden" : "visible");
      }
      const mine = page.visibility();
      let visible = mine === "visible" ? 1 : 0;
      let hidden = mine === "hidden" ? 1 : 0;
      for (const as of others.values()) {
        if (as === "visible") visible += 1;
        else hidden += 1;
      }
      if (!stopped) setTabs({ visible, hidden, mine });
    } catch {
      setTabs(undefined);
    }
  };

  /** Holds this tab's lock, named for its visibility now; a lock held for the other is let go after. */
  const hold = () => {
    const as = page.visibility();
    if (held?.as === as || stopped) return;
    const before = held;
    const letGo = new AbortController();
    held = { letGo, as };
    void locks
      .request(`${id}|${as}`, { signal: letGo.signal }, () => {
        before?.letGo.abort();
        void count();
        page.channel?.postMessage("changed");
        return new Promise<void>((resolve) => {
          if (letGo.signal.aborted) resolve();
          letGo.signal.addEventListener("abort", () => resolve(), {
            once: true,
          });
        });
      })
      .catch(() => undefined);
    void count();
  };

  const letGo = () => {
    held?.letGo.abort();
    held = undefined;
  };

  page.channel?.onMessage((message) => {
    if (message === "going") setTimeout(() => void count(), AFTER_GOING_MS);
    else void count();
  });
  page.on("visibilitychange", () => {
    if (held) hold();
    void count();
  });
  page.on("pagehide", () => {
    letGo();
    page.channel?.postMessage("going");
  });
  page.on("pageshow", (event) => {
    if ((event as PageTransitionEvent).persisted) hold();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const recount = () => {
    timer = setTimeout(
      () => void count().finally(() => !stopped && recount()),
      RECOUNT_MS * (0.75 + Math.random() / 2),
    );
  };
  hold();
  recount();
  stop = () => {
    stopped = true;
    clearTimeout(timer);
    letGo();
    stop = undefined;
    pageLocks = undefined;
    setTabs(undefined);
  };
  return stop;
}

/** Sets the tabs this tab counts, for the tests: no Web Locks there. `undefined`: uncounted. */
export function countTabsForTests(next?: Tabs): void {
  setTabs(next);
}
