import {
  MotionConfig,
  MotionConfigContext,
  motion,
  useReducedMotionConfig,
} from "motion/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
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
      {/*
       * OpenBot Desktop on macOS draws its title bar over the page and marks this strip as where a
       * press moves the window (`OVERLAY_TITLE_BAR_PAGE` in desktop/src-tauri/src/main.rs). Empty,
       * and drawn only under that title bar, so it never covers anything to press.
       */}
      <div
        aria-hidden
        className="fixed inset-x-0 top-0 z-10 hidden h-10 in-data-[desktop-titlebar=overlay]:block"
        data-desktop-drag=""
      />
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

/** Whether the parts inside may play their way in yet. Outside any `Part`, they may. */
const Playing = createContext(true);

/** True once the part this is in has had its turn (`Part`), or when it is in none. */
export function usePlaying(): boolean {
  return useContext(Playing);
}

/**
 * ON THE PAGE FROM THE START, IN ITS TURN. A part of a step is drawn from the first frame, so the
 * column is its full height at once and nothing already there moves when it comes in. Until its
 * turn it is invisible, can't be pressed or reached with Tab (`inert`), and is not read; its words
 * and cards wait (`usePlaying`), then play in when `shown` turns true.
 */
export function Part({
  shown,
  children,
}: {
  shown: boolean;
  children: ReactNode;
}) {
  return (
    <div
      aria-hidden={shown ? undefined : true}
      className="contents"
      inert={!shown}
      style={shown ? undefined : { visibility: "hidden" }}
    >
      <Playing.Provider value={shown}>{children}</Playing.Provider>
    </div>
  );
}

/**
 * A part of a step that is not words (a card, a list, the buttons): it fades and rises in, then
 * calls `onShown`, so the part after it can come in. In a `Part`, it waits for its turn. With
 * "reduce motion" it is there at once.
 */
export function Reveal({
  children,
  onShown,
  className,
}: {
  children: ReactNode;
  onShown?: () => void;
  className?: string;
}) {
  const reduce = useReducedMotionConfig() ?? false;
  const playing = usePlaying();
  const shown = useRef(onShown);
  shown.current = onShown;
  useEffect(() => {
    if (!playing) return;
    if (reduce) {
      shown.current?.();
      return;
    }
    const timer = setTimeout(() => shown.current?.(), REVEAL_MS);
    return () => clearTimeout(timer);
  }, [reduce, playing]);
  return (
    <motion.div
      animate={playing ? { opacity: 1, y: 0 } : { opacity: 0, y: 12 }}
      className={className}
      initial={reduce ? false : { opacity: 0, y: 12 }}
      transition={{ duration: reduce ? 0 : REVEAL_MS / 1000, ease: "easeOut" }}
    >
      {children}
    </motion.div>
  );
}

const REVEAL_MS = 400;

/**
 * How long a screen of onboarding takes to fade out before the next comes in, and the next to
 * come in: a step, and the terms before the first step.
 */
export const STEP_FADE_MS = 300;

/**
 * THE SYSTEM'S REDUCE MOTION, FOR EVERY ONBOARDING PAGE. Motion ignores it unless told to
 * (`reducedMotion` is "never" by default), so the onboarding and terms pages follow it here: the
 * words come in at once and nothing waits. A choice made above, as tests make with "always", stands.
 */
export function FollowSystemMotion({ children }: { children: ReactNode }) {
  const { reducedMotion } = useContext(MotionConfigContext);
  return (
    <MotionConfig
      reducedMotion={reducedMotion === "never" ? "user" : reducedMotion}
    >
      {children}
    </MotionConfig>
  );
}
