/**
 * READ AGAIN ON THE SERVER'S WORD, NOT ON A TIMER.
 *
 * The server says on the conversation events socket when something the person sees outside their
 * conversations changed (`dataChanged` in api/asyncapi.yaml): a hint naming what kind of thing
 * changed, never the data. The app read none of them and polled instead: about 120 requests a minute
 * from one idle conversation tab, all day in OpenBot Desktop, several of them reading lists that only
 * grow to their last page. Now each list fed by a kind is read once, kept for a long while, and read
 * again when a hint of its kind arrives (`lib/live/apply-hints.ts`).
 *
 * WHICH KINDS THE SERVER SENDS is in its deployment answer (`dataChanged`). A list whose kind the
 * server does not name (an older server, or a kind it doesn't send yet) is still polled, slowly, and
 * never while the page is hidden, so it never stays stale for good.
 */

/** What changed, as `DataChanged.changed` names it. A kind this app doesn't know is ignored. */
export type HintKind =
  | "approvals"
  | "requests"
  | "needsYou"
  | "bots"
  | "activity"
  | "routines"
  | "computers"
  | "artifacts"
  | "components"
  | "grants"
  | "deliveries"
  | "memory"
  | "hostAccess";

export const HINT_KINDS: readonly HintKind[] = [
  "approvals",
  "requests",
  "needsYou",
  "bots",
  "activity",
  "routines",
  "computers",
  "artifacts",
  "components",
  "grants",
  "deliveries",
  "memory",
  "hostAccess",
];

export function isHintKind(value: unknown): value is HintKind {
  return (HINT_KINDS as readonly unknown[]).includes(value);
}

/**
 * How long a hint-fed list is taken as it stands. A screen mounting within this reads nothing; a
 * hint marks it stale at once whatever this says.
 */
export const HINTED_STALE_MS = 5 * 60_000;

/**
 * How often a list is read while its server sends no hint of its kind. Slow, and paused while the
 * page is hidden (TanStack Query's `refetchIntervalInBackground` is left false).
 */
export const HINT_FALLBACK_MS = 60_000;

/** The kinds the server this tab talks to says it sends. Empty until its deployment answer is read. */
let sent: ReadonlySet<HintKind> = new Set();

/** Record what the deployment answer says the server sends (`dataChanged`). */
export function noteKindsSent(kinds: readonly unknown[] | undefined): void {
  sent = new Set((kinds ?? []).filter(isHintKind));
}

/** Whether the server sends hints of every one of these kinds. */
export function hintsSent(kinds: HintKind | readonly HintKind[]): boolean {
  const all = typeof kinds === "string" ? [kinds] : kinds;
  return all.every((kind) => sent.has(kind));
}

/** The interval for a list fed by these kinds: none while the server sends them, else the slow fallback. */
export function hintedInterval(
  kinds: HintKind | readonly HintKind[],
): number | false {
  return hintsSent(kinds) ? false : HINT_FALLBACK_MS;
}

/** Where a hint-fed read keeps the kinds it is fed by: its query's `meta`. */
const FED_BY = "hintKinds";

/**
 * The options that make a read hint-fed: kept for {@link HINTED_STALE_MS}, read again on a hint of
 * one of `kinds`, and polled slowly only while the server sends none of them. Spread into a
 * `queryOptions` factory; a factory that polls faster while something is moving passes its own
 * `refetchInterval` and falls back to {@link hintedInterval}.
 *
 * THE READ SAYS WHAT FEEDS IT, AND THAT IS WHAT READS IT AGAIN. The kinds go on the query's `meta`,
 * and a hint of one of them marks the read stale whatever `readsFor` in `apply-hints.ts` lists. Before,
 * only `readsFor`'s list was read again, and a read left off it was taken as fresh for five minutes
 * after every change: the Chief of Staff's Activity and looks used, a Bot's recent looks, what wakes
 * it (FOUND 2026-12-11, beside the status line that read "Not looked yet" after a look had ended).
 */
export function hinted(kinds: HintKind | readonly HintKind[]) {
  const all: readonly HintKind[] = typeof kinds === "string" ? [kinds] : kinds;
  return {
    staleTime: HINTED_STALE_MS,
    refetchInterval: (): number | false => hintedInterval(kinds),
    meta: { [FED_BY]: all },
  };
}

/** The kinds a read said it is fed by ({@link hinted}), from its query's `meta`; none for any other. */
export function fedBy(meta: Record<string, unknown> | undefined): HintKind[] {
  const kinds = meta?.[FED_BY];
  return Array.isArray(kinds) ? kinds.filter(isHintKind) : [];
}

/** One hint, as the socket carried it. */
export type Hint = { changed: readonly HintKind[]; botId?: string };

const listeners = new Set<(hint: Hint) => void>();

/**
 * Hear every hint, for a reader that keeps its state outside the query cache (the computer's wheel,
 * `lib/computers/use-control.ts`). Returns the way to stop.
 */
export function onHint(listener: (hint: Hint) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tell every listener about a hint. */
export function tellHint(hint: Hint): void {
  for (const listener of listeners) {
    try {
      listener(hint);
    } catch {
      // One listener's failure is its own; the others still hear it.
    }
  }
}
