/**
 * Renewing a hosted OpenBot's sign-in, with the page kept where it is.
 *
 * On a hosted OpenBot an admin's actions carry a proof from OpenBot by CopilotKit that lasts an
 * hour. When it has run out, OpenBot refuses the action with 401 and the code
 * `HOSTED_SIGN_IN_RENEWAL_REQUIRED`, naming where sign-in renews it (`OpenBot-Sign-In`). That is not
 * being signed out: the session still works.
 *
 * THE PAGE NEVER LEAVES BY ITSELF. Sending the whole tab to the hosted sign-in leaves a person whose
 * CopilotKit session has ended (while OpenBot's has not) on a sign-in page, with what they asked for
 * not done, which reads as being signed out. So the page stays, with what the person typed, and offers the renewal in
 * place ("Confirm it's you"); its click opens the hosted sign-in in a window of its own (a browser
 * opens one only from a click). When that window comes back, signed in, it tells this page and
 * closes, and this page sends the refused write again, once. As Clerk's reverification does
 * (clerk.com/docs/guides/secure/reverification: a modal over the page, then the request retried) and
 * GitHub's sudo mode (docs.github.com, "Sudo mode": the action goes on once confirmed). Where the
 * window can't open (pop-ups blocked), that click takes the page through the sign-in and back
 * instead, with what was typed and the write kept (`kept-typing.ts`).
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
 * goes with them and is put back (`kept-typing.ts`). Where the page stays, there is nothing to keep.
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
import { pagePerson } from "@/lib/page-person";
import { HOSTED_SIGN_IN_PATH } from "./hosted";
import { carriedBy, forgetKeptTyping, keepTyping } from "./kept-typing";
import { fittedReturn } from "./return-address";

/** The API's code for a proof that has run out. */
export const RENEWAL_REQUIRED = "HOSTED_SIGN_IN_RENEWAL_REQUIRED";

/** The header that names where sign-in renews it. */
export const SIGN_IN_HEADER = "OpenBot-Sign-In";

/** Where the hosted sign-in starts when the header says nothing usable. */
const HOSTED_SIGN_IN = HOSTED_SIGN_IN_PATH;

/**
 * The marker on the address a renewal comes back to: `1` for this page back from the round trip,
 * `window` for the window the renewal was opened in ({@link renewInWindow}), which only says so.
 */
export const RENEWED_MARKER = "openbot-renewed";

/** The marker's value on the address the renewal's own window comes back to. */
const IN_WINDOW = "window";

/** The name of the renewal's window, so a second click brings the same one forward. */
const RENEWAL_WINDOW = "openbot-sign-in";

/** What the renewal's window, back and signed in, says to the page that opened it. */
export const RENEWED_CHANNEL = "openbot-renewal";

/** How long after one round trip another refusal is a loop, not a new expiry (Desktop's window). */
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
 * comes back as its path, its query kept in this tab until then (`fittedReturn`). `inWindow` for
 * the renewal's own window, whose way back only says it is done.
 */
export function renewalAddress(
  signIn: string | null,
  href: string,
  inWindow = false,
): string {
  const start =
    signIn?.startsWith("/") && !signIn.startsWith("//")
      ? signIn
      : HOSTED_SIGN_IN;
  const marker = inWindow ? IN_WINDOW : "1";
  const back = new URL(
    fittedReturn(href, { reserve: RENEWED_MARKER.length + marker.length + 2 }),
  );
  back.searchParams.set(RENEWED_MARKER, marker);
  const address = new URL(start, back.origin);
  address.searchParams.set("returnTo", back.href);
  return `${address.pathname}${address.search}`;
}

/**
 * A renewal to offer in place: `address` takes this page through the sign-in and back, and
 * `windowAddress` is the same sign-in for a window of its own, which comes back only to say so.
 */
export type RenewalOffer = { address: string; windowAddress: string };
type Listener = (offer: RenewalOffer) => void;
const listeners = new Set<Listener>();

