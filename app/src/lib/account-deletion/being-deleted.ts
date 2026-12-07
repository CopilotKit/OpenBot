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
  /**
   * Opens a deletion's receipt page (routes/account-deletion-receipts.$receiptId.tsx), in this
   * window, without loading the page again: the person stays where they are, signed in as far as the
   * page knows, until they press Done there, which signs out (`signOutAfterReceipt`).
   */
  openReceipt: (
    navigate: UseNavigateResult<string>,
    receiptId: string,
  ): void => {
    void navigate({
      to: "/account-deletion-receipts/$receiptId",
      params: { receiptId },
    });
  },
};

/*
 * The receipt of the deletion this page made or found, kept here for the pages that show it: the
 * being-deleted page reads the id a refusal carried, and the receipt page knows it was opened right
 * after deleting, so its Done signs out. In memory only: a page opened afresh asks the server
 * (getAccountDeletion's receiptId), and a receipt opened from its address is anybody's to read and
 * signs nobody out.
 */
let receiptId: string | undefined;
let signOutPending = false;

/** Keep the receipt id a refusal or an answer carried. Nothing to keep is kept as nothing. */
export function rememberReceipt(id: string | undefined): void {
  if (id) receiptId = id;
}

/** The receipt id this page was told, if it was told one. */
export function rememberedReceipt(): string | undefined {
  return receiptId;
}

/**
 * The account was deleted from this page, and the receipt opens next, with the page still signed in
 * as far as it knows. Its Done signs out then: OpenBot Desktop and a hosted OpenBot leave the page
 * when they sign out, which would take the receipt with them before it was read.
 */
export function signOutAfterReceipt(): void {
  signOutPending = true;
}

/** Whether the receipt page signs out when the person is done with it. */
export function signsOutAfterReceipt(): boolean {
  return signOutPending;
}

/** The person is done with the receipt and signed out. */
export function receiptDone(): void {
  signOutPending = false;
}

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
  const was = shown;
  told = false;
  shown = false;
  confirming = false;
  receiptId = undefined;
  signOutPending = false;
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
      return window.sessionStorage;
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
