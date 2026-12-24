import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { appSetupQueryOptions } from "@/lib/apps/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { embedConfig } from "@/lib/embed/config";
import { pluginKeys } from "@/lib/plugins/queries";
import { onAppleMobile, openedFromHomeScreen } from "@/lib/web-push/browser";

/**
 * WHERE AN APP'S SIGN-IN OPENS, EMBEDDED IN ANOTHER APP'S PAGE.
 *
 * In OpenBot's own tab a screen sends that tab to the vendor's sign-in, and the vendor sends it back
 * to OpenBot. Embedded (lib/embed/config.ts), that tab is the host app's page: the sign-in took it
 * over, and the vendor brought the person back to OpenBot's public address, where somebody signed in
 * through the host has no session, so they ended on a sign-in screen, out of the app they were using.
 *
 * So, embedded, the sign-in opens in a tab of its own and the host page stays where it is. The tab is
 * claimed on the click (`claim`), because a browser only lets a page open one while a click is
 * recent, and asking the server for the sign-in's address comes first (as `useConnectInNewTab`
 * claims its tab). The vendor sends that tab back to a page that closes it (`returnTo: window`,
 * {@link connectsInWindow}), and when the person is back the screens read the connection again
 * (`confirmOnReturn`).
 *
 * Not embedded, `claim` does nothing and `go` sends this page to the sign-in, as before.
 */
export type ConsentTab = {
  /** On the click itself: claim the tab the sign-in will open in, embedded. */
  claim(): void;
  /** Send the person to the sign-in: the claimed tab, a new one, or this page when not embedded. */
  go(url: string): void;
  /** The press ended with no sign-in to open (refused, or connected at once): close the claimed tab. */
  drop(): void;
};

/** What a consent tab needs of the browser, replaced in tests. */
export type ConsentTabWindow = {
  embedded(): boolean;
  /** `window.open(url, "_blank")`: the tab, or null when the browser blocked it. */
  open(url: string): Window | null;
  /** Send this page to `url`. */
  navigate(url: string): void;
};

const browserWindow: ConsentTabWindow = {
  embedded: () => embedConfig() !== undefined,
  open: (url) => window.open(url, "_blank"),
  navigate: (url) => {
    window.location.href = url;
  },
};

/**
 * The tabs claimed for presses and not yet sent anywhere, across every screen: what
 * {@link connectsInWindow} asks, as the press's request goes out, whether a tab is there for the
 * sign-in. One press is on its way at a time, so this is that press's.
 */
const held = new Set<Window>();

/**
 * Hold a tab another opener claimed on a press for a sign-in (`useConnectInNewTab`, which a chat
 * card, Browse apps and an app's access row use), so the press asks for the page that closes it.
 * Released once the tab is sent to the sign-in, or closed.
 */
export function holdConsentTab(tab: Window | null): void {
  if (tab && embedConfig() !== undefined) held.add(tab);
}

/** Let go of a tab {@link holdConsentTab} held. */
export function releaseConsentTab(tab: Window | null): void {
  if (tab) held.delete(tab);
}

/** Whether a tab claimed on a press is open and waiting for the sign-in. */
function holdsConsentTab(): boolean {
  for (const tab of held) if (!tab.closed) return true;
  return false;
}

/** Forget every claimed tab, between tests. */
export function resetConsentTabsForTests(): void {
  held.clear();
}

