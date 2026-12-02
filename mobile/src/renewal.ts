/**
 * A hosted OpenBot's sign-in that needs renewing. The request function says so here (src/api/request.ts):
 *
 * - Something the person did (a write) renews it in the in-app browser by itself, through {@link renewOnce}: however
 *   many requests are refused together, the browser opens once, and each is sent again when it closes.
 * - A read (a screen opening, a read an event started) never opens the browser by itself: it says renewing needs the
 *   person ({@link reportRenewalNeedsClick}), and Home offers "Sign in again".
 *
 * Once a renewal worked, {@link reportRenewed} says so, so the offer goes and what the screens show is read again. It
 * imports nothing, so it can be tested without a phone.
 */

type Listener = (signIn: string) => void;
const listeners = new Set<Listener>();

/** Renewing needs the person: `signIn` is the path that renews it. */
export function reportRenewalNeedsClick(signIn: string): void {
  for (const listener of [...listeners]) listener(signIn);
}

/** Hear each time it happens. Returns how to stop hearing. */
export function onRenewalNeedsClick(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let underway: Promise<void> | undefined;
/** Renew with `renew`, unless a renewal is already on its way: then wait for that one. */
export function renewOnce(renew: () => Promise<void>): Promise<void> {
  underway ??= renew().finally(() => {
    underway = undefined;
  });
  return underway;
}

const renewedListeners = new Set<() => void>();
/** A request sent again after a renewal was answered: the sign-in works again. */
export function reportRenewed(): void {
  for (const listener of [...renewedListeners]) listener();
}
/** Hear each time a renewal worked. Returns how to stop hearing. */
export function onRenewed(listener: () => void): () => void {
  renewedListeners.add(listener);
  return () => {
    renewedListeners.delete(listener);
  };
}
