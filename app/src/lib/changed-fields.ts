/**
 * What a save sends: only the fields the person changed since the form opened.
 *
 * A form opens with a record's values and saves them back. Two tabs (or a tab and a Bot) can change
 * the same record while one form is open. A save that sends a field the person never touched writes
 * the value it opened with back over whatever was saved since: a rename in a stale tab put a
 * routine's old time back. So every edit form compares what it holds now with what it OPENED with,
 * never with the record as it was refetched since, and sends only what differs. The server changes
 * only the fields sent, so a field this form left alone keeps the newest value, whoever saved it.
 *
 * This is how the APIs people's edits go through work: Google's update mask, Microsoft Graph,
 * GitHub, Linear, Notion, Jira and Stripe all send, or keep, only the fields given.
 *
 * Values compare by content, so an array or object field rebuilt with the same entries is no
 * change. `undefined` on either side is a field this form doesn't edit, and is never sent.
 */
export function changedFields<T extends object>(
  opened: T,
  now: { [K in keyof T]?: T[K] | undefined },
): Partial<T> {
  const changes: Partial<T> = {};
  for (const name of Object.keys(now) as (keyof T)[]) {
    const value = now[name];
    if (value === undefined) continue;
    if (!sameValue(opened[name], value)) changes[name] = value;
  }
  return changes;
}

/** Equal by content: the same primitives, arrays of equal entries, objects of equal fields. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b))
    return (
      a.length === b.length && a.every((entry, at) => sameValue(entry, b[at]))
    );
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const names = Object.keys(left).filter((name) => left[name] !== undefined);
  const others = Object.keys(right).filter((name) => right[name] !== undefined);
  return (
    names.length === others.length &&
    names.every((name) => sameValue(left[name], right[name]))
  );
}
