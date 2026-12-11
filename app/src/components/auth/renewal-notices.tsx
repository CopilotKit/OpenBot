import { useEffect } from "react";
import { toast } from "@/components/ui/toast";
import { restoreTyping, watchTyping } from "@/lib/auth/kept-typing";
import {
  finishRenewal,
  keepTypingForTrip,
  onRenewalNeedsClick,
  renewalDeps,
  takePendingWrite,
} from "@/lib/auth/renewal";
import {
  type ReplayOutcome,
  replayPendingWrite,
} from "@/lib/auth/renewal-replay";
import { askAgainAfterRenewal } from "@/lib/auth/window-renewal";
import { inDesktopCookieMode } from "@/lib/desktop/window-sign-in";
import { queryClient } from "@/query-client";

const RENEWAL_TOAST = "hosted-sign-in-renewal";
const SIGN_IN_AGAIN_TOAST = "hosted-sign-in-renewal-click";

const NEEDS_RENEWING = "Your sign-in needs renewing before you can do that.";

/** How it went, once the person is signed in again: the kept write's outcome, or none. */
function sayRenewed(outcome: ReplayOutcome | null) {
  toast.add(
    outcome === null
      ? { id: RENEWAL_TOAST, type: "info", title: "You're signed in again." }
      : outcome.done
        ? {
            id: RENEWAL_TOAST,
            type: "success",
            title: "You're signed in again, and that's done.",
          }
        : { id: RENEWAL_TOAST, type: "error", title: outcome.said },
  );
}

/** Whether the window is waiting to have the focus again, to ask again then. */
let waitingForFocus = false;

/**
 * Inside OpenBot Desktop's window on the OpenBot's own address, the renewal is in the person's
 * browser (lib/auth/renewal.ts), so the window asks again when it has the focus again, or on Try
 * again. Still asked for, the offer stays and waits again.
 */
async function askAgain() {
  const answer = await askAgainAfterRenewal(queryClient);
  if (!answer.renewed) return;
  toast.close(SIGN_IN_AGAIN_TOAST);
  sayRenewed(answer.outcome);
}

function offerInWindow() {
  toast.add({
    id: SIGN_IN_AGAIN_TOAST,
    type: "error",
    priority: "high",
    title: NEEDS_RENEWING,
    description: "Finish in your browser, then try again.",
    actionProps: { children: "Try again", onClick: () => void askAgain() },
  });
  if (waitingForFocus) return;
  waitingForFocus = true;
  window.addEventListener(
    "focus",
    () => {
      waitingForFocus = false;
      void askAgain();
    },
    { once: true },
  );
}

/**
 * What a hosted OpenBot's sign-in renewal does on the page (lib/auth/renewal.ts). Back from a round
 * trip, the write the renewal interrupted is sent again, once, with its own Idempotency-Key, and the
 * page says how it went; what the person had typed and not saved is put back in its fields
 * (lib/auth/kept-typing.ts); where it couldn't renew by itself, it offers "Sign in again". Inside
 * OpenBot Desktop's window the renewal is in the person's browser, the page never leaves, and it
 * offers "Try again" (`offerInWindow`). Draws nothing of its own: the toasts do.
 */
export function RenewalNotices() {
  useEffect(() => {
    // What the person types from now on, so a round trip can take it along.
    const stopWatching = watchTyping();
    if (finishRenewal()) {
      restoreTyping(renewalDeps.storage());
      const write = takePendingWrite();
      if (!write) sayRenewed(null);
      else
        void replayPendingWrite(write, queryClient).then((outcome) =>
          sayRenewed(outcome),
        );
    }
    const stopHearing = onRenewalNeedsClick((address) => {
      // In place of "signed in again", which this answers.
      toast.close(RENEWAL_TOAST);
      if (inDesktopCookieMode()) {
        offerInWindow();
        return;
      }
      toast.add({
        id: SIGN_IN_AGAIN_TOAST,
        type: "error",
        priority: "high",
        title: NEEDS_RENEWING,
        actionProps: {
          children: "Sign in again",
          onClick: () => {
            keepTypingForTrip();
            window.location.assign(address);
          },
        },
      });
    });
    return () => {
      stopWatching();
      stopHearing();
    };
  }, []);
  return null;
}
