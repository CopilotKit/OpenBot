/**
 * Renewing a hosted OpenBot's sign-in without asking the person anything.
 *
 * On a hosted OpenBot an admin's actions carry a proof from OpenBot by CopilotKit that lasts an
 * hour. When it has run out, OpenBot refuses the action with 401 and the code
 * `HOSTED_SIGN_IN_RENEWAL_REQUIRED`, naming where sign-in renews it (`OpenBot-Sign-In`). That is not
 * being signed out: the session still works. The page goes through the hosted sign-in and comes
 * back where it was, with a marker on its address. The person is still signed in to OpenBot by
 * CopilotKit, so the round trip takes no clicks; the page then reads everything again, and says
 * so in case what they were doing needs doing again.
 *
 * A second refusal soon after a round trip means it can't renew by itself (a pop-up blocked, the
 * account signed out there): the person is offered "Sign in again" to that address instead of
 * being sent round in a loop.
 *
 * INSIDE OPENBOT DESKTOP'S WINDOW ON THE OPENBOT'S OWN ADDRESS the window never leaves for the
 * hosted sign-in: Google and the hosted sign-in belong in the person's own browser. The renewal is
 * opened there instead, and the window stays where it is, offering "Try again". The proof is kept
 * for the person on the server, so a renewal finished in the browser serves the window too. Back in
 * the window (it has the focus again, or Try again), the page asks again and sends the kept write
 * once (`components/auth/renewal-notices.tsx`).
 *
 * Embedded, the window is the host page's and is never sent anywhere: the host's assertion renews
 * the session (`lib/embed/session.ts`), so nothing here navigates.
 *
 * Whenever the page itself leaves for the hosted sign-in, what the person typed and hasn't saved
 * goes with them and is put back (`kept-typing.ts`). In Desktop's window, where the page stays, there
 * is nothing to keep.
 *
 * Imports nothing of the app but the hosted sign-in's address, the window's own way to the browser
 * and the embed settings, so the transport (`lib/client.ts`) can call it.
 */

import { sessionStore } from "@openbot/shared/browser-storage";
import {
  inDesktopCookieMode,
  openInPersonsBrowser,
} from "@/lib/desktop/window-sign-in";
import { embedConfig } from "@/lib/embed/config";
import { HOSTED_SIGN_IN_PATH } from "./hosted";
import { carriedBy, keepTyping } from "./kept-typing";
import { fittedReturn } from "./return-address";

/** The API's code for a proof that has run out. */
export const RENEWAL_REQUIRED = "HOSTED_SIGN_IN_RENEWAL_REQUIRED";

/** The header that names where sign-in renews it. */
export const SIGN_IN_HEADER = "OpenBot-Sign-In";

/** Where the hosted sign-in starts when the header says nothing usable. */
const HOSTED_SIGN_IN = HOSTED_SIGN_IN_PATH;

/** The marker on the address a renewal comes back to. */
export const RENEWED_MARKER = "openbot-renewed";

/** How long after one round trip another refusal is a loop, not a new expiry. */
const LOOP_WINDOW_MS = 2 * 60_000;

const STARTED = "openbot-renewal-started";

/** Whether a failure is the hosted sign-in needing renewal, which is never being signed out. */
export function renewalRequired(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return status === 401 && code === RENEWAL_REQUIRED;
}

/**
 * Where to send the browser: the sign-in the server named (a path on this OpenBot, else the hosted
 * sign-in's own), returning to `href` with the marker on it. A page too long to ride in `returnTo`
 * comes back as its path, its query kept in this tab until then (`fittedReturn`).
 */
export function renewalAddress(signIn: string | null, href: string): string {
  const start =
    signIn?.startsWith("/") && !signIn.startsWith("//")
      ? signIn
      : HOSTED_SIGN_IN;
  const back = new URL(
    fittedReturn(href, { reserve: RENEWED_MARKER.length + 3 }),
  );
  back.searchParams.set(RENEWED_MARKER, "1");
  const address = new URL(start, back.origin);
  address.searchParams.set("returnTo", back.href);
  return `${address.pathname}${address.search}`;
}

type Listener = (address: string) => void;
const listeners = new Set<Listener>();

/** What the page does, kept here so a test can stand in for the browser. */
export const renewalDeps = {
  navigate: (address: string) => window.location.assign(address),
  now: () => Date.now(),
  storage: (): Storage | null => {
    try {
      return sessionStore();
    } catch {
      return null;
    }
  },
  /** Whether this is OpenBot Desktop's window on the OpenBot's own address (cookie mode). */
  inWindow: () => inDesktopCookieMode(),
  /** Open `address` in the person's own browser. False from a desktop app that can't. */
  openInBrowser: (address: string) => openInPersonsBrowser(address),
};

/** How many renewals were asked for since the page loaded, so a caller can tell whether one was. */
let renewalsAskedFor = 0;

