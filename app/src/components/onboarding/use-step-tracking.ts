import * as React from "react";
import { trackOnboarding } from "@/lib/onboarding/telemetry";
import type { OnboardingFacts, StepId } from "@/lib/onboarding/steps";

/** How the person left a step: its Continue (or Skip), its Back, the browser's own buttons, or out of onboarding. */
export type LeaveWay = "continue" | "back" | "browser" | "finish";

/**
 * EVERY STEP, SHOWN AND LEFT. `onboarding_<step>_shown` when a step comes on screen, with where it
 * sits (`position` of `total`) and who is onboarding (`edition`, `role`, `returning` for somebody
 * who finished before and is here only to connect an AI); `onboarding_<step>_left` when it goes,
 * with how (`way`) and how long it was on screen (`seconds_on_step`). A step shown and never left is
 * somebody who closed the page there: PostHog reads that as the drop-off, so nothing is sent for it.
 *
 * The step says how it is being left through the setter this returns, just before it moves; a step
 * that changes with nothing set was left with the browser's back or forward.
 */
export function useStepTracking({
  current,
  progress,
  facts,
  returning,
}: {
  current: StepId;
  progress: { position: number; total: number } | undefined;
  facts: OnboardingFacts;
  returning: boolean;
}): (way: LeaveWay | null) => void {
  const way = React.useRef<LeaveWay | null>(null);
  // Read when the step is shown, never a reason to report it again.
  const shown = React.useRef({ progress, facts, returning });
  shown.current = { progress, facts, returning };

  React.useEffect(() => {
    const at = Date.now();
    const { progress: place, facts: who, returning: back } = shown.current;
    void trackOnboarding(current, "shown", {
      ...(place ? { position: place.position, total: place.total } : {}),
      edition: who.edition,
      role: who.role,
      inDesktop: who.inDesktop,
      returning: back,
    });
    return () => {
      void trackOnboarding(current, "left", {
        way: way.current ?? "browser",
        // A day at most, as the spec bounds it: a tab left open overnight still counts.
        secondsOnStep: Math.min(Math.round((Date.now() - at) / 1000), 86_400),
      });
      way.current = null;
    };
  }, [current]);

  return React.useCallback((next: LeaveWay | null) => {
    way.current = next;
  }, []);
}
