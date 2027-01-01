/**
 * Whether somebody was signed in the last time this browser used the app.
 *
 * Only somebody signed in last time gets the app frame while the sign-in checks run, so a visitor
 * never sees an app frame flash before the sign-in screen. Storage that cannot be read counts as
 * never signed in, which shows the plain loading state: the safe way to be wrong.
 */

import { localStore } from "@openbot/shared/browser-storage";
import { forgetRememberedDesigns } from "@/lib/deployment/remembered-design";

const KEY = "openbot-was-signed-in";

/** Whether somebody was signed in the last time this browser used the app. */
export function wasSignedIn(): boolean {
  try {
    return localStore().getItem(KEY) === "1";
  } catch {
    return false;
  }
}

/** Remember that somebody is signed in, for the next time the app opens. */
export function rememberSignedIn(): void {
  try {
    localStore().setItem(KEY, "1");
  } catch {
    // No storage here: the next visit shows the plain loading state instead of the frame.
  }
}

/**
 * Forget it, once nobody is signed in any more: signing out, a sign-in that ended, an account
 * deleted, or a page the frame isn't drawn on. And the design answers kept to draw the frame in
 * (lib/deployment/remembered-design.ts), so the next person here waits for their own.
 */
export function forgetSignedIn(): void {
  forgetRememberedDesigns();
  try {
    localStore().removeItem(KEY);
  } catch {
    // No storage here: there is nothing kept that could show the frame to a visitor.
  }
}