/** How many renewals were asked for since the page loaded. */
export function renewalsAsked(): number {
  return renewalsAskedFor;
}

/** Where the write a renewal interrupted waits, to be sent again once the page is back. */
const PENDING = "openbot-renewal-pending";

/** A file or a blob as it is kept: its name where it has one, its type, and its bytes as base64. */
type KeptFile = { name?: string; type: string; base64: string };

/** A body that isn't text, kept as text to be built again: a form's fields and files, or bytes. */
export type KeptBody =
  | {
      kind: "form";
      fields: (
        | { name: string; value: string }
        | { name: string; file: KeptFile }
      )[];
    }
  | { kind: "bytes"; file: KeptFile };

/**
 * A write the renewal interrupted, exactly as it was sent: its address, method, headers (its
 * Idempotency-Key among them) and body. Sent again once with the same key, so a write that did land
 * the first time is answered as a repeat, never done twice. A body that was text is `body`; a form
 * with files or a file is `kept`, and built again when it is sent (`pendingWriteBody`).
 */
export type PendingWrite = {
  path: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  kept?: KeptBody;
};

/**
 * The most of a form's files or a blob a write keeps for the way back, before base64: past it, the
 * write is not kept and the person is told to do it again. The tab's storage holds a few megabytes.
 */
export const MOST_KEPT_BYTES = 2 * 1024 * 1024;

/** A key for one write, as `idempotencyKey` (lib/api/request.ts) makes them, without importing it. */
function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function base64Of(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let at = 0; at < text.length; at += 1) bytes[at] = text.charCodeAt(at);
  return bytes;
}

async function keptFile(blob: Blob): Promise<KeptFile> {
  return {
    ...(blob instanceof File ? { name: blob.name } : {}),
    type: blob.type,
    base64: base64Of(new Uint8Array(await blob.arrayBuffer())),
  };
}

/** Whether a body is a plain object, which a caller meant to send as JSON. */
function plainObject(body: unknown): body is Record<string, unknown> {
  if (typeof body !== "object" || body === null) return false;
  const prototype = Object.getPrototypeOf(body);
  return prototype === Object.prototype || prototype === null;
}

/**
 * A body as it can be kept, with the content type it goes with when it sets one; null when it
 * can't be: a stream, which is read once and gone, or files past {@link MOST_KEPT_BYTES}.
 *
 * Text as it is (JSON among it: `lib/client.ts` serialises an object's body before it goes), a plain
 * object as its JSON, a form's fields (`URLSearchParams`) as the text they are sent as, and a form
 * with files (`FormData`), a file or a blob, or bytes, with their bytes.
 */
async function keepBody(
  body: unknown,
): Promise<
  { body: string; type?: string } | { kept: KeptBody; type?: string } | null
> {
  if (typeof body === "string") return { body };
  if (body instanceof URLSearchParams)
    return {
      body: body.toString(),
      type: "application/x-www-form-urlencoded;charset=UTF-8",
    };
  if (body instanceof FormData) {
    let size = 0;
    for (const [, value] of body)
      if (typeof value !== "string") size += value.size;
    if (size > MOST_KEPT_BYTES) return null;
    const fields: Extract<KeptBody, { kind: "form" }>["fields"] = [];
    for (const [name, value] of body)
      fields.push(
        typeof value === "string"
          ? { name, value }
          : { name, file: await keptFile(value) },
      );
    return { kept: { kind: "form", fields } };
  }
  if (body instanceof Blob) {
    if (body.size > MOST_KEPT_BYTES) return null;
    return { kept: { kind: "bytes", file: await keptFile(body) } };
  }
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    const bytes =
      body instanceof ArrayBuffer
        ? new Uint8Array(body)
        : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    if (bytes.byteLength > MOST_KEPT_BYTES) return null;
    return {
      kept: { kind: "bytes", file: { type: "", base64: base64Of(bytes) } },
    };
  }
  if (plainObject(body))
    return { body: JSON.stringify(body), type: "application/json" };
  return null;
}

/**
 * The write `init` is, kept to be sent again once the page is back: every write (not a read) the
 * renewal interrupted. OpenBot refused it for renewal (401 `HOSTED_SIGN_IN_RENEWAL_REQUIRED`) before
 * doing anything, so sending it again does it once. It goes with an Idempotency-Key all the same, so
 * a second sending is answered as a repeat and never done twice: its own, or one given here when it
 * had none. Its body is kept whatever kind it is (`keepBody`); only one that can't be (a stream, or
 * files too large to keep) leaves it unkept, and the person is told to do it again.
 */
