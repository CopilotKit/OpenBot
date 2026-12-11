import * as React from "react";
import { Button } from "@/components/ui/button";
import { appConfig } from "@/lib/generated/application-config";
import { BUSINESS_URL } from "@/lib/openbot-for-business";
import { BookingCalendar } from "./booking-calendar";
import { Part, Reveal, Stage, useSequence } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

const PRODUCT = appConfig.brand.productName;

/**
 * OpenBot for Business, for somebody trying OpenBot alone (the route shows it only where the server
 * says `localEvaluation`, and only while `BUSINESS_STEP` is on).
 *
 * WHAT IT IS COMES BEFORE ASKING FOR A CALL: what it adds, with Book a demo and Not now. Book a demo
 * opens the booking calendar in the step. Until a call is booked the only way on is Not now, since a
 * Continue beside the calendar read as going on with the booking; once the calendar says a call is
 * booked, Not now becomes Continue. A calendar that can't load (offline, blocked, silent) gives Book
 * a call, which opens the OpenBot for Business page in a new tab (in OpenBot Desktop, in the person's
 * browser) and moves on.
 *
 * One column, like every step: the business reel of the old wizard is gone.
 */
export function BusinessStep({ next }: StepProps) {
  const { shown, next: then } = useSequence(3);
  const [calendar, setCalendar] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const [booked, setBooked] = React.useState(false);
  const fail = React.useCallback(() => setFailed(true), []);
  const book = React.useCallback(() => setBooked(true), []);
  const open = calendar && !failed;

  return (
    <Stage>
      <div className="flex flex-col gap-6">
        <TextEffect
          as="h1"
          className="text-3xl font-semibold tracking-tight"
          onStarted={then}
          text={`${PRODUCT} for Business`}
        />
        <Part shown={shown(1)}>
          <Reveal className="flex flex-col gap-4" onShown={then}>
            {open ? (
              <>
                <p className="text-pretty text-muted-foreground">
                  Pick a time to see a demo or scope a proof of concept with us.
                </p>
                <BookingCalendar
                  onBooked={book}
                  onFailed={fail}
                  place="onboarding"
                />
              </>
            ) : (
              <p className="text-pretty text-lg">
                Bring {PRODUCT} to your whole organization, on your own servers.
                Everyone signs in with their work account and shares Bots in
                Slack and Microsoft Teams. Admins get the controls and audit
                trail your company needs.
              </p>
            )}
            {failed ? (
              <p className="text-sm text-muted-foreground" role="status">
                Couldn't load the calendar. Book a call opens it in your
                browser.
              </p>
            ) : null}
          </Reveal>
        </Part>
        <Part shown={shown(2)}>
          <Reveal className="flex flex-wrap justify-end gap-2">
            {!calendar ? (
              <Button onClick={() => setCalendar(true)} variant="outline">
                Book a demo
              </Button>
            ) : failed ? (
              <Button
                onClick={() => {
                  // A new tab, so booking doesn't cost the place in onboarding.
                  window.open(BUSINESS_URL, "_blank", "noopener,noreferrer");
                  next();
                }}
                variant="outline"
              >
                Book a call
              </Button>
            ) : null}
            <Button
              onClick={next}
              variant={open && booked ? "default" : "ghost"}
            >
              {open && booked ? "Continue" : "Not now"}
            </Button>
          </Reveal>
        </Part>
      </div>
    </Stage>
  );
}
