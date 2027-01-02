import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { failureSaid } from "@/lib/load-failure";
import { webPushSupport } from "@/lib/web-push/browser";
import { NOT_ALLOWED } from "@/lib/web-push/mutations";
import {
  type NotificationsOffer,
  useNotificationsOffer,
} from "./use-notifications-offer";
import { HOME_SCREEN_FIRST, NEWER_IOS_FIRST } from "./web-push-words";

/** The row's title, wherever a Bot's settings offer to turn notifications on. */
export const OFFER_TITLE = "Browser notifications";

/** What the offer says: what to do first on an iPhone or iPad, else that they are off here. */
export function offerSaid(offer: Exclude<NotificationsOffer, null>): string {
  return offer === "home-screen-first"
    ? HOME_SCREEN_FIRST
    : offer === "newer-ios-first"
      ? NEWER_IOS_FIRST
      : webPushSupport() === "supported"
        ? "Off in this browser. Turn them on to hear when a Bot needs you, even when OpenBot is closed."
        : "Off in this browser. Turn them on to hear when a Bot needs you.";
}

/** A refusal worth saying: the browser's own No is the person's answer, not a failure. */
export function offerFailure(error: Error | null): Error | null {
  return error && error.message !== NOT_ALLOWED ? error : null;
}

/**
 * A Bot's page's offer to turn notifications on, a row in its card with the separator above it:
 * Turn on does what Settings' "Notifications in this browser" does (`useNotificationsOffer`). On an
 * iPhone or iPad, the sentence that says what to do first instead of a button that can't work.
 * Nothing once they are on, or where the browser blocks them or can't show any.
 */
export function NotificationsOfferRow() {
  const { offer, turnOn, pending, error } = useNotificationsOffer();
  if (offer === null) return null;
  const failed = offerFailure(error);
  const said = offerSaid(offer);
  return (
    <>
      <Separator />
      <Item size="sm">
        <ItemContent>
          <ItemTitle>{OFFER_TITLE}</ItemTitle>
          {/* Whole on a phone too: clamped, the sentence lost what it was for. */}
          <ItemDescription className="line-clamp-none">{said}</ItemDescription>
          {failed ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(failed)}
            </p>
          ) : null}
        </ItemContent>
        {offer === "button" ? (
          <ItemActions>
            <Button
              disabled={pending}
              onClick={() => turnOn()}
              size="sm"
              variant="outline"
            >
              Turn on
            </Button>
          </ItemActions>
        ) : null}
      </Item>
    </>
  );
}
