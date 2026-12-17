import * as React from "react";
import {
  closeOnboardingAttempt,
  currentOnboardingAttempt,
} from "@/lib/onboarding/attempt";
import {
  type OnboardingStep,
  type OnboardingStepProperties,
  trackOnboarding,
} from "@/lib/onboarding/telemetry";

export type LeaveWay = "continue" | "back" | "browser" | "finish";

/** Track a step while it is on screen. Closing the tab leaves its shown event unmatched. */
export function useStepTracking(
  current: OnboardingStep | null,
  properties: OnboardingStepProperties,
  closeOnContinue = false,
): (way: LeaveWay | null) => void {
  const way = React.useRef<LeaveWay | null>(null);
  const shown = React.useRef({ properties, closeOnContinue });
  shown.current = { properties, closeOnContinue };

  React.useEffect(() => {
    if (!current) return;
    const at = Date.now();
    const attempt = currentOnboardingAttempt();
    const snapshot = shown.current;
    let reported = false;
    let left = false;
    // Strict Mode replays setup and cleanup synchronously on mount.
    queueMicrotask(() => {
      if (left) return;
      reported = true;
      void trackOnboarding(
        current,
        "shown",
        snapshot.properties,
        undefined,
        attempt,
      );
    });
    return () => {
      left = true;
      if (!reported) return;
      const by = way.current ?? "browser";
      way.current = null;
      void trackOnboarding(
        current,
        "left",
        {
          way: by,
          secondsOnStep: Math.min(Math.round((Date.now() - at) / 1000), 86_400),
        },
        undefined,
        attempt,
      );
      if (
        attempt &&
        (by === "finish" || (snapshot.closeOnContinue && by === "continue"))
      )
        closeOnboardingAttempt(attempt);
    };
  }, [current]);

  return React.useCallback((next: LeaveWay | null) => {
    way.current = next;
  }, []);
}
