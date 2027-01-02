import { useRouterState } from "@tanstack/react-router";
import { motion, useReducedMotionConfig } from "motion/react";
import { useState } from "react";
import { FrameSkeleton } from "@/components/layout/app-frame-skeleton";
import { useRedesign } from "@/lib/deployment/queries";
import type { FirstTaskState } from "@/lib/onboarding/first-task";
import { CONVERSATIONS } from "@/lib/sections";

/** How long the app takes to come up through onboarding's placeholder of it. */
const ARRIVAL_S = 1;

/**
 * FROM ONBOARDING'S PLACEHOLDER TO THE APP, AS ONE FADE. Onboarding's first task is drawn inside a
 * still placeholder of the app's frame (`FrameSkeleton`). When it is sent the app opens for real,
 * and this draws the same placeholder over it, then fades it away over a second, so the real
 * sidebar and conversation come up through it rather than cutting in.
 *
 * Only on the visit onboarding hands its first task to (router state, read once on arrival: home
 * drops the state as it sends the task). Never in the way: nothing under it waits for it, and a
 * press goes straight through. With "reduce motion" there is nothing to fade.
 */
export function FirstTaskArrival() {
  const reduce = useReducedMotionConfig() ?? false;
  /*
   * Not in the new design: its first task is the first visit's card, which fades as every step
   * does, and never drew the app's frame, so there is no placeholder of it to fade from.
   */
  const redesign = useRedesign();
  const handed: unknown = useRouterState({
    select: (state) => (state.location.state as FirstTaskState).firstTask,
  });
  const [showing, setShowing] = useState(
    () =>
      !reduce &&
      !redesign &&
      typeof handed === "string" &&
      handed.trim() !== "",
  );
  if (!showing) return null;
  return (
    <motion.div
      animate={{ opacity: 0 }}
      aria-hidden
      className="pointer-events-none fixed inset-0 z-50 bg-background"
      initial={{ opacity: 1 }}
      onAnimationComplete={() => setShowing(false)}
      transition={{ duration: ARRIVAL_S, ease: "easeInOut" }}
    >
      <FrameSkeleton
        busy={false}
        className="[&_[data-slot=skeleton]]:animate-none"
        section={CONVERSATIONS}
      />
    </motion.div>
  );
}
