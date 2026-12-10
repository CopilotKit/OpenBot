import {
  QueryClient,
  QueryClientContext,
  useQuery,
} from "@tanstack/react-query";
import { useContext } from "react";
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
 * a table downloaded as CSV). Slack, Notion, Linear, ChatGPT and Claude all do the same: a link
 * copied in their desktop app is the service's web address, never the app's own.
 *
 *   - In a browser, the page's own address, which is the one the person opened.
 *   - In OpenBot Desktop connected to an OpenBot elsewhere, that OpenBot's address.
 *   - In OpenBot Desktop's window loaded on the OpenBot's own address, that address.
 *   - In OpenBot Desktop running OpenBot on this computer, none: nobody else can open it, so a link
 *     stays a path of the app rather than naming this computer.
 */
export function publicAppAddress(
  connection: DesktopConnection | undefined,
): string | null {
  if (typeof window === "undefined") return null;
  if (desktopShell() === null) return window.location.origin;
  if (connection?.mode === "connected")
    return connection.address.replace(/\/+$/, "");
  return inDesktopCookieMode() ? window.location.origin : null;
}

/** For a component drawn with no query client around it, such as a test's: it asks nothing. */
const NO_CLIENT = new QueryClient();

/** {@link publicAppAddress} for a component, once OpenBot Desktop has said where it is connected. */
export function usePublicAppAddress(): string | null {
  const client = useContext(QueryClientContext);
  const connection = useQuery(
    {
      ...desktopConnectionQueryOptions(),
      enabled: client !== undefined && desktopShell() !== null,
    },
    client ?? NO_CLIENT,
  ).data;
  return publicAppAddress(connection);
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
