import {
  desktopLacksCommand,
  desktopRefusalSaid,
  invokeDesktop,
} from "./queries";
import { desktopShell } from "./shell";

/**
 * OPENBOT DESKTOP'S WINDOW SIGNED IN AS A BROWSER IS.
 *
 * A Desktop connected to an OpenBot that supports it loads that OpenBot's own address in its window
 * and keeps that address's session cookie, as a browser at my.open.bot does. Nothing in between
 * carries the sign-in: the page holds it. Older servers and older Desktops keep the relay, where the
 * window loads `http://127.0.0.1:<port>` and Desktop holds the sign-in.
 *
 * Google refuses to sign anybody in inside a window like this one, so signing in happens in the
 * person's own browser (`sign_in_with_browser`). Desktop then brings the window to
 * `/desktop/signed-in` with a one-time code, and that page swaps it for the session cookie
 * (`lib/auth/window-session.ts`).
 */

/** Hosts that only ever name this computer: Desktop's relay, or an OpenBot it runs itself. */
function onThisComputer(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    host === "::1" ||
    /^127(\.\d{1,3}){3}$/.test(host)
  );
}

/**
 * Whether this page is OpenBot Desktop's window loaded on the OpenBot's own address, holding its own
 * session cookie. False in a browser, and in a window on the relay or on an OpenBot on this computer.
 */
export function inDesktopCookieMode(): boolean {
  if (desktopShell() === null) return false;
  return !onThisComputer(window.location.hostname);
}

/** Where OpenBot Desktop's sign-in starts in the person's browser, on the OpenBot's own address. */
export const WINDOW_SIGN_IN_PATH = "/api/auth/window/sign-in";

/**
 * Whether `next`, a path on this app (`signInReturnPath`), is the start of Desktop's sign-in in this
 * browser: the server's own address, which the sign-in screen opens as a document once the person
 * is signed in. Only that exact path, so `next` never leaves for anything else of the server's.
 */
export function startsWindowSignIn(next: string): boolean {
  try {
    const url = new URL(next, "http://openbot.invalid");
    return (
      url.origin === "http://openbot.invalid" &&
      url.pathname === WINDOW_SIGN_IN_PATH
    );
  } catch {
    return false;
  }
}

/**
 * The path a sign-in should bring the window back to, from the address the sign-in screen would
 * come back to (`resumeUrlFor`): a path on this origin, or undefined for home.
 */
export function windowReturnPath(resumeUrl: string): string | undefined {
  try {
    const url = new URL(resumeUrl, window.location.origin);
    if (url.origin !== window.location.origin) return undefined;
    const path = `${url.pathname}${url.search}${url.hash}`;
    return path === "/" ? undefined : path;
  } catch {
    return undefined;
  }
}

/**
 * Sign in through the person's own browser, inside Desktop in cookie mode (`sign_in_with_browser`).
 * `next` is where the window goes once signed in, a path on this origin.
 *
 * `browser` when Desktop took it: the window is on its way to `/desktop/signed-in`. `here` when this
 * window should sign in itself as it always did: a browser, the relay, or a desktop app from before
 * the command. Throws when Desktop has the command and the sign-in didn't go through, with Desktop's
 * own sentence for the person (`desktopSaid`).
 */
export async function signInWithBrowser(
  next?: string,
): Promise<"browser" | "here"> {
  if (!inDesktopCookieMode()) return "here";
  try {
    await invokeDesktop("sign_in_with_browser", next ? { next } : {});
    return "browser";
  } catch (refusal) {
    if (desktopLacksCommand(refusal)) return "here";
    throw new Error(desktopSaid(refusal));
  }
}

/**
 * The sentence in a refusal of `sign_in_with_browser`, which Desktop words for the person as
 * `<kind>: <sentence>` (`sign-in-cancelled: …`, `unreachable: …`). Empty when it said none, so the
 * caller's own sentence shows instead.
 */
export function desktopSaid(refusal: unknown): string {
  const said = desktopRefusalSaid(refusal).trim();
  const kinded = /^[a-z][a-z-]*:\s+([\s\S]+)$/.exec(said);
  return (kinded?.[1] ?? said).trim();
}

/**
 * Open an address of this OpenBot's in the person's own browser (`open_in_browser`), where Google and
 * the hosted sign-in work, as Desktop opens a site outside OpenBot. True when Desktop opened it,
 * false from a desktop app without the command. Throws when Desktop has it and couldn't.
 */
export async function openInPersonsBrowser(address: string): Promise<boolean> {
  const url = new URL(address, window.location.origin).href;
  try {
    await invokeDesktop("open_in_browser", { url });
    return true;
  } catch (refusal) {
    if (desktopLacksCommand(refusal)) return false;
    throw refusal;
  }
}

/** Why a window's sign-in didn't finish, as Desktop is told. */
export type WindowSignInFailure = "invalid_code" | "unreachable" | "refused";

/**
 * Tell Desktop the window's sign-in didn't finish (`window_sign_in_failed`), so it shows its own
 * connect screen and says why. Answers whether Desktop heard it; outside Desktop nobody does.
 */
export async function tellDesktopSignInFailed(
  reason: WindowSignInFailure,
): Promise<boolean> {
  if (desktopShell() === null) return false;
  try {
    await invokeDesktop("window_sign_in_failed", { reason });
    return true;
  } catch {
    return false;
  }
}

/** How long the page waits for Desktop to take `window_signed_in` before it goes on regardless. */
export const SIGNED_IN_TELL_WAIT_MS = 3_000;

/**
 * Tell Desktop the window's sign-in finished (`window_signed_in`), before the window goes on to the
 * app, as it is told when it didn't (`tellDesktopSignInFailed`): Desktop ends setup with the
 * connection then, not before. Answers whether Desktop heard it; outside Desktop nobody does, and a
 * Desktop from before the command refuses it (it counted the connection before the trade). Never
 * waits longer than `SIGNED_IN_TELL_WAIT_MS`, so a Desktop that doesn't answer never holds the
 * window here; Desktop then takes the window going on to the app as the same news.
 */
export async function tellDesktopSignedIn(): Promise<boolean> {
  if (desktopShell() === null) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), SIGNED_IN_TELL_WAIT_MS);
  });
  const told = invokeDesktop("window_signed_in").then(
    () => true,
    () => false,
  );
  try {
    return await Promise.race([told, waited]);
  } finally {
    clearTimeout(timer);
  }
}