/** What the page does, kept here so a test can stand in for the browser. */
export const renewalDeps = {
  navigate: (address: string) => window.location.assign(address),
  /** Open `address` in a window of its own. Null where the browser refused (pop-ups blocked). */
  openWindow: (address: string): Window | null =>
    window.open(address, RENEWAL_WINDOW, "popup,width=520,height=720"),
  /** Close this window: the renewal's own, once it is done. */
  closeWindow: () => window.close(),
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
  /** Who the page is for now: the last person OpenBot answered as signed in here. */
  person: (): string | undefined => pagePerson(),
  /**
   * Whether the renewed session is still the person's the page was for, read from OpenBot itself
   * (person-change.ts): "same", "another" (the page was forgotten), or "unknown" when OpenBot
   * couldn't say (nothing was forgotten, and the page said so). `was`: who that was, noted as the
   * renewal was offered, which a page opened afresh can't know by itself.
   */
  who: async (was?: string): Promise<RenewedAs> => {
    const { whoAfterRenewal } = await import("./person-change");
    return whoAfterRenewal(was);
  },
};

/** Who a renewal signed in, against the person it was offered for. */
export type RenewedAs = "same" | "another" | "unknown";

/** Who the page was for when the renewal was offered, kept for a round trip. */
const TRIP_PERSON = "openbot-renewal-person";

/** Kept for the page opened afresh after another person turned out signed in, to say why. */
const ANOTHER_PERSON_NOTE = "openbot-renewal-another-person";

/** The refusal's code for a write not sent because another person is signed in now. */
export const RENEWAL_ANOTHER_PERSON = "RENEWAL_ANOTHER_PERSON";

/** What the page says when the renewal signed in another person than the one it was for. */
export const ANOTHER_PERSON_SAID =
  "A different account is signed in now. What you were doing wasn't sent.";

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
 * Renew, with the page kept where it is: the renewal is offered in place (`onRenewalNeedsClick`),
 * and its click opens it in a window of its own (`renewInWindow`). Inside OpenBot Desktop's window,
 * it opens in the person's browser at once, and the window offers "Try again"; where that already
 * happened moments ago, it is only offered again. The write that was refused, if it can be sent
 * again, is kept for the page to send once the renewal is done (`takePendingWrite`). Never sends the
 * page anywhere by itself. Answers which it did.
 */
export function renewHostedSignIn(
  signIn: string | null,
  write: PendingWrite | null = null,
): "offered" | "skipped" {
  if (embedConfig()) return "skipped";
  renewalsAskedFor += 1;
  const href = window.location.href;
  const offer: RenewalOffer = {
    address: renewalAddress(signIn, href),
    windowAddress: renewalAddress(signIn, href, true),
  };
  const storage = renewalDeps.storage();
  if (write)
    try {
      storage?.setItem(PENDING, JSON.stringify(write));
    } catch {
      // Nowhere to keep it: once renewed, the person is told to do it again.
    }
  // Whose it is, so it is sent again only as them (`renewedAs`).
  const person = renewalDeps.person();
  try {
    if (person) storage?.setItem(TRIP_PERSON, person);
  } catch {
    // Nowhere to keep it: the page back can't tell, and goes by what it reads then.
  }
  const offerIt = () => {
    for (const listener of [...listeners]) listener(offer);
    return "offered" as const;
  };
  if (!renewalDeps.inWindow()) {
    // Made before it is offered, so an answer to the offer reaches every write that waits on it.
    void offeredRenewal();
    return offerIt();
  }
  const started = Number(storage?.getItem(STARTED) ?? 0);
  if (started && renewalDeps.now() - started < LOOP_WINDOW_MS) return offerIt();
  try {
    storage?.setItem(STARTED, String(renewalDeps.now()));
  } catch {
    // Nowhere to keep it: the next refusal opens it again, which is what it would do anyway.
  }
  // In the person's browser, and the window offers Try again. A desktop app that can't open it there renews here.
  void renewalDeps.openInBrowser(offer.address).then(
    (opened) => {
      if (opened) return;
      // The window itself leaves after all: what was typed goes with it.
      keepTypingForTrip();
      renewalDeps.navigate(offer.address);
    },
    () => undefined,
  );
  return offerIt();
}

