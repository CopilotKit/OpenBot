import { useReducedMotionConfig } from "motion/react";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { appConfig } from "@/lib/generated/application-config";
import { BUSINESS_URL } from "@/lib/openbot-for-business";
import { BookingCalendar } from "./booking-calendar";
import PrismaticBurst from "./prism-burst";
import { Part, Reveal, Stage, useSequence } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

const PRODUCT = appConfig.brand.productName;
const BURST_COLORS = ["#A855F7", "#7C3AED", "#6366F1"];

/**
 * OpenBot for Business, for everybody but a company's own OpenBot (`selfHosted` in the steps), and
 * only while `BUSINESS_STEP` is on.
 *
 * ONE CARD, THE STEP'S WIDTH: a burst of prismatic light across its top (`PrismaticBurst`), then what
 * OpenBot for Business adds, with Maybe later and Book a demo at the card's foot. The wireframe put
 * the light beside the words; in the step's one column that left both too small, so it stands
 * above them at every width.
 *
 * Book a demo opens the booking calendar in place of the card. Until a call is booked the only way
 * on is Not now, since a Continue beside the calendar read as going on with the booking; once the
 * calendar says a call is booked, Not now becomes Continue. A calendar that can't load (offline,
 * blocked, silent) brings the card back with Book a call, which opens the OpenBot for Business page
 * in a new tab (in OpenBot Desktop, in the person's browser) and moves on.
 */
export function BusinessStep(props: StepProps) {
  const [calendar, setCalendar] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const fail = React.useCallback(() => setFailed(true), []);
  return (
    <Stage>
      {calendar && !failed ? (
        <Booking {...props} onFailed={fail} />
      ) : (
        <Offer {...props} failed={failed} onBook={() => setCalendar(true)} />
      )}
    </Stage>
  );
}

function Offer({
  next,
  failed,
  onBook,
}: StepProps & { failed: boolean; onBook: () => void }) {
  const { shown, next: then } = useSequence(4);
  const reduceMotion = useReducedMotionConfig() ?? false;
  return (
    <Reveal onShown={then}>
      <Card
        className="flex flex-col gap-3 rounded-xl p-3"
        data-business-offer=""
      >
        <PrismaticBurst
          animationType="rotate3d"
          centerFade={1}
          className="h-56 shrink-0 rounded-lg bg-black sm:h-64"
          clickBurst={!reduceMotion}
          colors={BURST_COLORS}
          distort={0}
          fade={0}
          flow={0}
          glow={0}
          grain={0.8}
          hoverDampness={0.25}
          intensity={2}
          intro={!reduceMotion}
          lightMode={false}
          mouseInteraction={!reduceMotion}
          mouseStrength={0.5}
          paused={reduceMotion}
          rayCount={0}
          rayWidth={1}
          speed={0.5}
          twist={0}
          zoom={1}
        />
        <div className="flex min-w-0 flex-col gap-3 px-2 pb-2 pt-1 sm:px-3 sm:pb-3">
          <Part shown={shown(1)}>
            <div className="flex flex-col gap-1.5">
              <p className="text-sm text-muted-foreground">
                {PRODUCT} for Business
              </p>
              <TextEffect
                as="h1"
                className="text-balance text-xl font-medium"
                onStarted={then}
                text="Make your teammates move at lightspeed"
              />
            </div>
          </Part>
          <Part shown={shown(2)}>
            <Reveal className="flex flex-col gap-3" onShown={then}>
              <p className="text-pretty text-muted-foreground">
                Bring {PRODUCT} to your whole organization, on your own servers.
                Everyone signs in with their work account and shares Bots in
                Slack and Microsoft Teams. Admins get the controls and audit
                trail your company needs.
              </p>
              {failed ? (
                <p className="text-sm text-muted-foreground" role="status">
                  Couldn't load the calendar. Book a call opens it in your
                  browser.
                </p>
              ) : null}
            </Reveal>
          </Part>
          <Part shown={shown(3)}>
            <Reveal className="mt-auto flex flex-wrap justify-end gap-2 pt-2">
              <Button onClick={next} variant="ghost">
                Maybe later
              </Button>
              {failed ? (
                <Button
                  onClick={() => {
                    // A new tab, so booking doesn't cost the place in onboarding.
                    window.open(BUSINESS_URL, "_blank", "noopener,noreferrer");
                    next();
                  }}
                >
                  Book a call
                </Button>
              ) : (
                <Button onClick={onBook}>Book a demo</Button>
              )}
            </Reveal>
          </Part>
        </div>
      </Card>
    </Reveal>
  );
}

function Booking({ next, onFailed }: StepProps & { onFailed: () => void }) {
  const { shown, next: then } = useSequence(3);
  const [booked, setBooked] = React.useState(false);
  const book = React.useCallback(() => setBooked(true), []);
  return (
    <div className="flex flex-col gap-6">
      <TextEffect
        as="h1"
        className="text-xl font-medium"
        onStarted={then}
        text="Book a demo"
      />
      <Part shown={shown(1)}>
        <Reveal className="flex flex-col gap-4" onShown={then}>
          <p className="text-pretty text-muted-foreground">
            Pick a time to see a demo or scope a proof of concept with us.
          </p>
          <BookingCalendar
            onBooked={book}
            onFailed={onFailed}
            place="onboarding"
          />
        </Reveal>
      </Part>
      <Part shown={shown(2)}>
        <Reveal className="flex flex-wrap justify-end gap-2">
          <Button onClick={next} variant={booked ? "default" : "ghost"}>
            {booked ? "Continue" : "Not now"}
          </Button>
        </Reveal>
      </Part>
    </div>
  );
}
