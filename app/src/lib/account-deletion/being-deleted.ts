/**
 * The person's account being deleted, found out while the app is open: a deletion they confirmed
 * stopped partway and is still finishing, so every request but reading the deletion and sending it
 * again is refused ACCOUNT_PENDING_DELETION. From then the app shows only the page that says so
 * (`BeingDeletedGate`), which offers to finish deleting it now, and Sign out.
 *
 * On a load the router finds it out instead (routes/_authed.tsx, lib/error-reporting.tsx).
 *
 * Imports nothing of the app but the embed settings (and, only when embedded and asked, the signed-out
 * page), so the query client can call it.
 */

import { sessionStore } from "@openbot/shared/browser-storage";
import type { UseNavigateResult } from "@tanstack/react-router";
import { embedConfig } from "@/lib/embed/config";

/**
 * How the being-deleted page and the delete dialog leave for sign-in once the account is gone. A
 * test replaces it to see it asked.
 *
 * `openSignIn` loads the web sign-in screen. Embedded, the window is the host page's and is never
 * sent anywhere: the app shows the page that says the person is signed out (`openSignedOutPage`).
 */
export const accountDeletionDeps = {
  openSignIn: (navigate: UseNavigateResult<string>): void => {
    if (!embedConfig()) {
      window.location.assign("/sign");
      return;
    }
    // Loaded on asking: the sign-out module reaches the query client, which imports this one.
    void import("@/lib/auth/mutations").then(({ openSignedOutPage }) =>
      openSignedOutPage(navigate),
    );
  },
};

/**
 * The API's code for every request from somebody whose account is still being deleted. Its name is
 * from when a deletion waited 14 days; kept so the apps from then still read it.
 */
export const ACCOUNT_PENDING_DELETION = "ACCOUNT_PENDING_DELETION";

/**
 * Whether a failure is the API saying the person's account is being deleted. An answer, not a
 * fault: every request but reading the deletion and sending it again says the same until the
 * account is gone, so it is never retried (query-client.ts) and is answered with the being-deleted
 * page.
 *
 * Read by the refusal's code alone, with nothing imported, so the query client can ask it.
 */
export function beingDeletedRefusal(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === ACCOUNT_PENDING_DELETION
  );
}

/** Whether the app has been told the account is being deleted. */
let told = false;
/** Whether the being-deleted page is in place of the app. */
let shown = false;
/** Whether the account is deleted, from this page: the page that says so is in place of the app. */
let deleted = false;
/** Whether the person is confirming the deletion in Settings, where they stay until they finish or stop. */
let confirming = false;
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of [...listeners]) listener();
}

/** Whether the app gives way to the being-deleted page. */
export function beingDeleted(): boolean {
  return shown;
}

/**
 * What is in place of the app: the page that says the account is deleted, the being-deleted page,
 * or nothing (the app itself).
 */
export function accountDeletionPage(): "deleted" | "being-deleted" | "none" {
  if (deleted) return "deleted";
  return shown ? "being-deleted" : "none";
}

/**
 * The account is deleted: the app gives way to the page that says so, whose Done signs out. It
 * waits for Done because OpenBot Desktop and a hosted OpenBot leave the page when they sign out,
 * which would take the words away before they were read.
 */
export function showAccountDeleted(): void {
  if (deleted) return;
  deleted = true;
  changed();
}

/**
 * The account is being deleted: the app gives way to the being-deleted page. Not while the person is
 * confirming in Settings' dialog, whose answer (finish it again) is the page's own: they keep what
 * they typed there, and the page follows if they stop.
 */
export function showBeingDeleted(): void {
  told = true;
  if (shown || confirming) return;
  shown = true;
  changed();
}

/**
 * Settings' delete dialog opening (true) or closing (false). While it is open, being told the account
 * is being deleted waits for it to close.
 */
export function confirmingDeletion(open: boolean): void {
  confirming = open;
  if (!open && told) showBeingDeleted();
}

/** Back to nothing known, as a page opened afresh starts. A test starts each case here. */
export function forgetBeingDeleted(): void {
  const was = shown || deleted;
  told = false;
  shown = false;
  deleted = false;
  confirming = false;
  if (was) changed();
}

/** Hear the being-deleted page take the app's place. Returns how to stop hearing. */
export function onBeingDeletedChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/*
 * Signing in again to delete the account. The API asks for a sign-in from the last 10 minutes
 * (REAUTHENTICATE); the person signs out and in again, and the app opens the delete dialog again
 * where they left it. Kept in this tab's session storage, with when it was asked, so a sign-in
 * long after (or another person's, on a shared machine) does not open it.
 *
 * Never a return address: the place it opens is fixed (General settings), so nothing that arrives
 * in a URL decides where the app goes.
 */
const RESUME = "openbot-delete-account-resume";
/** How long after asking a sign-in still opens the dialog again. */
const RESUME_WINDOW_MS = 30 * 60_000;

/** What the browser keeps, kept here so a test can stand in for it. */
export const resumeDeps = {
  now: () => Date.now(),
  storage: (): Storage | null => {
    try {
      return sessionStore();
    } catch {
      return null;
    }
  },
};

/** The person is leaving to sign in again: open the delete dialog when they are back. */
export function resumeDeletionAfterSignIn(): void {
  try {
    resumeDeps.storage()?.setItem(RESUME, String(resumeDeps.now()));
  } catch {
    // Nowhere to keep it: back from signing in, they open the dialog themselves.
  }
}

/** Whether the person came back from signing in again to delete their account. */
export function deletionToResume(): boolean {
  const asked = Number(resumeDeps.storage()?.getItem(RESUME) ?? 0);
  return asked > 0 && resumeDeps.now() - asked < RESUME_WINDOW_MS;
}

/** The dialog is open again: it opens once. */
export function deletionResumed(): void {
  try {
    resumeDeps.storage()?.removeItem(RESUME);
  } catch {
    // Taken for this page either way.
  }
}
