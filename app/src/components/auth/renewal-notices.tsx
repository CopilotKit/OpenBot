import { useEffect } from "react";
import { toast } from "@/components/ui/toast";
import { restoreTyping, watchTyping } from "@/lib/auth/kept-typing";
import {
  finishRenewal,
  onRenewalNeedsClick,
  onRenewedInWindow,
  type RenewalOffer,
  renewalDeps,
  renewInWindow,
  sayRenewedInWindow,
  settleRenewal,
  takePendingWrite,
} from "@/lib/auth/renewal";
import {
  type ReplayOutcome,
  readEverythingAgain,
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

/** The renewal offered in a browser tab, until it is renewed or put aside. */
let onOffer: RenewalOffer | null = null;
/** Whether the offer's toast closing is its Continue, not the person putting it aside. */
let continuing = false;

/** How long after the page has the focus again it offers once more, if the window said nothing. */
const OFFER_AGAIN_AFTER_MS = 1_000;

/**
 * In a browser tab the page stays, and offers the renewal in place: "Continue" opens the hosted
 * sign-in in a window of its own, and once that window is back signed in, every write that waited
 * is sent again where it was made (lib/client.ts), and the page reads everything again. Closing the
 * offer puts it aside: what waited fails with the refusal it had, said on its own screen. Back on
 * the page with the window closed unfinished, the offer is made again.
 */
function offerInPlace(offer: RenewalOffer) {
  onOffer = offer;
  continuing = false;
  toast.add({
    id: SIGN_IN_AGAIN_TOAST,
    type: "error",
    priority: "high",
    title: "Confirm it's you to continue.",
    description:
      "Your sign-in needs renewing before you can do that. What you entered is kept.",
    actionProps: {
      children: "Continue",
      onClick: () => {
        continuing = true;
        toast.close(SIGN_IN_AGAIN_TOAST);
        // Pop-ups blocked: the page itself goes through the sign-in and back.
        if (renewInWindow(offer) === "page") return;
        window.addEventListener(
          "focus",
          () =>
            setTimeout(() => {
              if (onOffer === offer) offerInPlace(offer);
            }, OFFER_AGAIN_AFTER_MS),
          { once: true },
        );
      },
    },
    onClose: () => {
      if (continuing || onOffer !== offer) return;
      onOffer = null;
      settleRenewal(false);
    },
  });
}

/** The renewal's window came back signed in: the page's writes go on, and it reads everything again. */
function renewedInWindow() {
  onOffer = null;
  toast.close(SIGN_IN_AGAIN_TOAST);
  settleRenewal(true);
  void readEverythingAgain(queryClient);
  toast.add({
    id: RENEWAL_TOAST,
    type: "info",
    title: "You're signed in again.",
  });
}

/**
 * What a hosted OpenBot's sign-in renewal does on the page (lib/auth/renewal.ts). In a browser tab
 * the page never leaves by itself: the renewal is offered in place and opens in a window of its own
 * (`offerInPlace`). That window, back signed in, tells this page and closes. Back from a round trip
 * (pop-ups blocked), the write the renewal interrupted is sent again, once, with its own
 * Idempotency-Key, and the page says how it went; what the person had typed and not saved is put
 * back in its fields (lib/auth/kept-typing.ts). Inside OpenBot Desktop's window the renewal is in the
 * person's browser, and it offers "Try again" (`offerInWindow`). Draws nothing of its own: the toasts
 * do.
 */
export function RenewalNotices() {
  useEffect(() => {
    // What the person types from now on, so a round trip can take it along.
    const stopWatching = watchTyping();
    const finished = finishRenewal();
    if (finished === "window") {
      // The page that opened this window sends its own write; a copy kept here is not this window's.
      takePendingWrite();
      sayRenewedInWindow();
      sayRenewed(null);
    } else if (finished === "page") {
      restoreTyping(renewalDeps.storage());
      const write = takePendingWrite();
      if (!write) sayRenewed(null);
      else
        void replayPendingWrite(write, queryClient).then((outcome) =>
          sayRenewed(outcome),
        );
    }
    const stopHearing = onRenewalNeedsClick((offer) => {
      // In place of "signed in again", which this answers.
      toast.close(RENEWAL_TOAST);
      if (inDesktopCookieMode()) {
        offerInWindow();
        return;
      }
      offerInPlace(offer);
    });
    const stopListening = onRenewedInWindow(renewedInWindow);
    return () => {
      stopWatching();
      stopHearing();
      stopListening();
    };
  }, []);
  return null;
}
