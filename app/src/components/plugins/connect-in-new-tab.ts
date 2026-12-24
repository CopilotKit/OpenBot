import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { ConsentHandoffDialog } from "@/components/plugins/consent-handoff";
import { appAccessKeys } from "@/lib/app-access/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { embedConfig } from "@/lib/embed/config";
import { failureOf } from "@/lib/load-failure";
import {
  forgetConnectReturn,
  markConnectReturn,
} from "@/lib/plugins/connect-return";
import {
  brokeredConsentFor,
  type ConsentHandoff,
  consentHandoffAddress,
  storeConsentHandoff,
} from "@/lib/plugins/consent-handoff";
import {
  holdConsentTab,
  releaseConsentTab,
  signsInInThisWindow,
} from "@/lib/plugins/consent-tab";
import { finishInBackground } from "@/lib/plugins/finish-on-return";
import {
  connectAccountMutationOptions,
  connectAnotherAccountMutationOptions,
  invalidateAppConnection,
} from "@/lib/plugins/mutations";
import { pluginKeys } from "@/lib/plugins/queries";

/**
 * Start this person's own connection to one app in a new tab, the way Settings starts it.
 *
 * THE SAME WRITE AS SETTINGS, A DIFFERENT TAB. `connectAccountMutationOptions` is the connect route
 * the connected-accounts page presses, returning to that page when the vendor is done, so the
 * confirm that writes the connection down is the one that page already runs. What differs is where
 * the consent screen opens: Settings navigates its own tab, because the person went there to
 * connect; a card in a conversation or a row on a Bot's page opens a new one, because the person is
 * in the middle of something and a full navigation several redirects long would take them out of
 * it. This tab stays where it was, and whoever drew the button watches the server for the
 * connection to appear — the return trip proves nothing, being an ordinary redirect in a tab this
 * one cannot read.
 *
 * Lifted out of `ConnectAppCard`, which had it inline, so the Bot page and the app-access card start
 * a connection with the same code rather than a second copy of the popup rules below.
 *
 * Held by whoever draws the buttons for every state an app passes through on the way to connected
 * (`AppAccessAction`), not by each button: one press can turn an app on and connect it, and the
 * button that pressed it is swapped for another between the two.
 */