export function createConsentTab(
  win: ConsentTabWindow = browserWindow,
): ConsentTab {
  let claimed: Window | null = null;
  const release = () => {
    if (claimed) held.delete(claimed);
    const tab = claimed;
    claimed = null;
    return tab;
  };
  /*
   * `noopener` can't be passed to `open`: it makes it answer null, which can't be told from a
   * blocked tab and can't be navigated later. The opener is severed on the handle instead, so the
   * vendor's page can't reach back into the host page.
   */
  const openTab = (url: string): Window | null => {
    const tab = win.open(url);
    if (tab) tab.opener = null;
    return tab;
  };
  return {
    claim() {
      if (!win.embedded()) return;
      release()?.close();
      claimed = openTab("");
      if (claimed) held.add(claimed);
    },
    go(url) {
      if (!win.embedded()) {
        win.navigate(url);
        return;
      }
      const tab = release();
      if (tab && !tab.closed) {
        tab.location.replace(url);
        return;
      }
      /*
       * THE PERSON CLOSED THE TAB BEFORE THE SIGN-IN WAS READY. The request asked for the page that
       * closes a tab, so the sign-in opens in a new one if the browser lets it, and never in the
       * host page, which that page could not close.
       */
      if (tab) {
        openTab(url);
        return;
      }
      /*
       * NO TAB WAS HELD (the browser blocked it on the click, or the page started the press itself),
       * so the request asked for OpenBot's own pages ({@link connectsInWindow}). The sign-in opens in
       * a tab if the browser lets it now; otherwise in this page, which is how it always opened.
       */
      if (!openTab(url)) win.navigate(url);
    },
    drop() {
      release()?.close();
    },
  };
}

/** One consent tab per screen, for the screen's presses; a screen that goes lets go of its tab. */
export function useConsentTab(): ConsentTab {
  const consent = useMemo(() => createConsentTab(), []);
  useEffect(() => () => consent.drop(), [consent]);
  return consent;
}

/**
 * Whether this press asks the vendor to send the person back to a page that closes the sign-in's
 * tab (`returnTo: window`). Only when all of these hold, and otherwise the sign-in comes back to
 * OpenBot's own pages, as before:
 *
 * - Embedded in another app's page.
 * - A tab claimed on the press is there for the sign-in. With none (the browser blocked it, or the
 *   page started the press itself) the sign-in opens in the host page, and a page that closes its
 *   tab could not close that one.
 * - The server has that page (`windowConnections`). A server older than it does not.
 * - The apps here are not authorized action by action (Arcade): that consent ends at OpenBot's
 *   verifier, which needs the person's session, and a tab of its own has none.
 */
export async function connectsInWindow(
  queryClient: QueryClient,
): Promise<boolean> {
  if (embedConfig() === undefined || !holdsConsentTab()) return false;
  const [capabilities, setup] = await Promise.all([
    // Cached for good once read (configuration, not data), so this asks the server once.
    queryClient
      .fetchQuery(deploymentCapabilitiesQueryOptions())
      .catch(() => null),
    queryClient.fetchQuery(appSetupQueryOptions()).catch(() => null),
  ]);
  return (
    capabilities?.windowConnections === true &&
    setup !== null &&
    setup.authorizesPerAction !== true
  );
}

/**
 * OPENED FROM AN IPHONE'S OR IPAD'S HOME SCREEN, AN APP'S SIGN-IN GOES IN THIS WINDOW.
 *
 * A web app on the Home Screen has no tabs. A tab claimed on the press (`useConnectInNewTab`) opened
 * as a sheet over the app showing a blank page: the sign-in showed only once the person pressed Open
 * in Safari, and then finished in Safari, whose cookies and storage the web app doesn't share. A press
 * that was refused (an app that can't be connected here) left that blank sheet over the card saying
 * why, and Open in Safari had nothing to open.
 *
 * So no tab is claimed there. This window goes to the sign-in, as Connections does in any browser, and
 * the vendor brings the person back to OpenBot in this same window, still signed in, where the app's
 * page goes back to where Connect was pressed once the account is connected
 * (lib/plugins/connect-return.ts).
 *
 * Embedded in another app's page, or in OpenBot Desktop's window, each keeps its own way.
 */
export function signsInInThisWindow(): boolean {
  return (
    embedConfig() === undefined &&
    !desktopShell() &&
    onAppleMobile() &&
    openedFromHomeScreen()
  );
}

/** Read every plugin list again, as a screen does once the person is back from a sign-in. */
export function readConnectionsAgain(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: pluginKeys.all });
}
