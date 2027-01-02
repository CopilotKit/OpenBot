/**
 * Whether the OpenBot this page is shown from answered its last request.
 *
 * Inside OpenBot Desktop connected to an OpenBot that runs somewhere else, every request goes to the
 * desktop app's relay on this computer, which carries it to that OpenBot. When that OpenBot does not
 * answer (its address is down, a port forward stopped, the network went), the relay answers the page
 * itself with a 502 and the one sentence below (desktop/src-tauri/src/connected/relay.rs, `unreachable`).
 * That answer is what this reads. Any other answer, a refusal or a 502 from beyond the relay included,
 * means the OpenBot's address answered.
 *
 * In a browser there is no relay: a request that gets no answer at all (`fetch` rejects), and one
 * answered with a web page instead of OpenBot's own answer (a captive portal's sign-in page, a
 * proxy's error page), are what this reads (`lib/client.ts`). A request with no answer only starts
 * OpenBot's own check (`noteNoAnswer`); the check's verdict is what counts.
 *
 * `lib/client.ts` reports every answer here, so the line clears on the next request that gets one.
 * Connected mode and a browser act on it (`connection-lost.ts`): the line shows, and the screens wait
 * for OpenBot. A local Desktop has its own status, and nothing does.
 *
 * No imports, so the transport can report to it without a cycle.
 */

/** The relay's own body when the OpenBot it carries requests to could not be reached. */
export const RELAY_UNREACHABLE = "OpenBot could not be reached.";

let unreachable = false;
const listeners = new Set<() => void>();
/** Counts every request OpenBot answered, so a check can tell whether any did while it ran. */
let answered = 0;
/** How to ask OpenBot whether it answers (`setReachabilityCheck`); none until the app sets it. */
let check: (() => Promise<void>) | undefined;
/** The check on its way, if any: one at a time, however many requests got no answer meanwhile. */
let checking: Promise<void> | undefined;

function set(next: boolean): void {
  if (next === unreachable) return;
  unreachable = next;
  for (const listener of listeners) listener();
}

/**
 * A request was answered. A 502 is read to tell the relay's own answer from one passed on; the
 * promise settles once it has been, so the caller can let its request fail knowing which it was.
 */
export function noteAnswer(response: Response): Promise<void> {
  if (response.status !== 502) {
    answered += 1;
    set(false);
    return Promise.resolve();
  }
  return response
    .clone()
    .text()
    .then(
      (body) => {
        const relaySaidSo = body.trim() === RELAY_UNREACHABLE;
        if (!relaySaidSo) answered += 1;
        set(relaySaidSo);
      },
      () => undefined,
    );
}

/**
 * How OpenBot is asked whether it answers: the cheapest request it answers. Set once, by the app's
 * query client (`lib/desktop/connection-lost.ts`).
 */
export function setReachabilityCheck(ask: () => Promise<void>): void {
  check = ask;
}

/**
 * A request got no answer at all: `fetch` rejected. A request the page gave up on is not that; only
 * the network failing is (`fetch` rejects those with a TypeError).
 *
 * ONE READ GETTING NO ANSWER IS NOT OPENBOT BEING AWAY. A browser extension, a proxy or a firewall
 * can refuse one address while every other is answered, and one request can drop on a network that
 * otherwise works. So the verdict comes from OpenBot's own check, asked once now: OpenBot is away
 * only when that check got no answer and no other request was answered while it was on its way.
 * Otherwise the read simply failed, and is retried and shown as any failed read is. As TanStack
 * Query decides it is offline from the browser's own online and offline events, never from one
 * query failing (its onlineManager), and as Slack's banner follows its own connection, not any one
 * request. A browser that says it is offline has nothing to check with: that is the verdict.
 *
 * SEEN ON STAGING: one read blocked at the network while every other was answered showed the
 * connection line, emptied the lists under it, and asked that read again in bursts every few
 * seconds for as long as it was blocked.
 */
export function noteNoAnswer(error: unknown): void {
  if (!(error instanceof TypeError) || unreachable) return;
  const browserOffline =
    typeof navigator !== "undefined" && navigator.onLine === false;
  if (browserOffline || check === undefined) {
    set(true);
    return;
  }
  if (checking) return;
  const before = answered;
  const ask = check;
  checking = ask()
    .catch(() => undefined)
    .then(() => {
      if (answered === before) set(true);
    })
    .finally(() => {
      checking = undefined;
    });
}

/** The signals OpenBot's own check is sent with (`checkSignal`). */
const checkSignals = new WeakSet<AbortSignal>();

/**
 * A signal to send OpenBot's own check with, so it is known for one. THE CHECK IS NOT A FAILED
 * REQUEST: it is how the app asks whether OpenBot answers, and its getting no answer is already the
 * connection line. So it is never kept for the troubleshooting logs or a bug report's recent failures
 * (`isReachabilityCheck`, lib/client.ts), as Slack's help on connection trouble lists the person's
 * own failed actions, never its own connection probes. SEEN IN TESTS: every request with no answer
 * left a second line in the logs, the check's, that said nothing the first did not.
 */
export function checkSignal(): AbortSignal {
  const signal = new AbortController().signal;
  checkSignals.add(signal);
  return signal;
}

/** Whether a request is OpenBot's own check (`checkSignal`). */
export function isReachabilityCheck(
  signal: AbortSignal | null | undefined,
): boolean {
  return signal != null && checkSignals.has(signal);
}

/** Settles once the check a request with no answer started has its verdict; at once if none runs. */
export function reachabilityChecked(): Promise<void> {
  return checking ?? Promise.resolve();
}

/**
 * OpenBot is known not to be reachable by another way than a request: OpenBot Desktop said so when
 * asked to renew the sign-in (`sign_in_refused` answering `unreachable`). The line shows until the
 * next request that gets an answer.
 */
export function noteUnreachable(): void {
  set(true);
}

/** For `useSyncExternalStore`. */
export function subscribeReachability(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True from an unanswered request until the next answered one. */
export function openbotUnreachable(): boolean {
  return unreachable;
}
