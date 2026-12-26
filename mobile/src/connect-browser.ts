/**
 * How the phone opens an app's sign-in so the browser there can finish it (connectApp, authorizeConnectionAction).
 *
 * OpenBot finishes an app's sign-in only in a browser it knows is the person's who started it. On an iPhone the browser
 * that opens is Safari's, where nobody signed in to OpenBot: the app's own sign-in is private (./auth.ts). So OpenBot
 * answers a one-time ticket too, and the browser is opened on OpenBot's own page with the ticket in a header. The page
 * goes on to the app's sign-in, and coming back finishes it. The ticket never goes in an address.
 *
 * Only an iPhone or iPad on iOS 17.4 or later can give the browser a header, so only there is a ticket asked for
 * (./sign-in-browser.ts). Android's sign-in to OpenBot shares Chrome's cookies, so its browser is known already.
 */

/** The header the ticket goes in: api/openapi/common.yaml, `BrowserTicket`. */
export const BROWSER_TICKET_HEADER = "OpenBot-Browser-Ticket";

/** The token that asks for one, in `OpenBot-Capabilities`: a copy of shared/client-capabilities.ts's. */
export const BROWSER_TICKET = "browser-ticket";

/** Whether this phone can open the browser with a header: `Platform.OS` and `Platform.Version`. */
export function opensWithHeaders(
  os: string,
  version: string | number,
): boolean {
  if (os !== "ios") return false;
  const [major = 0, minor = 0] = String(version).split(".").map(Number);
  return major > 17 || (major === 17 && minor >= 4);
}

/** Where to open the browser, and the headers to open it with. */
export type Opening = { url: string; headers?: Record<string, string> };

/** OpenBot's page with its ticket where the answer has one, else the app's sign-in page itself, as before tickets. */
export function openingOf(started: {
  authorizationUrl: string;
  browserTicket?: { url?: unknown; ticket?: unknown } | null;
}): Opening {
  const { url, ticket } = started.browserTicket ?? {};
  return typeof url === "string" && typeof ticket === "string" && url && ticket
    ? { url, headers: { [BROWSER_TICKET_HEADER]: ticket } }
    : { url: started.authorizationUrl };
}
