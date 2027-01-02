/**
 * What the person typed and hasn't saved, kept across a hosted sign-in renewal's round trip
 * (renewal.ts) and put back once the page is back.
 *
 * The round trip leaves the page and opens it again from nothing, so whatever was typed into a field
 * and not saved yet was gone: a search, a note, the next address to invite, typed beside the change
 * that was refused. The refused write is sent again on its own (`takePendingWrite`); this keeps the
 * rest, as WCAG 2.2.5 (Re-authenticating) asks: nothing a person entered is lost to signing in again.
 *
 * - Only text a person typed: a field they typed into since the page opened (`watchTyping`) that is
 *   still on the page and has text in it. Never a password, a one-time code or a card number.
 * - Not what the refused write carries. That write is sent again by itself, and its field would
 *   otherwise come back filled after it was saved.
 * - In the tab's own storage, for the trip only: taken the moment the page is back, put back once,
 *   and only on the page it was typed on.
 * - A field is found again by what names it to a person (its `name`, its label, its placeholder),
 *   never by React's generated ids, which change from one opening of a page to the next.
 * - Put back the way typing puts text in, so the page's own state (React's) hears it.
 *
 * Imports nothing of the app, so the transport reaches it through renewal.ts.
 */

/** Where the typing waits during the round trip. */
export const KEPT_TYPING = "openbot-renewal-typing";

/** How long the page back is watched for its fields to show, as its data loads. */
export const RESTORE_WINDOW_MS = 15_000;

type KeptField = { key: string; value: string };
type KeptTyping = { path: string; fields: KeptField[] };
type Typed = HTMLInputElement | HTMLTextAreaElement;

/** The fields a person typed into on this page since it opened. */
const typedInto = new Set<Typed>();

/** The kinds of `<input>` whose text is kept. A password, a file or a checkbox is not text to keep. */
const TEXT_INPUTS = new Set([
  "",
  "text",
  "search",
  "email",
  "url",
  "tel",
  "number",
]);

/** Autocomplete tokens that mark a secret nobody would want kept anywhere, even for a moment. */
const SECRET = /\b(password|one-time-code|cc-)/i;

function isTextField(target: unknown): target is Typed {
  if (typeof HTMLInputElement === "undefined") return false;
  const secret = (field: Element) =>
    SECRET.test(field.getAttribute("autocomplete") ?? "");
  if (target instanceof HTMLTextAreaElement) return !secret(target);
  if (!(target instanceof HTMLInputElement)) return false;
  return (
    TEXT_INPUTS.has((target.getAttribute("type") ?? "").toLowerCase()) &&
    !secret(target)
  );
}

/** React's generated ids (`useId`): `:r5:` or `«r5»`, different on each opening of a page. */
const GENERATED_ID = /[:«»]/;

/** What names a field to a person, the same each time the page opens. */
function nameOf(field: Typed): string | null {
  const named = field.getAttribute("name");
  if (named) return `name:${named}`;
  const labelled = field.getAttribute("aria-label")?.trim();
  if (labelled) return `label:${labelled}`;
  const label = field.labels?.[0]?.textContent?.trim();
  if (label) return `label:${label}`;
  const placeholder = field.getAttribute("placeholder")?.trim();
  if (placeholder) return `placeholder:${placeholder}`;
  if (field.id && !GENERATED_ID.test(field.id)) return `id:${field.id}`;
  return null;
}

function textFields(): Typed[] {
  return Array.from(document.querySelectorAll<Typed>("input, textarea")).filter(
    isTextField,
  );
}

/** A field's name with which of the page's fields of that name it is, so the nth is found again. */
function keyOf(field: Typed, fields: Typed[]): string | null {
  const name = nameOf(field);
  if (name === null) return null;
  const same = fields.filter((other) => nameOf(other) === name);
  return `${field.localName}|${name}|${same.indexOf(field)}`;
}

/**
 * Hear what the person types into the page's fields from now on. Returns how to stop. The root
 * starts it once (`RenewalNotices`).
 */
export function watchTyping(): () => void {
  const heard = (event: Event) => {
    if (isTextField(event.target)) typedInto.add(event.target);
  };
  document.addEventListener("input", heard, true);
  return () => {
    document.removeEventListener("input", heard, true);
    typedInto.clear();
  };
}

/**
 * The text a write carries: each string in a JSON body, each field of a form. A field holding one
 * of them is the write's own, and is sent again with it.
 */