export async function keepPendingWrite(
  path: string,
  init: RequestInit,
): Promise<PendingWrite | null> {
  const method = (init.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return null;
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, name) => {
    // Lowercase whatever the `Headers` in use gives: header names are case-insensitive.
    headers[name.toLowerCase()] = value;
  });
  if (!headers["idempotency-key"])
    headers["idempotency-key"] = newIdempotencyKey();
  if (init.body === undefined || init.body === null)
    return { path, method, headers };
  const kept = await keepBody(init.body).catch(() => null);
  if (!kept) return null;
  if ("kept" in kept && kept.kept.kind === "form")
    // A form sets its own type, with the boundary between its parts, each time it is sent.
    delete headers["content-type"];
  if (kept.type && !headers["content-type"])
    headers["content-type"] = kept.type;
  return "kept" in kept
    ? { path, method, headers, kept: kept.kept }
    : { path, method, headers, body: kept.body };
}

/** The body a kept write is sent again with, built again from what was kept. */
export function pendingWriteBody(write: PendingWrite): BodyInit | undefined {
  if (write.kept === undefined) return write.body;
  const blob = (file: KeptFile) =>
    file.name === undefined
      ? new Blob([bytesOf(file.base64)], { type: file.type })
      : new File([bytesOf(file.base64)], file.name, { type: file.type });
  if (write.kept.kind === "bytes") return blob(write.kept.file);
  const form = new FormData();
  for (const field of write.kept.fields)
    if ("value" in field) form.append(field.name, field.value);
    else form.append(field.name, blob(field.file), field.file.name);
  return form;
}

/**
 * Renew: through the hosted sign-in and back, or, where that already happened moments ago, offer
 * "Sign in again" (`onRenewalNeedsClick`). The write that was refused, if it can be sent again, is
 * kept for the page to send once it is back (`takePendingWrite`). Answers which it did.
 */
export function renewHostedSignIn(
  signIn: string | null,
  write: PendingWrite | null = null,
): "sent" | "offered" | "skipped" {
  if (embedConfig()) return "skipped";
  renewalsAskedFor += 1;
  const address = renewalAddress(signIn, window.location.href);
  const storage = renewalDeps.storage();
  if (write)
    try {
      storage?.setItem(PENDING, JSON.stringify(write));
    } catch {
      // Nowhere to keep it: back from the round trip, the person is told to do it again.
    }
  const started = Number(storage?.getItem(STARTED) ?? 0);
  if (started && renewalDeps.now() - started < LOOP_WINDOW_MS) {
    for (const listener of [...listeners]) listener(address);
    return "offered";
  }
  try {
    storage?.setItem(STARTED, String(renewalDeps.now()));
  } catch {
    // Nowhere to keep it: the next refusal renews again, which is what it would do anyway.
  }
  if (renewalDeps.inWindow()) {
    // In the person's browser, and the window offers Try again. A desktop app that can't open it there renews here.
    void renewalDeps.openInBrowser(address).then(
      (opened) => {
        if (opened) return;
        // The window itself leaves after all: what was typed goes with it.
        keepTypingForTrip();
        renewalDeps.navigate(address);
      },
      () => undefined,
    );
    for (const listener of [...listeners]) listener(address);
    return "offered";
  }
  keepTypingForTrip();
  renewalDeps.navigate(address);
  return "sent";
}

/**
 * Keep what the person typed and hasn't saved, as the page leaves for the round trip: by itself, or
 * on "Sign in again". What the refused write carries is left out, as it is sent again on its own.
 */
export function keepTypingForTrip(): void {
  const storage = renewalDeps.storage();
  let write: PendingWrite | null = null;
  try {
    const kept = storage?.getItem(PENDING);
    write = kept ? (JSON.parse(kept) as PendingWrite) : null;
  } catch {
    // No write kept, or none readable: everything typed is kept.
  }
  keepTyping(storage, carriedBy(write));
}

/** Hear when renewing needs the person's click. Returns how to stop. */
export function onRenewalNeedsClick(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Whether this page is the end of a round trip: its address carries the marker, which is taken off
 * so a reload or a shared link isn't taken for another.
 */
/** The write a round trip interrupted, taken so it is sent once and only once. Null when there is none. */
export function takePendingWrite(): PendingWrite | null {
  const storage = renewalDeps.storage();
  const kept = storage?.getItem(PENDING) ?? null;
  if (kept === null) return null;
  try {
    storage?.removeItem(PENDING);
  } catch {
    // Taken already for this page either way: it is sent once.
  }
  try {
    const write = JSON.parse(kept) as PendingWrite;
    return typeof write?.path === "string" &&
      typeof write.method === "string" &&
      typeof write.headers === "object" &&
      (write.kept === undefined ||
        write.kept.kind === "form" ||
        write.kept.kind === "bytes")
      ? write
      : null;
  } catch {
    return null;
  }
}

export function finishRenewal(): boolean {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(RENEWED_MARKER)) return false;
  url.searchParams.delete(RENEWED_MARKER);
  window.history.replaceState(window.history.state, "", url.href);
  return true;
}
