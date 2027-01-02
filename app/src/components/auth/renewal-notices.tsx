import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { restoreTyping, watchTyping } from "@/lib/auth/kept-typing";
import {
  ANOTHER_PERSON_SAID,
  backFromTrip,
  finishRenewal,
  onRenewalNeedsClick,
  onRenewedInWindow,
  type RenewalOffer,
  renewalDeps,
  renewInWindow,
  sayRenewedInWindow,
  settleRenewal,
  takePendingWrite,
  tookAnotherPersonNote,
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

/** The renewal signed in another account than the page's: nothing of the last one's was sent. */
function sayAnotherPerson() {
  toast.add({ id: RENEWAL_TOAST, type: "info", title: ANOTHER_PERSON_SAID });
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
  // Another person: the window opens afresh, and says so there.
  if (!answer.renewed || answer.another) return;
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
/** The offer the page is showing now: the pending one, or none while its window is open. */
let shown: RenewalOffer | null = null;
const shownListeners = new Set<() => void>();

function show(offer: RenewalOffer | null) {
  shown = offer;
  for (const listener of shownListeners) listener();
}

function hearShown(listener: () => void) {
  shownListeners.add(listener);
  return () => {
    shownListeners.delete(listener);
  };
}

/** How long after the page has the focus again it offers once more, if the window said nothing. */
const OFFER_AGAIN_AFTER_MS = 1_000;

/**
 * In a browser tab the page stays, and offers the renewal in place, in a dialog over whatever is
 * open (RenewalOfferDialog): "Continue" opens the hosted sign-in in a window of its own, and once that
 * window is back signed in, every write that waited is sent again where it was made (lib/client.ts),
 * and the page reads everything again. Cancel puts it aside: what waited fails with the refusal it
 * had, said on its own screen. Back on the page with the window closed unfinished, the offer is made
 * again.
 */
function offerInPlace(offer: RenewalOffer) {
  onOffer = offer;
  show(offer);
}

/** Continue: the renewal in a window of its own, or, with pop-ups blocked, the page's round trip. */
function continueRenewal(offer: RenewalOffer) {
  show(null);
  if (renewInWindow(offer) === "page") return;
  window.addEventListener(
    "focus",
    () =>
      setTimeout(() => {
        if (onOffer === offer) show(offer);
      }, OFFER_AGAIN_AFTER_MS),
    { once: true },
  );
}

/** Cancel, Escape or the close button: the renewal put aside, and what waited on it fails. */
function putAside(offer: RenewalOffer) {
  if (onOffer !== offer) return;
  onOffer = null;
  show(null);
  void settleRenewal(false);
}

/**
 * A renewal's window came back signed in: the page's writes go on, once OpenBot says it is still the
 * same person (lib/auth/renewal.ts), and every tab reads everything again, who is signed in included.
 * Another person, and the page opens afresh instead. Only the tab that offered the renewal says so;
 * another tab open on OpenBot hears it too, and has nothing to be told.
 */
async function renewedInWindow() {
  const offered = onOffer !== null;
  onOffer = null;
  show(null);
  const ended = await settleRenewal(true);
  // Another person, or OpenBot couldn't say who: nothing waited is sent, and the page is not told
  // it's signed in again (the page opens afresh, or says nothing was sent).
  if (ended === "another person" || ended === "not known") return;
  void readEverythingAgain(queryClient);
  if (!offered) return;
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
 * person's browser, and it offers "Try again" (`offerInWindow`). Draws the offer in place; the
 * toasts say the rest.
 */
export function RenewalNotices() {
  const offer = useSyncExternalStore(
    hearShown,
    () => shown,
    () => null,
  );
  useEffect(() => {
    // What the person types from now on, so a round trip can take it along.
    const stopWatching = watchTyping();
    const finished = finishRenewal();
    if (finished === "window") {
      // The page that opened this window sends its own write; a copy kept here is not this window's.
      takePendingWrite();
      sayRenewedInWindow();
      // Seen only where the browser keeps the window open, as it may once a sign-in page on the way
      // has cut it off from the page that opened it.
      toast.add({
        id: RENEWAL_TOAST,
        type: "success",
        title: "You're signed in again.",
        description: "You can close this window.",
      });
    } else if (finished === "page")
      void backFromTrip().then((who) => {
        // Another person: the last one's write and typing are gone, unsent and not put back.
        if (who === "another") return sayAnotherPerson();
        // OpenBot couldn't say who: nothing is sent or put back, and the page says so.
        if (who === "unknown") return;
        restoreTyping(renewalDeps.storage());
        const write = takePendingWrite();
        if (!write) return sayRenewed(null);
        return replayPendingWrite(write, queryClient).then(sayRenewed);
      });
    else if (tookAnotherPersonNote()) sayAnotherPerson();
    const stopHearing = onRenewalNeedsClick((offer) => {
      // In place of "signed in again", which this answers.
      toast.close(RENEWAL_TOAST);
      if (inDesktopCookieMode()) {
        offerInWindow();
        return;
      }
      offerInPlace(offer);
    });
    const stopListening = onRenewedInWindow(() => void renewedInWindow());
    return () => {
      stopWatching();
      stopHearing();
      stopListening();
      // Nothing is left to answer an offer once the notices are gone: what waited on it fails.
      if (onOffer) putAside(onOffer);
    };
  }, []);
  return <RenewalOfferDialog offer={offer} />;
}

/**
 * "Confirm it's you to continue", over the page and over any dialog open on it, as Clerk's
 * reverification asks in a modal over the page and then retries the request
 * (https://clerk.com/docs/guides/secure/reverification). A dialog, not a toast: a toast with an
 * action sits behind an open dialog's focus trap and is hidden from a screen reader until focused,
 * and this must be reachable wherever the refused change was made (WCAG 2.2.5, Re-authenticating).
 * Continue has the focus; Cancel, Escape and the close button put the renewal aside.
 */
function RenewalOfferDialog({ offer }: { offer: RenewalOffer | null }) {
  const proceed = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={offer !== null}
      onOpenChange={(open) => {
        if (!open && offer) putAside(offer);
      }}
    >
      {/* Often over another dialog (the change it interrupted): a heavier backdrop, so the one
          underneath reads as background, as a confirm asked over a dialog does (ConfirmDialog). */}
      <DialogContent
        initialFocus={proceed}
        overlayClassName="bg-black/30"
        role="alertdialog"
      >
        <DialogHeader>
          <DialogTitle>Confirm it's you to continue</DialogTitle>
          <DialogDescription>
            Your sign-in needs renewing before you can do that. What you entered
            is kept.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-2">
          <Button
            onClick={() => {
              if (offer) putAside(offer);
            }}
            size="sm"
            variant="ghost"
          >
            Cancel
          </Button>
          <Button
            onClick={() => {
              if (offer) continueRenewal(offer);
            }}
            ref={proceed}
            size="sm"
          >
            Continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
