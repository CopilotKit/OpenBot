import {
  QueryClient,
  QueryClientContext,
  useQuery,
} from "@tanstack/react-query";
import { useContext } from "react";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  type DesktopConnection,
  desktopConnectionQueryOptions,
} from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { inDesktopCookieMode } from "@/lib/desktop/window-sign-in";

/**
 * THE ADDRESS A LINK TO A PAGE OF THE APP IS WRITTEN WITH WHEN IT LEAVES THE APP.
 *
 * A link the app hands to somebody else (a table downloaded or copied, a Bot's or an invitation's
 * Copy link, an address to paste into another service) is opened on another computer, so it is
 * written on this OpenBot's own web address: my.open.bot on OpenBot Cloud, a self-hosted OpenBot's
 * own. Not on the page's address: OpenBot Desktop's window may be served from this computer
 * (`http://127.0.0.1:<port>`, Desktop's relay to the OpenBot it is connected to), and a colleague who
 * opened `http://127.0.0.1:62378/routines` landed on their own computer (OpenBot Desktop 1.2.14,
 * a table downloaded as CSV; a shared Bot's Copy link, 1.2.15). Slack, Notion, Linear, ChatGPT and
 * Claude all do the same: a link copied in their desktop app is the service's web address, never the
 * app's own.
 *
 * NOT THE ADDRESS DESKTOP CONNECTS TO EITHER. OpenBot Cloud has a name for programs
 * (`api.open.bot`, which Desktop and the phone talk to) and one for people (`my.open.bot`), and a
 * self-hosted OpenBot may have the same pair. Only the server knows which one people open, so it
 * says so (`appUrl` on `deployment`), and that comes first:
 *
 *   - The server's `appUrl`. A loopback one (an OpenBot on this computer) is none.
 *   - From a server older than `appUrl`:
 *     - In a browser, the page's own address, which is the one the person opened.
 *     - In OpenBot Desktop connected to an OpenBot elsewhere, that OpenBot's address.
 *     - In OpenBot Desktop's window loaded on the OpenBot's own address, that address.
 *     - In OpenBot Desktop running OpenBot on this computer, none.
 *
 * None means nobody else can open this OpenBot: a link stays a path of the app rather than naming
 * this computer, and a Copy link says it works only here ({@link linkForThisComputer}).
 */
export function publicAppAddress(
  connection: DesktopConnection | undefined,
  serverAppOrigin?: string,
): string | null {
  if (typeof window === "undefined") return null;
  if (serverAppOrigin !== undefined)
    return onThisComputerOnly(serverAppOrigin) ? null : serverAppOrigin;
  if (desktopShell() === null) return window.location.origin;
  if (connection?.mode === "connected")
    return connection.address.replace(/\/+$/, "");
  return inDesktopCookieMode() ? window.location.origin : null;
}

/** Whether an address names this computer (loopback), so no one else can open it. */
export function onThisComputerOnly(origin: string): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    host === "::1" ||
    /^127(\.\d{1,3}){3}$/.test(host)
  );
}

/** For a component drawn with no query client around it, such as a test's: it asks nothing. */
const NO_CLIENT = new QueryClient();

/**
 * {@link publicAppAddress} for a component, from the server's `appUrl` once it is read, and from
 * where OpenBot Desktop says it is connected before that or from an older server.
 */
export function usePublicAppAddress(): string | null {
  const client = useContext(QueryClientContext);
  const serverAppOrigin = useQuery(
    { ...deploymentCapabilitiesQueryOptions(), enabled: client !== undefined },
    client ?? NO_CLIENT,
  ).data?.appOrigin;
  const connection = useQuery(
    {
      ...desktopConnectionQueryOptions(),
      enabled: client !== undefined && desktopShell() !== null,
    },
    client ?? NO_CLIENT,
  ).data;
  return publicAppAddress(connection, serverAppOrigin);
}

/**
 * What a Copy link copies where this OpenBot has no public address: the whole link on this page's
 * address, which opens here, for a row that then says it works only on this computer. A bare path
 * pasted anywhere opens nothing.
 */
export function linkForThisComputer(path: string): string {
  if (typeof window === "undefined") return path;
  return new URL(path, window.location.origin).href;
}

/** What a Copy link row says where its link opens only on this computer. */
export const ONLY_ON_THIS_COMPUTER =
  "This OpenBot runs only on your computer, so nobody else can open its links.";

/**
 * The link a Copy link row copies, for a path of the app: on this OpenBot's public address, or,
 * where it has none, on this page's address with `onlyHere` set so the row says so. Never a link on
 * this window's own address presented as one anybody can open.
 */
export function useOutsideLink(path: string): {
  href: string;
  onlyHere: boolean;
} {
  const publicAddress = usePublicAppAddress();
  return publicAddress === null
    ? { href: linkForThisComputer(path), onlyHere: true }
    : { href: addressForOutside(path, publicAddress), onlyHere: false };
}

/**
 * A link as written outside the app. One to a page of the app (a path such as `/routines`, or the
 * page's own address) is written on the public address, or as a path when there is none. Any other
 * link is left as it is.
 *
 * `page` is the address the link is read against: the document's, where a relative link resolves.
 */
export function addressForOutside(
  href: string,
  publicAddress: string | null,
  page: string = typeof window === "undefined"
    ? "http://openbot.invalid/"
    : document.baseURI,
): string {
  let url: URL;
  let here: string;
  try {
    url = new URL(href, page);
    here = new URL(page).origin;
  } catch {
    return href;
  }
  if (url.origin !== here) return url.href;
  const path = `${url.pathname}${url.search}${url.hash}`;
  if (publicAddress === null) return path;
  return `${publicAddress}${path}`;
}

/**
 * The page of the app a link opens, as a path to open in the app, or null for another site's link.
 * A path, a link on the page's own address, and a link on this OpenBot's public address (the one the
 * server writes links with, which OpenBot Desktop's window is not served from) all open here.
 * Components ask this instead of reading the window's address themselves.
 */
export function appPathOf(
  href: string,
  publicAddress: string | null,
  page: string = typeof window === "undefined"
    ? "http://openbot.invalid/"
    : document.baseURI,
): string | null {
  let url: URL;
  let here: string;
  try {
    url = new URL(href, page);
    here = new URL(page).origin;
  } catch {
    return null;
  }
  const onPublic = (() => {
    if (publicAddress === null) return false;
    try {
      return new URL(publicAddress).origin === url.origin;
    } catch {
      return false;
    }
  })();
  if (url.origin !== here && !onPublic) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}
