import { localStore } from "@openbot/shared/browser-storage";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { currentUserQueryOptions } from "@/lib/auth/queries";

/**
 * OPENING A CONNECTOR'S PAGE NEVER CONNECTS ANYTHING; A PRESS DOES.
 *
 * A connect used to start as a page opened, from the address: `/connections/<app>?connect=true` (and
 * Admin's page for an app) started the sign-in, the key form or Try again, and `/reconnect/<app>`
 * added the app and went on to its sign-in. So any link did it: one from OpenBot Desktop's move
 * screen, a notification, a Bot, or one pasted from somewhere else. A request that opening a page
 * makes is a read, never a write (RFC 9110, 9.2.1), and Claude's and ChatGPT's connector pages show
 * their Connect and start nothing until it is pressed.
 *
 * So the press travels with the navigation, never in the address: Connect, Reconnect or Add pressed
 * on the screen before goes on to the next page in router state (`CONNECT_PRESSED`), which a link
 * can't carry. A press that opens a new tab, which gets no router state, leaves a note for that tab
 * (`noteConnectPressForNewTab`), which a link can't write either. Arriving with neither, an address
 * that asks for the connect (`?connect=true`) lands on the page with its Connect ready (focused), and
 * one press starts it.
 *
 * A SIGN-IN OR A REDIRECT BETWEEN THE PRESS AND ITS PAGE KEEPS IT. Router state doesn't survive a
 * redirect, and a sign-in leaves the app altogether. So whatever sends a pressed navigation
 * elsewhere first leaves a short-lived, one-time mark in this browser for that page and the person
 * who pressed ({@link keepPressAcross}), a cookie on this origin no link can set: the app's own
 * gates (`_authed`: sign-in, the terms, onboarding), and OpenBot's server when a consent comes back
 * to a browser signed in to nobody (Connect, then Allow, in a browser that isn't signed in). The
 * page takes it on arrival ({@link useKeptPress}), once, and goes on only for the person it names.
 * The address still says only where to go. This is how the leaders carry what somebody was doing
 * across a sign-in (Auth0's `appState`, Okta's `originalUri`, Auth.js's callback-url cookie: kept
 * in the browser, short-lived, read once), bound to the browser as RFC 9700 section 2.1 asks.
 */

declare module "@tanstack/react-router" {
  interface HistoryState {
    /**
     * Set by a Connect, Reconnect or Add pressed on the screen before: the next page goes on with the
     * connect it asked for. In navigation state, never the address, so no link can start one.
     */
    connectPressed?: boolean;
  }
}

/** The router state a press goes on with: `navigate({ ..., state: CONNECT_PRESSED })`. */
export const CONNECT_PRESSED = { connectPressed: true } as const;

const NOTE = "openbot:connect-pressed";
/** How long a press's note for the tab it opens is good for: that tab opens at once. */
const NOTE_LASTS_MS = 60_000;

type Note = { key: string; at: number };

/**
 * A press that opens an app's page in a new tab: that tab has no router state, so the press is left
 * for it in this site's storage, for that app only, briefly, and read once.
 */
export function noteConnectPressForNewTab(key: string): void {
  try {
    localStore().setItem(NOTE, JSON.stringify({ key, at: Date.now() }));
  } catch {
    // No storage: the new tab lands with its Connect ready, one press more.
  }
}

/** Whether a press left a note for this app's page in a new tab, without dropping it. */
function notedFor(key: string): boolean {
  try {
    const text = localStore().getItem(NOTE);
    if (text === null) return false;
    const note = JSON.parse(text) as Partial<Note>;
    return (
      note.key === key &&
      typeof note.at === "number" &&
      Date.now() - note.at >= 0 &&
      Date.now() - note.at < NOTE_LASTS_MS
    );
  } catch {
    return false;
  }
}

function dropNote(): void {
  try {
    localStore().removeItem(NOTE);
  } catch {
    // No storage, so no note.
  }
}

/**
 * The mark a press leaves across a sign-in or a redirect, named as OpenBot's server names it when it
 * sets one (`__Host-` on https, so only this very host can set it). It carries no secret: the page
 * it is for, and who pressed.
 */
export const PRESS_MARK_COOKIE = "openbot_connect_pressed";
/** How long a kept press lasts: as long as the consent it asked for (ten minutes). */
export const PRESS_MARK_SECONDS = 600;

type Mark = { page: string; user: string };

const markName = (https: boolean) =>
  `${https ? "__Host-" : ""}${PRESS_MARK_COOKIE}`;

const onHttps = () => window.location.protocol === "https:";

