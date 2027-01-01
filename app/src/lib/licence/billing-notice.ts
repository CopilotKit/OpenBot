/**
 * The notice of a failed payment that somebody closed on this page, and who.
 *
 * The server says when it is due (`noticeDue`), at each sign-in and once in 24 hours after that, for each
 * person in an organization. It stays due through reloads and on every device until the person closes
 * it, and only closing it is told to the server. So that a press closes it at once, and closes it here
 * even when the server couldn't be told, it is kept here too: until the server says it is no longer due,
 * or this page is loaded again.
 */
let closedBy: string | null = null;
const listeners = new Set<() => void>();

function change(next: string | null): void {
  if (next === closedBy) return;
  closedBy = next;
  for (const listener of listeners) listener();
}

/** `reader` is the person and the organization, so closing one organization's leaves another's. */
export const closeBillingNotice = (reader: string) => change(reader);
/** The server has it, so the next time it is due it shows. */
export const forgetClosedBillingNotice = () => change(null);

/** For `useSyncExternalStore`. */
export function onBillingNotice(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const billingNoticeClosedBy = (): string | null => closedBy;
