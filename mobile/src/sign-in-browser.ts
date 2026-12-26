/**
 * Every sign-in the phone opens on somebody else's site goes through here: an AI provider's (ChatGPT, Claude, Grok),
 * an app being connected or given an action, a company account being linked, a hosted OpenBot's sign-in renewed. One
 * way to open them, so each one finds the person already signed in where their own browser is.
 *
 * It is the system browser's sign-in session (expo-web-browser's `openAuthSessionAsync`): ASWebAuthenticationSession
 * on iOS, never private, so it shares Safari's sign-ins; a Custom Tab on Android, which shares Chrome's. Never an
 * in-app Safari view (SFSafariViewController), which on iOS keeps cookies of its own apart from Safari's, so a person
 * signed in to ChatGPT in Safari was asked to sign in again from scratch, at every round of the sign-in. Never a web
 * view, which shares nothing and lets the app see what is typed (RFC 8252, OAuth 2.0 for Native Apps, 8.12).
 *
 * The one exception is signing in to OpenBot itself (./auth.ts `signIn`), which is private on iOS on purpose, so that
 * Sign out is not undone by a browser that remembers the last person. tests/sign-in-browser.test.ts holds the app to
 * all of this.
 */
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";
import { BROWSER_TICKET, opensWithHeaders } from "./connect-browser";
import { BROWSER_OPTIONS } from "./link-company";
import { CAPABILITIES } from "./release";

// Said on every request from here on. Everything that connects an app opens the browser through this file, so it is
// said before the first one asks.
if (opensWithHeaders(Platform.OS, Platform.Version))
  CAPABILITIES.push(BROWSER_TICKET);

/** Where a sign-in that never comes back to the app by itself ends: a provider's page the person closes. */
export const APP_ADDRESS = "openbotmobile://";

/**
 * Open a sign-in, ending when the browser comes to `returnTo` or the person closes it. Always BROWSER_OPTIONS, in the
 * app's own task on Android (../link-company.ts says why), and never private.
 */
export function openSignIn(
  url: string,
  returnTo: string = APP_ADDRESS,
  options: typeof BROWSER_OPTIONS = BROWSER_OPTIONS,
): Promise<WebBrowser.WebBrowserAuthSessionResult> {
  return WebBrowser.openAuthSessionAsync(url, returnTo, options);
}

/** The same for connecting an app: with the headers OpenBot's own page is opened with, where there are any. */
export function openConnect(
  url: string,
  returnTo: string,
  headers?: Record<string, string>,
): Promise<WebBrowser.WebBrowserAuthSessionResult> {
  if (!headers) return openSignIn(url, returnTo);
  const options = { ...BROWSER_OPTIONS, additionalHeaderFields: headers };
  return openSignIn(url, returnTo, options);
}

/**
 * Close a sign-in that finished without coming back to the app: a provider approved on its own page, which the app
 * learns by asking. iOS only: Android's Custom Tab can't be closed from the app, and the person goes back from it.
 */
export function closeSignIn(): void {
  if (Platform.OS !== "ios") return;
  try {
    WebBrowser.dismissAuthSession();
  } catch {
    // Nothing open to close.
  }
}