/**
 * The person's click on the offer: the hosted sign-in in a window of its own, the page staying as it
 * is. Answers "window" when it opened, to be heard back from (`onRenewedInWindow`). Where the browser
 * refused the window (pop-ups blocked), the page goes through the sign-in and back instead, taking
 * what was typed with it, and this answers "page".
 */
export function renewInWindow(offer: RenewalOffer): "window" | "page" {
  if (renewalDeps.openWindow(offer.windowAddress)) return "window";
  keepTypingForTrip();
  renewalDeps.navigate(offer.address);
  return "page";
}

/**
 * How a renewal on offer ended: renewed as the person the page was for, put aside (the offer
 * closed), or renewed as another person or as someone OpenBot couldn't name, when nothing that
 * waited is sent.
 */
export type RenewalEnd =
  | "renewed"
  | "put aside"
  | "another person"
  | "not known";

/** The renewal on offer in this page, which writes refused for it wait on. Null while none is. */
let offered: {
  done: Promise<RenewalEnd>;
  settle: (end: RenewalEnd) => void;
} | null = null;

/** The renewal on offer, made once for every write that waits on it. */
function offeredRenewal(): Promise<RenewalEnd> {
  if (!offered) {
    let settle: (end: RenewalEnd) => void = () => undefined;
    const done = new Promise<RenewalEnd>((resolve) => {
      settle = resolve;
    });
    offered = { done, settle };
  }
  return offered.done;
}

/**
 * A write refused for renewal, in a browser tab: waits for the renewal on offer, and answers how it
 * ended. "renewed": the write is sent again where it was made and its screen shows the answer, as
 * Clerk's `useReverification` retries the request once the person is verified. "put aside": the write
 * fails with the refusal it had. "another person" or "not known": it is never sent
 * (`settleRenewal`). Null where
 * nothing is offered in this page to wait on (embedded, Desktop's window, or a read), and the refusal
 * stands at once.
 */
export function waitForRenewal(
  method: string | undefined,
): Promise<RenewalEnd> | null {
  const verb = (method ?? "GET").toUpperCase();
  if (verb === "GET" || verb === "HEAD") return null;
  if (embedConfig() || renewalDeps.inWindow()) return null;
  return offeredRenewal();
}

/**
 * Another person is signed in now than the one the page was for: nothing of the last one's is sent
 * or put back. The write kept for a round trip and the typing kept with it go. `leave`: the page
 * still holds what they had open and typed, so it opens afresh at the start, and says why there
 * (`tookAnotherPersonNote`), as signing in as someone else does.
 */
function anotherPersonSignedIn(leave: boolean): void {
  const storage = renewalDeps.storage();
  takePendingWrite();
  forgetKeptTyping(storage);
  try {
    storage?.removeItem(TRIP_PERSON);
    if (leave) storage?.setItem(ANOTHER_PERSON_NOTE, "1");
  } catch {
    // Nowhere to keep the note: the page opens afresh all the same.
  }
  if (leave) renewalDeps.navigate("/");
}

/** Whether this page was opened afresh because another person was signed in. Taken, so said once. */
export function tookAnotherPersonNote(): boolean {
  const storage = renewalDeps.storage();
  try {
    if (!storage || storage.getItem(ANOTHER_PERSON_NOTE) === null) return false;
    storage.removeItem(ANOTHER_PERSON_NOTE);
    return true;
  } catch {
    return false;
  }
}

/**
 * How the renewal on offer ended: renewed (its window came back signed in) or put aside. A renewed
 * write is sent again by whoever made it, so the one kept for a round trip is dropped, and never sent
 * twice. Before anything waiting goes on, OpenBot is asked who is signed in now: the window may have
 * signed in another account, and the last person's writes, words included, are never sent as the
 * next one's. Then the page opens afresh (`anotherPersonSignedIn`). Answers how it ended, or null
 * where nothing was on offer in this page.
 */
