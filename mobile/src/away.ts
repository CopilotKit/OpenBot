/**
 * What covers the app while the person is away from it, and when the cover lifts.
 *
 * - The app leaves the front: covered at once, so the picture the phone keeps of it for the app switcher holds none of
 *   the person's chats.
 * - It comes back from the background: still covered until OpenBot has said whether this phone is still signed in. A
 *   phone signed out from another device meanwhile goes to the sign-in screen without showing a chat first.
 * - OpenBot can't be reached: the cover stays and says so, and asks again when the network is back or the person does.
 * - Something of the phone's was only in front for a moment (an alert, the app switcher closed again): it lifts at once.
 *
 * It imports nothing from the phone, so it can be tested without one.
 */

export type AwayCover =
  /** The app, as it is. */
  | "none"
  /** Away: only the app's background. */
  | "away"
  /** Back, and waiting for OpenBot's answer about the sign-in. */
  | "checking"
  /** Back, and OpenBot can't be reached. */
  | "unreachable";

/** How long an answer may take before the cover says OpenBot can't be reached. The answer still counts when it comes. */
const ANSWER_WAIT_MS = 8_000;

export function watchAway({
  askSignIn,
  show,
  waitMs = ANSWER_WAIT_MS,
}: {
  /** Ask OpenBot who is signed in. Resolves true once it has answered, whatever it said; false when unreachable. */
  askSignIn: () => Promise<boolean>;
  show: (cover: AwayCover) => void;
  waitMs?: number;
}) {
  let inFront = true;
  /** Whether the app has been in the background since OpenBot last answered. */
  let owed = false;
  let round = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function check(): Promise<void> {
    const mine = ++round;
    clearTimeout(timer);
    show("checking");
    timer = setTimeout(() => {
      if (mine === round && inFront) show("unreachable");
    }, waitMs);
    const answered = await askSignIn().catch(() => false);
    // Only the latest question's answer counts: one asked before the person left again says nothing about now.
    if (mine !== round) return;
    clearTimeout(timer);
    if (answered) owed = false;
    if (inFront) show(answered ? "none" : "unreachable");
  }

  return {
    /** The phone says where the app is (React Native's AppState). */
    moved(state: string): void {
      if (state === "active") {
        inFront = true;
        if (owed) void check();
        else show("none");
        return;
      }
      inFront = false;
      if (state === "background") {
        owed = true;
        round += 1;
        clearTimeout(timer);
      }
      show("away");
    },
    /** The network is back. Covered, it asks again; otherwise it asks behind the screen, which stays as it is. */
    online(): void {
      if (!inFront) return;
      if (owed) void check();
      else void askSignIn().catch(() => false);
    },
    /** The person asked to try again. */
    retry(): void {
      if (inFront && owed) void check();
    },
    stop(): void {
      round += 1;
      clearTimeout(timer);
    },
  };
}
