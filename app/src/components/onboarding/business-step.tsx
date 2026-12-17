import { useReducedMotionConfig } from "motion/react";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { appConfig } from "@/lib/generated/application-config";
import { BUSINESS_URL } from "@/lib/openbot-for-business";
import { cn } from "@/lib/utils";
import { BookingCalendar } from "./booking-calendar";
import PrismaticBurst from "./prism-burst";
import { Stage } from "./stage";
import { StepHeading, StepReveal } from "./step-content";
import type { StepProps } from "./step-props";

const PRODUCT = appConfig.brand.productName;
const BURST_COLORS = ["#A855F7", "#7C3AED", "#6366F1"];

type OfferState = "offer" | "calendar" | "booked" | "failed";

export function BusinessStep({ next, back }: StepProps) {
  const reduceMotion = useReducedMotionConfig() ?? false;
  const [offer, setOffer] = React.useState<OfferState>("offer");
  const heading = React.useRef<HTMLHeadingElement>(null);
  const actionButton = React.useRef<HTMLButtonElement>(null);
  const returned = React.useRef(false);
  const onBooked = React.useCallback(
    () => setOffer((s) => (s === "calendar" ? "booked" : s)),
    [],
  );
  const onFailed = React.useCallback(
    () => setOffer((s) => (s === "calendar" ? "failed" : s)),
    [],
  );
  const booking = offer === "calendar" || offer === "booked";
  React.useEffect(() => {
    if (offer === "calendar") heading.current?.focus({ preventScroll: true });
    else if (offer !== "offer" || returned.current)
      actionButton.current?.focus({ preventScroll: true });
  }, [offer]);

  const bookingPanel = booking && (
    <div
      className={cn(
        "m-auto flex w-full min-w-0 max-w-lg flex-col gap-3",
        offer === "calendar" && "lg:my-0 lg:min-h-0 lg:flex-1",
      )}
    >
      <h2
        className="shrink-0 self-start rounded-md bg-background px-3 py-2 text-base font-semibold max-[22rem]:ml-3"
        ref={heading}
        tabIndex={-1}
      >
        Book a demo
      </h2>
      {offer === "booked" ? (
        <p className="rounded-lg bg-card p-4" role="status">
          Your demo is booked.
        </p>
      ) : (
        <BookingCalendar
          fitDesktopPane
          onBooked={onBooked}
          onFailed={onFailed}
          place="onboarding"
        />
      )}
    </div>
  );
  const backdrop = (
    <div
      aria-hidden
      className="absolute inset-0 bg-sidebar"
      data-business-art=""
    >
      <PrismaticBurst
        animationType="rotate3d"
        centerFade={1}
        className="absolute inset-0"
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
    </div>
  );

  return (
    <Stage bookingPanel={bookingPanel} previewBackdrop={backdrop}>
      <div className="flex flex-col gap-6" data-business-offer="">
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {PRODUCT} for Business
          </p>
          <StepHeading
            title={`Bring ${PRODUCT} to your organization`}
            lead="Give people Bots that work in their apps, with policies you set."
          />
        </div>
        <StepReveal
          className={booking ? "hidden lg:block" : undefined}
          delay={0.12}
        >
          <ul className="list-disc space-y-2 pl-5 text-sm">
            <li>Run {PRODUCT} on your own infrastructure.</li>
            <li>Get early access to Bots in Slack and Microsoft Teams.</li>
            <li>Set access rules, require approvals, and review audit logs.</li>
          </ul>
        </StepReveal>
        {offer === "failed" && (
          <p className="text-sm text-muted-foreground" role="status">
            Couldn't load the calendar. Open the booking page in your browser.
          </p>
        )}
        <StepReveal className="flex flex-wrap gap-2" delay={0.24}>
          {booking ? (
            <>
              {offer === "calendar" && (
                <Button
                  onClick={() => {
                    returned.current = true;
                    setOffer("offer");
                  }}
                  variant="ghost"
                >
                  Back
                </Button>
              )}
              <Button
                onClick={next}
                ref={offer === "booked" ? actionButton : undefined}
                variant={offer === "booked" ? "default" : "ghost"}
              >
                {offer === "booked" ? "Continue" : "Not now"}
              </Button>
            </>
          ) : (
            <>
              {back && (
                <Button onClick={back} variant="ghost">
                  Back
                </Button>
              )}
              <Button onClick={next} variant="ghost">
                Not now
              </Button>
              <Button
                ref={actionButton}
                onClick={() => {
                  if (offer === "failed") {
                    window.open(BUSINESS_URL, "_blank", "noopener,noreferrer");
                    next();
                  } else {
                    setOffer("calendar");
                  }
                }}
              >
                {offer === "failed" ? "Open booking page" : "Book a demo"}
              </Button>
            </>
          )}
        </StepReveal>
      </div>
    </Stage>
  );
}