export async function settleRenewal(
  renewed: boolean,
): Promise<RenewalEnd | null> {
  const current = offered;
  offered = null;
  if (!renewed) {
    current?.settle("put aside");
    return current ? "put aside" : null;
  }
  takePendingWrite();
  if (!current) return null;
  const end = ENDS[await renewedAs(true)];
  current.settle(end);
  return end;
}

/** How a renewal on offer ends, by who it signed in. */
const ENDS: Record<RenewedAs, RenewalEnd> = {
  same: "renewed",
  another: "another person",
  // OpenBot couldn't say who: nothing is sent, and the page says so (person-change.ts).
  unknown: "not known",
};

/**
 * Who the renewal signed in, asked of OpenBot itself, against who it was offered for, noted then
 * (`TRIP_PERSON`): a page opened afresh knows nobody yet, and an answer read meanwhile (the page had
 * the focus again) may already be the next person's. "another": nothing of the last one's is sent or
 * put back (`anotherPersonSignedIn`). "unknown": nothing is sent either, and what was kept for the
 * trip stays, for a try once OpenBot can say.
 */
async function renewedAs(leave: boolean): Promise<RenewedAs> {
  const storage = renewalDeps.storage();
  let was: string | undefined;
  try {
    was = storage?.getItem(TRIP_PERSON) ?? undefined;
  } catch {
    was = undefined;
  }
  const who = await renewalDeps.who(was).catch(() => "unknown" as const);
  if (who === "another") anotherPersonSignedIn(leave);
  else if (who === "same")
    try {
      storage?.removeItem(TRIP_PERSON);
    } catch {
      // Left for the next renewal to replace.
    }
  return who;
}

/**
 * Back from the round trip, before the kept write is sent or the typing put back: who is signed in
 * now, against who it was for. "another": both go, unsent and not put back, and the page, which holds
 * nothing else of theirs, says why. Only "same" sends and puts back.
 */
export function backFromTrip(): Promise<RenewedAs> {
  return renewedAs(false);
}

/**
 * OpenBot Desktop's window, asking again with a kept write to send: who is signed in now, against who
 * it was for. The window never left, so it still holds what they had open; "another" opens it
 * afresh, the write unsent. Only "same" sends.
 */
export function windowAskedAgain(): Promise<RenewedAs> {
  return renewedAs(true);
}

/** Keep a write again, taken to be sent and not sent: OpenBot couldn't say who is signed in. */
export function keepPendingWriteAgain(write: PendingWrite): void {
  try {
    renewalDeps.storage()?.setItem(PENDING, JSON.stringify(write));
  } catch {
    // Nowhere to keep it: the person does it again, as they would have.
  }
}

/** Hear that the renewal's window came back signed in. Returns how to stop. */
export function onRenewedInWindow(listener: () => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => undefined;
  const channel = new BroadcastChannel(RENEWED_CHANNEL);
  channel.onmessage = () => listener();
  return () => channel.close();
}

/**
 * Keep what the person typed and hasn't saved, as the page leaves for the round trip: Desktop's
 * window that can't open the browser, or Continue where the renewal's own window was blocked. What
 * the refused write carries is left out, as it is sent again on its own.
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

/**
 * Whether this page is the end of a renewal: "page" for this page back from the round trip, "window"
 * for the renewal's own window back signed in, false for neither. The marker is taken off so a
 * reload or a shared link isn't taken for another.
 */
export function finishRenewal(): "page" | "window" | false {
  const url = new URL(window.location.href);
  const marker = url.searchParams.get(RENEWED_MARKER);
  if (marker === null) return false;
  url.searchParams.delete(RENEWED_MARKER);
  window.history.replaceState(window.history.state, "", url.href);
  return marker === IN_WINDOW ? "window" : "page";
}

/**
 * In the renewal's own window, back signed in: tell the page that opened it, which sends its refused
 * write again, and close. Said on a channel of this OpenBot's own, not to `window.opener`, which a
 * sign-in page on the way may have cut off. A window the browser won't let close stays on this page.
 */
export function sayRenewedInWindow(): void {
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(RENEWED_CHANNEL);
    channel.postMessage("renewed");
    channel.close();
  }
  renewalDeps.closeWindow();
}
