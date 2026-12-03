import type { QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { embedConfig } from "@/lib/embed/config";
import { pluginKeys } from "@/lib/plugins/queries";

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

export function createConsentTab(
  win: ConsentTabWindow = browserWindow,
): ConsentTab {
  let claimed: Window | null = null;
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
      claimed?.close();
      claimed = openTab("");
    },
    go(url) {
      if (!win.embedded()) {
        win.navigate(url);
        return;
      }
      const tab = claimed;
      claimed = null;
      if (tab && !tab.closed) {
        tab.location.replace(url);
        return;
      }
      /*
       * BLOCKED, THE SIGN-IN STILL OPENS. A browser that refused the tab on the click may let one
       * open now; one that refuses again leaves only this page, which is how the sign-in always
       * opened, and better than a press that does nothing.
       */
      if (!openTab(url)) win.navigate(url);
    },
    drop() {
      claimed?.close();
      claimed = null;
    },
  };
}

/** One consent tab per screen, for the screen's presses. */
export function useConsentTab(): ConsentTab {
  return useMemo(() => createConsentTab(), []);
}

/**
 * Whether this press asks the vendor to send the person back to a page that closes the sign-in's
 * window (`returnTo: window`): embedded, and only where the server says it has that page
 * (`windowConnections`). A server older than it has none, and the sign-in comes back to OpenBot's
 * own pages as before, in the tab of its own.
 */
export async function connectsInWindow(
  queryClient: QueryClient,
): Promise<boolean> {
  if (embedConfig() === undefined) return false;
  const capabilities = await queryClient
    // Cached for good once read (configuration, not data), so this asks the server once.
    .fetchQuery(deploymentCapabilitiesQueryOptions())
    .catch(() => null);
  return capabilities?.windowConnections === true;
}

/** Read every plugin list again, as a screen does once the person is back from a sign-in. */
export function readConnectionsAgain(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: pluginKeys.all });
}
