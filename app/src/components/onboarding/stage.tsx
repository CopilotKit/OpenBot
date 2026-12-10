import { useReducedMotionConfig } from "motion/react";
import { type ReactNode, useCallback, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * The full screen every onboarding step sits on: one column in the middle, `max-w-lg` for the
 * words and wider for the apps grid. A step taller than the screen scrolls from the top.
 */
export function Stage({
  children,
  wide = false,
}: {
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="grid min-h-dvh w-full overflow-y-auto px-4 py-10 sm:px-6">
      <div
        className={cn(
          "mx-auto my-auto w-full",
          wide ? "max-w-3xl" : "max-w-lg",
        )}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * The parts of a step, coming in one after another: part `i` shows once the parts before it have
 * each called `next`. With "reduce motion" every part shows at once.
 */
export function useSequence(count: number): {
  shown: (index: number) => boolean;
  next: () => void;
} {
  const reduce = useReducedMotionConfig() ?? false;
  const [reached, setReached] = useState(0);
  const next = useCallback(
    () => setReached((at) => Math.min(at + 1, count - 1)),
    [count],
  );
  const shown = useCallback(
    (index: number) => reduce || index <= reached,
    [reduce, reached],
  );
  return { shown, next };
}