/** The press this browser keeps across a sign-in, whichever way it was named, or null. */
function keptMark(): Mark | null {
  try {
    for (const pair of document.cookie.split(";")) {
      const at = pair.indexOf("=");
      const name = pair.slice(0, at).trim();
      if (at < 0 || (name !== markName(true) && name !== markName(false)))
        continue;
      const mark = JSON.parse(
        decodeURIComponent(pair.slice(at + 1).trim()),
      ) as Partial<Mark>;
      if (typeof mark.page === "string" && typeof mark.user === "string")
        return { page: mark.page, user: mark.user };
    }
  } catch {
    // Unreadable: no press kept, and the page lands with its Connect ready.
  }
  return null;
}

/**
 * Keep a press across what sends it elsewhere before its page (a sign-in, a gate): for `page`, and
 * for `user`, who pressed. Short-lived, and taken on arrival at that page.
 */
export function keepPressAcross(page: string, user: string): void {
  try {
    // biome-ignore lint/suspicious/noDocumentCookie: a cookie is the one mark a server's redirect and this page both write; no link can.
    document.cookie = [
      `${markName(onHttps())}=${encodeURIComponent(JSON.stringify({ page, user }))}`,
      "Path=/",
      ...(onHttps() ? ["Secure"] : []),
      "SameSite=Lax",
      `Max-Age=${PRESS_MARK_SECONDS}`,
    ].join("; ");
  } catch {
    // No cookies: the page lands with its Connect ready, one press more.
  }
}

function dropMark(): void {
  try {
    for (const https of [true, false]) {
      // biome-ignore lint/suspicious/noDocumentCookie: ends the mark above, under either name.
      document.cookie = `${markName(https)}=; Path=/; Max-Age=0; SameSite=Lax${https ? "; Secure" : ""}`;
    }
  } catch {
    // No cookies, so no mark.
  }
}

/**
 * Whether a press was kept for this page across a sign-in or a redirect, by the person signed in
 * now. Read once as the page opens and held for the visit; the mark is taken on arrival whoever it
 * names (in an effect, as a render may run twice), so a reload, Back or the same link later starts
 * nothing.
 */
export function useKeptPress(page: string): boolean {
  const user = useQuery(currentUserQueryOptions()).data?.id;
  const read = () => {
    const mark = keptMark();
    const here = mark !== null && safeDecode(mark.page) === page;
    return {
      page,
      here,
      pressed: here && user !== undefined && mark?.user === user,
    };
  };
  const [kept, setKept] = useState(read);
  if (kept.page !== page) setKept(read());
  const { here } = kept;
  useEffect(() => {
    if (here) dropMark();
  }, [here]);
  return kept.page === page && kept.pressed;
}

/** How an app's page was arrived at, for this visit. */
export type ConnectArrival = {
  /** A press on the screen before asked for the connect: the page starts it, once. */
  pressed: boolean;
  /** Only the address asked for it: the page's Connect is focused, and nothing starts. */
  ready: boolean;
};

/**
 * Read once per app as its page opens, and held for the visit: the press carried in router state,
 * left for this tab, or kept across a sign-in ({@link useKeptPress}), and the address's ask (`asked`, its `?connect=true`). The note is dropped once
 * read (in an effect, as a render may run twice); the caller drops the address's ask and the state
 * with one replacing navigation, so a reload or Back starts nothing.
 *
 * `page` is the page's own path for this app, such as `/connections/gmail`.
 */
export function useConnectArrival(page: string, key: string, asked: boolean) {
  const pressedState = useRouterState({
    select: (state) => state.location.state.connectPressed === true,
  });
  /*
   * Only an address that is this page, for this app, asks anything of it. Leaving the page (for
   * another app's page, or for `/reconnect/<app>` with a press), the new address is read a render
   * before this page goes, and its ask would otherwise be taken, or dropped, as this page's.
   */
  const ofThisPage = useRouterState({
    select: (state) => safeDecode(state.location.pathname) === page,
  });
  const carried = pressedState && ofThisPage;
  const linked = asked && ofThisPage;
  // A press kept across a sign-in or a gate on the way here.
  const kept = useKeptPress(page);
  const read = () => {
    const noted = !carried && notedFor(key);
    const pressed = carried || noted;
    return { key, pressed, noted, ready: linked && !pressed };
  };
  const [arrival, setArrival] = useState(read);
  /*
   * Arriving at another app's page from this one (an app's page offering its key version opens that
   * app's key form) keeps this component, so the arrival is read again for the new app.
   */
  if (arrival.key !== key) setArrival(read());
  const { noted } = arrival;
  useEffect(() => {
    if (noted) dropNote();
  }, [noted]);
  const here = arrival.key === key;
  return {
    pressed: here && (arrival.pressed || kept),
    ready: here && arrival.ready && !kept,
    /** Whether this app's address or its state still holds an ask to drop. */
    toDrop: linked || carried,
  } satisfies ConnectArrival & { toDrop: boolean };
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