export function useConnectInNewTab(
  options: {
    /**
     * One more account at an app the person already connected: the press Connections' Connect
     * another account makes (`connectAnotherAccountMutationOptions`), from a card in a conversation.
     */
    another?: boolean;
  } = {},
) {
  /*
   * The provider's client, which is the one whoever drew the button reads from. In the app it is
   * the module's own singleton; a screen mounted under another provider is refetched through its
   * own, so an account recorded on the press is drawn where the press was made.
   */
  const queryClient = useQueryClient();
  const [waiting, setWaiting] = useState(false);
  /*
   * THE SIGN-IN TAB CLOSED AND THE PERSON CAME BACK: set once the reads it set off have answered,
   * so whoever drew the button says the sign-in didn't finish only while the app is still not
   * connected, and never in the instant before a finished one is read. The app's own sign-in page
   * may have refused (the person said no, or their organization has to approve the app), and that
   * page's words never reach this tab. Reported: a person whose sign-in the app refused came back
   * to a card that silently said Connect again, and started over from the beginning.
   */
  const [unfinished, setUnfinished] = useState(false);
  /** This app takes a key somebody types, so there is no page to send them to. */
  const [needsKey, setNeedsKey] = useState(false);
  /** The authorization url, when the browser refused to open the tab holding it. */
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null);
  const connect = useMutation(
    options.another
      ? connectAnotherAccountMutationOptions()
      : connectAccountMutationOptions(),
  );
  // Stable, so a caller can list it in an effect's dependencies without re-running it every render.
  const stopWaiting = useCallback(() => {
    setWaiting(false);
    setUnfinished(false);
  }, []);
  /*
   * HOW MANY PRESSES ARE STILL ON THEIR WAY TO THE SIGN-IN. A press that turns an app on first has
   * three steps before anything opens: the turn-on, a read of what is left, and the connect route.
   * Only the connect route was ever pending, so between the turn-on and the sign-in the button went
   * back to rest and the card read as done for a few seconds. Counted over the whole press instead
   * (`during`), so `pending` holds from the click until the sign-in, the key form or a refusal.
   */
  const [busy, setBusy] = useState(0);
  const during = useCallback(<T>(work: Promise<T>): Promise<T> => {
    setBusy((count) => count + 1);
    return work.finally(() => setBusy((count) => count - 1));
  }, []);
  /** The tab the consent is open in, while there is one to watch. */
  const handle = useRef<Window | null>(null);
  /** OpenBot's step, while it is on screen in OpenBot Desktop's window, and the tab it holds. */
  const [handoff, setHandoff] = useState<ConsentHandoff | null>(null);
  const held = useRef<Window | null>(null);

  /*
   * A CLOSED TAB ENDS THE WAIT ONCE THIS TAB HAS THE FOCUS BACK. Somebody who closes the sign-in
   * tab without finishing has given up, and a button still saying "Waiting for Gmail…" a minute
   * later is waiting for nothing — so the handle is checked every second, and once it reads closed
   * the wait ends and the plugin screens are asked once more, in case the consent did finish before
   * the tab went.
   *
   * CLOSED MAY ALSO MEAN SEVERED, WHICH IS WHY THE FOCUS DECIDES. A vendor's sign-in page that sends
   * a strict Cross-Origin-Opener-Policy — Google's does — moves the tab into a browsing context of
   * its own, and the handle this tab holds then reads closed while the person is still on the
   * consent screen. The handle cannot tell the two apart; the focus can. Closing a tab hands the
   * focus straight back here, so the wait ends at once; a severed tab keeps it, so the button goes
   * on waiting until the person comes back to this one, which is when there is an answer to show.
   */
  const onReturn = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!waiting) return;
    /*
     * In OpenBot Desktop's window the consent ran in the person's browser, and where the verifier
     * finishes it the window does that at each return until there is something to finish, in the
     * background ({@link finishInBackground}, asked for as the sign-in left), and reads the
     * connections again once it has.
     */
    const finish = () => {
      onReturn.current = null;
      setWaiting(false);
      // A Bot's card reads the app's access for this person, a separate read from the plugin lists.
      void Promise.allSettled([
        queryClient.invalidateQueries({ queryKey: pluginKeys.all }),
        queryClient.invalidateQueries({ queryKey: appAccessKeys.all }),
      ]).then(() => setUnfinished(true));
    };
    const timer = setInterval(() => {
      if (!handle.current?.closed || onReturn.current) return;
      handle.current = null;
      if (document.hasFocus()) {
        finish();
        return;
      }
      onReturn.current = finish;
      window.addEventListener("focus", finish, { once: true });
    }, 1_000);
    return () => clearInterval(timer);
  }, [waiting, queryClient]);
  // Goes with whoever drew the button, and with a wait that ended some other way first.
  useEffect(() => {
    if (waiting || !onReturn.current) return;
    window.removeEventListener("focus", onReturn.current);
    onReturn.current = null;
  }, [waiting]);
  useEffect(
    () => () => {
      if (onReturn.current)
        window.removeEventListener("focus", onReturn.current);
    },
    [],
  );

  /**
   * The tab, opened on the click itself rather than on the answer to it.
   *
   * A BROWSER ONLY LETS A PAGE OPEN A TAB WHILE A CLICK IS STILL RECENT. Chrome's transient
   * activation lasts about five seconds, and the request that mints the authorization url has to
   * finish first — so on a slow deployment `window.open` was called with the activation already
   * expired, the tab was blocked, and the card cheerfully said to finish in a tab that did not
   * exist. The blank tab is claimed first and navigated once the url arrives.
   *
   * `noopener` CANNOT BE PASSED HERE: it makes `window.open` answer null, and null is a handle
   * nothing can navigate later. The opener is severed on the handle instead, which is the same
   * guarantee by a different route.
   */
  const claimTab = (): Window | null => {
    // A Home Screen web app has no tabs: its sign-in goes in this window (`signsInInThisWindow`).
    if (signsInInThisWindow()) return null;
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    // Embedded, the press then asks for the page that closes this tab (lib/plugins/consent-tab.ts).
    holdConsentTab(tab);
    return tab;
  };

  /*
   * WHERE THE PRESS WAS MADE goes with the tab, so the page the sign-in comes back to can close it,
   * or send it back here, once the account is connected (lib/plugins/connect-return.ts). Written
   * before the tab leaves OpenBot, while it is still this site's blank page.
   */
  const here = () =>
    `${window.location.pathname}${window.location.search}${window.location.hash}`;

  /**
   * `first` runs between claiming the tab and asking for the consent, for a press that has to turn
   * the app on before it can be connected (the personal edition's chat card). The tab is claimed
   * before it, on the click, for the reason above; if it fails, the tab goes and `first`'s caller
   * shows why.
   */
  const open = (serverId: string, first?: () => Promise<unknown>) => {
    setUnfinished(false);
    if (first) {
      openAfter(() => first().then(() => serverId));
      return;
    }
    const tab = claimTab();
    handle.current = tab;
    const from = here();
    markConnectReturn(noteTab(tab), serverId, from);
    void during(ask(serverId, tab, from));
  };

  /*
   * WHERE THE NOTE GOES: the claimed tab, or, in a Home Screen web app, this window, which is where
   * the sign-in will come back to (`signsInInThisWindow`).
   */
  const noteTab = (tab: Window | null) =>
    signsInInThisWindow() ? window : tab;

  /** The press ended with nothing to sign in to: the claimed tab goes, and so does this window's note. */
  const endUnused = (tab: Window | null) => {
    tab?.close();
    releaseConsentTab(tab);
    handle.current = null;
    if (signsInInThisWindow()) forgetConnectReturn();
  };

  /**
   * The same, for a press whose `first` is what names the app: adding an app from Browse apps
   * answers the id of the row it made, and that row is what the sign-in is for.
   *
   * `first` may answer null: the press turned out to need no sign-in (the chat card's Connect on an
   * app that did not say how it connects until it was on, and then took a key). The claimed tab is
   * closed unused. Settles once the tab is closed or the sign-in asked for, so the caller can go on
   * to whatever replaced the sign-in.
   */
  const openAfter = (first: () => Promise<string | null>): Promise<void> => {
    setUnfinished(false);
    const tab = claimTab();
    handle.current = tab;
    const from = here();
    const unused = () => endUnused(tab);
    return during(
      first().then((serverId) => {
        if (serverId === null) {
          unused();
          return;
        }
        markConnectReturn(noteTab(tab), serverId, from);
        return ask(serverId, tab, from);
      }, unused),
    );
  };

  /*
   * AWAITED, NOT GIVEN CALLBACKS. TanStack Query drops the callbacks passed to `mutate()` once
   * nothing is listening to the mutation, and turning an app on can swap the button that pressed
   * this for another before the url arrives — so the tab was left blank. The promise settles
   * whoever is still mounted; the error is still read from `connect` for whoever is.
   */
  const ask = async (serverId: string, tab: Window | null, from: string) => {
    let start: Awaited<ReturnType<typeof connect.mutateAsync>>;
    try {
      start = await connect.mutateAsync(serverId);
    } catch {
      endUnused(tab);
      return;
    }
    /*
     * ALREADY CONNECTED: the account was held at the vendor with no row here, and the route
     * recorded it on this press. There is no page to visit, so the claimed tab goes, and the app's
     * reads are refetched once (`invalidateAppConnection`), as the card does on its own connected
     * edge. Whoever drew the button reads the new row there, and the Bot's next turn is asked
     * against it.
     */
    if (start !== null && "connected" in start) {
      endUnused(tab);
      void invalidateAppConnection(queryClient);
      return;
    }
    /*
     * No url means this app is connected by typing a key rather than by visiting a page — the
     * route answers `{ fields }` and the mutation unwraps nothing. Saying so, with the page
     * that has the form, beats a button that silently does nothing.
     */
    if (start === null) {
      endUnused(tab);
      setNeedsKey(true);
      return;
    }
    const { authorizationUrl } = start;
    /*
     * THROUGH COMPOSIO, OPENBOT'S STEP COMES FIRST: what the next pages will say, for a countdown,
     * and then the sign-in. Anything else goes straight there.
     */
    /*
     * Embedded in another app's page, there is no step first: its page lives on the host's origin,
     * which serves the host app and not OpenBot's, so the tab goes straight to the sign-in
     * (lib/plugins/consent-tab.ts).
     */
    const consent = embedConfig()
      ? null
      : await brokeredConsentFor(queryClient, serverId);
    /*
     * IN OPENBOT DESKTOP'S WINDOW THE STEP IS A DIALOG HERE, and the sign-in opens after it. The
     * window opens no tab of its own: its tab is a stand-in that hands its address to the person's
     * browser, and the browser has none of this window's storage, so the step's own page
     * (`/connecting`) would open nowhere. The stand-in is held until the countdown ends or Continue
     * now is pressed, and then pointed at the sign-in exactly as it was before the step.
     *
     * The same in a Home Screen web app, which has no tab for the page: the dialog, then this window
     * goes to the sign-in, as Connections' own Connect does.
     */
    if (consent && (desktopShell() || signsInInThisWindow())) {
      held.current = tab;
      setHandoff({ ...consent, url: authorizationUrl });
      return;
    }
    // In a browser the new tab shows the step as a page (`routes/connecting.tsx`), then goes on.
    const destination = consent
      ? consentHandoffAddress(
          storeConsentHandoff({
            ...consent,
            url: authorizationUrl,
            back: { app: serverId, path: from },
          }),
        )
      : authorizationUrl;
    leaveFor(tab, destination);
  };

  /** Send the claimed tab to `destination`, and watch for the person to come back from it. */
  const leaveFor = (tab: Window | null, destination: string) => {
    /*
     * A Home Screen web app goes there itself, and comes back to the app's page, which goes back to
     * where Connect was pressed once the account is connected (lib/plugins/connect-return.ts).
     */
    if (signsInInThisWindow()) {
      window.location.assign(destination);
      return;
    }
    releaseConsentTab(tab);
    setWaiting(true);
    /*
     * Where the verifier finishes the consent, OpenBot Desktop's window asks it at each return until
     * the person's browser has brought something back to finish (lib/plugins/finish-on-return.ts).
     * Nothing anywhere else.
     */
    finishInBackground(queryClient);
    if (tab) tab.location.replace(destination);
    // The tab was blocked. The url is still good, so offer it as something to click.
    else setBlockedUrl(destination);
  };

  const continueHandoff = (step: ConsentHandoff) => {
    setHandoff(null);
    const tab = held.current;
    held.current = null;
    leaveFor(tab, step.url);
  };
  // Cancel opens nothing: the held tab goes, and nothing is left waiting for it.
  const cancelHandoff = () => {
    setHandoff(null);
    endUnused(held.current);
    held.current = null;
  };
  const consentStep = createElement(ConsentHandoffDialog, {
    handoff,
    onCancel: cancelHandoff,
    onContinue: continueHandoff,
  });

  return {
    open,
    openAfter,
    /**
     * OpenBot's step before a sign-in through Composio, as a dialog, in OpenBot Desktop's window.
     * Whoever draws the buttons draws this beside them; it is empty everywhere else.
     */
    consentStep,
    /** A consent is open in the other tab; whoever drew the button should be watching. */
    waiting,
    /** Called once the server lists the connection, so the button stops saying it is waiting. */
    stopWaiting,
    /**
     * The sign-in tab closed and the reads it set off have answered. Whoever drew the button says
     * the sign-in didn't finish while the app is still not connected, beside the same Connect.
     */
    unfinished,
    needsKey,
    blockedUrl,
    /** From the click until the sign-in opens, the key form is next, or the press was refused. */
    pending: connect.isPending || busy > 0,
    /** Holds `pending` over a press's own steps that come before this tab's (`useConnectOnceOn`). */
    during,
    /**
     * The connect route's refusal, when it refused: kept whole, so whoever draws it draws a hold calmly
     * (`failureSaid`).
     */
    error: connect.isError
      ? failureOf(connect.error, "Couldn't connect that account.")
      : null,
  };
}

/** What `useConnectInNewTab` hands whoever draws a button with it. */
export type ConnectInNewTab = ReturnType<typeof useConnectInNewTab>;
