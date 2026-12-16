import { useReducedMotionConfig } from "motion/react";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { appConfig } from "@/lib/generated/application-config";
import { BUSINESS_URL } from "@/lib/openbot-for-business";
import { BookingCalendar } from "./booking-calendar";
import PrismaticBurst from "./prism-burst";
import { useSetup } from "./setup-context";
import { Stage } from "./stage";
import { StepHeading, StepReveal } from "./step-content";
import type { StepProps } from "./step-props";

const PRODUCT = appConfig.brand.productName;
const BURST_COLORS = ["#A855F7", "#7C3AED", "#6366F1"];

type OfferState = "offer" | "calendar" | "booked" | "failed";

export function BusinessStep({ next, back }: StepProps) {
  const preview = useSetup()?.previewOnly;
  const reduceMotion = useReducedMotionConfig() ?? false;
  const [offer, setOffer] = React.useState<OfferState>("offer");
  const heading = React.useRef<HTMLHeadingElement>(null);
  const bookButton = React.useRef<HTMLButtonElement>(null);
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
    if (booking) heading.current?.focus();
    else if (returned.current) bookButton.current?.focus();
  }, [booking]);

  const panel = booking ? (
    <div className="mx-auto flex w-full min-w-0 flex-col gap-4">
      <h2 className="text-xl font-semibold" ref={heading} tabIndex={-1}>
        Book a demo
      </h2>
      {offer === "booked" ? (
        <p role="status">Your demo is booked.</p>
      ) : (
        <BookingCalendar
          onBooked={onBooked}
          onFailed={onFailed}
          place="onboarding"
        />
      )}
      <div className="flex flex-wrap justify-end gap-2">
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
          variant={offer === "booked" ? "default" : "ghost"}
        >
          {offer === "booked" ? "Continue" : "Not now"}
        </Button>
      </div>
    </div>
  ) : (
    <div
      className="absolute inset-0 grid place-items-center bg-sidebar"
      data-business-art=""
    >
      <PrismaticBurst
        animationType="rotate3d"
        centerFade={1}
        className="absolute inset-0 bg-sidebar"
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
      <span className="z-10 rounded-lg bg-background px-6 py-4 text-2xl font-semibold">
        {PRODUCT} for Business
      </span>
    </div>
  );

  return (
    <Stage panel={panel} panelKind={booking ? "booking" : "preview"}>
      <div className="flex flex-col gap-6" data-business-offer="">
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {PRODUCT} for Business
          </p>
          <StepHeading
            title={`Bring ${PRODUCT} to your organization`}
            lead="Give everyone a Bot and manage how they work."
          />
        </div>
        <StepReveal delay={0.12}>
          <ul className="list-disc space-y-2 pl-5 text-sm">
            <li>Run {PRODUCT} on your own servers.</li>
            <li>Use Bots in Slack and Microsoft Teams.</li>
            <li>Manage access and review audit logs.</li>
          </ul>
        </StepReveal>
        {!booking && (
          <>
            {offer === "failed" && (
              <p className="text-sm text-muted-foreground" role="status">
                Couldn't load the calendar. Book a call opens it in your
                browser.
              </p>
            )}
            <StepReveal className="flex flex-wrap gap-2" delay={0.24}>
              {back && (
                <Button onClick={back} variant="ghost">
                  Back
                </Button>
              )}
              <Button onClick={next} variant="ghost">
                Maybe later
              </Button>
              <Button
                disabled={preview}
                ref={bookButton}
                onClick={() => {
                  if (preview) return;
                  if (offer === "failed") {
                    window.open(BUSINESS_URL, "_blank", "noopener,noreferrer");
                    next();
                  } else {
                    setOffer("calendar");
                  }
                }}
              >
                {offer === "failed" ? "Book a call" : "Book a demo"}
              </Button>
            </StepReveal>
          </>
        )}
      </div>
    </Stage>
  );
}