export function carriedBy(
  write: {
    body?: string;
    kept?: { kind: string; fields?: ({ value: string } | object)[] };
  } | null,
): Set<string> {
  const carried = new Set<string>();
  const walk = (value: unknown) => {
    if (typeof value === "string") carried.add(value);
    else if (Array.isArray(value)) for (const one of value) walk(one);
    else if (value && typeof value === "object")
      for (const one of Object.values(value)) walk(one);
  };
  if (typeof write?.body === "string")
    try {
      walk(JSON.parse(write.body));
    } catch {
      for (const [, value] of new URLSearchParams(write.body))
        carried.add(value);
    }
  for (const field of write?.kept?.fields ?? [])
    if ("value" in field && typeof field.value === "string")
      carried.add(field.value);
  return carried;
}

/**
 * Keep what the person typed and hasn't saved, as the page leaves for the round trip. `carried` is
 * the text the refused write carries (`carriedBy`), left out here.
 */
export function keepTyping(storage: Storage | null, carried: Set<string>) {
  if (!storage || typeof document === "undefined") return;
  const fields = textFields();
  const kept: KeptField[] = [];
  for (const field of typedInto) {
    if (!field.isConnected) {
      typedInto.delete(field);
      continue;
    }
    if (field.disabled || field.readOnly || !isTextField(field)) continue;
    const value = field.value;
    if (value.trim() === "" || carried.has(value) || carried.has(value.trim()))
      continue;
    const key = keyOf(field, fields);
    if (key !== null) kept.push({ key, value });
  }
  try {
    if (kept.length === 0) storage.removeItem(KEPT_TYPING);
    else
      storage.setItem(
        KEPT_TYPING,
        JSON.stringify({
          path: window.location.pathname,
          fields: kept,
        } satisfies KeptTyping),
      );
  } catch {
    // Nowhere to keep it: the trip goes ahead, as it did before anything was kept.
  }
}

/** Let go of what was kept for the trip without putting it back: another person is signed in now. */
export function forgetKeptTyping(storage: Storage | null) {
  try {
    storage?.removeItem(KEPT_TYPING);
  } catch {
    // Nowhere it could be read back from either.
  }
}

/** Set a field's text as typing does, so the page's own state (React's among it) hears it. */
function put(field: Typed, value: string) {
  // The element's own `value` setter, past any a library put on the element itself (React keeps
  // one there to tell what changed), so the input event below reads as a change.
  let prototype: object | null = Object.getPrototypeOf(field);
  let set: ((this: Typed, value: string) => void) | undefined;
  while (prototype && !set) {
    set = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    prototype = Object.getPrototypeOf(prototype);
  }
  if (set) set.call(field, value);
  else field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Back from the round trip: put what was kept back into its fields, each as it shows on the page.
 * Taken from storage at once, so it is put back once and never on a later opening. A field that
 * doesn't show within {@link RESTORE_WINDOW_MS} (in a dialog that is closed now) is let go. Answers
 * how many fields were waiting.
 */
export function restoreTyping(storage: Storage | null): number {
  if (!storage || typeof document === "undefined") return 0;
  let kept: KeptTyping | null;
  try {
    const text = storage.getItem(KEPT_TYPING);
    if (text === null) return 0;
    storage.removeItem(KEPT_TYPING);
    kept = JSON.parse(text) as KeptTyping;
  } catch {
    return 0;
  }
  if (kept?.path !== window.location.pathname || !Array.isArray(kept.fields))
    return 0;
  const waiting = new Map<string, string>();
  for (const field of kept.fields)
    if (typeof field?.key === "string" && typeof field.value === "string")
      waiting.set(field.key, field.value);
  const count = waiting.size;
  if (count === 0) return 0;

  let observer: MutationObserver | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    observer?.disconnect();
    clearTimeout(timer);
  };
  const place = () => {
    const fields = textFields();
    for (const field of fields) {
      const key = keyOf(field, fields);
      const value = key === null ? undefined : waiting.get(key);
      if (key === null || value === undefined) continue;
      waiting.delete(key);
      if (field.value !== value) put(field, value);
    }
    if (waiting.size === 0) stop();
  };
  observer = new MutationObserver(place);
  observer.observe(document.body, { childList: true, subtree: true });
  timer = setTimeout(stop, RESTORE_WINDOW_MS);
  // Once the page has finished drawing, not in the middle of it (this is called from an effect):
  // a page's state hears typing only between its renders.
  setTimeout(place, 0);
  return count;
}
