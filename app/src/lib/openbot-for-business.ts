import type { AppBusinessPlace } from "@openbot/shared/openbot-for-business";
import type { BusinessEvent } from "@/lib/api/generated/model";
import { recordBusinessEvent } from "@/lib/api/generated/product-events/product-events";
import { idempotencyKey } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { desktopShell } from "@/lib/desktop/shell";
import { organizationId } from "@/lib/organizations/current";

/**
 * OpenBot for Business's page, its Calendly event and the calendar's address. They live in
 * `@openbot/shared/openbot-for-business`, which Desktop's first screen reads too. Counting it is
 * the web app's own: {@link recordBusiness}.
 */
export {
  type AppBusinessPlace,
  BOOKING_CALENDAR_ORIGIN,
  BOOKING_CALENDAR_URL,
  type BookingCalendarColors,
  BUSINESS_URL,
  bookingCalendarSrc,
} from "@openbot/shared/openbot-for-business";

/**
 * What a person did with OpenBot for Business: `BusinessEvent.action` in
 * api/openapi/conversations.yaml, read from the client generated from it, so an action the spec
 * adds or drops is the app's too.
 */
export type BusinessAction = BusinessEvent["action"];

/**
 * Count OpenBot for Business opened from an entry, or a call booked in its calendar, by the place
 * it was opened from: the same place its calendar's address carries as `utm_content`, so a booking
 * Calendly keeps and these counts name the same screen. Best effort, like a nudge's count: the
 * server works out who, and a count that does not arrive changes nothing on screen. Never throws,
 * so a caller fires and forgets; with keepalive, so a count made as the page goes still leaves.
 *
 * Nothing is sent from OpenBot Cloud's sign-in screen (`sign_in`): nobody is signed in there, and
 * the count is the signed-in person's, in the organization they are working in.
 */
export async function recordBusiness(
  action: BusinessAction,
  place: AppBusinessPlace,
): Promise<void> {
  if (place === "sign_in") return;
  try {
    await recordBusinessEvent(
      organizationId(),
      {
        action,
        place,
        surface: desktopShell() === null ? "web" : "desktop",
      },
      { "Idempotency-Key": idempotencyKey() },
      { keepalive: true },
    );
  } catch (error) {
    if (error instanceof ClientError)
      console.warn(
        "OpenBot for Business telemetry was not accepted.",
        error.status,
      );
    else console.warn("OpenBot for Business telemetry could not be delivered.");
  }
}
