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

import { useSetup } from "./setup-context";
import { WorkspacePreview } from "./workspace-preview";

/** The centered onboarding form, with room for a second column on wide windows. */
export function Stage({
  children,
  panel,
  panelKind = "preview",
}: {
  children: ReactNode;
  panel?: ReactNode;
  panelKind?: "preview" | "booking";
}) {
  const setup = useSetup();
  const progress = setup?.progress;
  const right =
    panel === undefined && setup ? (
      <WorkspacePreview identity={setup.identity} rows={setup.rows} />
    ) : (
      panel
    );
  const booking = panelKind === "booking";
  return (
    <div
      className={
        right ? "grid min-h-dvh w-full lg:grid-cols-2" : "grid min-h-dvh w-full"
      }
    >
      <DesktopDragStrip />
      <div
        className={
          booking ? "hidden px-6 py-16 lg:grid" : "grid px-4 py-16 sm:px-6"
        }
      >
        <div className="mx-auto my-auto w-full max-w-lg">
          {progress && (
            <div
              aria-label="Setup progress"
              aria-valuemax={progress.total}
              aria-valuemin={1}
              aria-valuenow={progress.position}
              className="mb-6 flex gap-1"
              role="progressbar"
            >
              {Array.from({ length: progress.total }, (_, i) => i + 1).map(
                (position) => (
                  <span
                    aria-hidden
                    className={
                      position <= progress.position
                        ? "h-1 w-6 rounded-full bg-foreground"
                        : "h-1 w-6 rounded-full bg-muted"
                    }
                    key={position}
                  />
                ),
              )}
            </div>
          )}
          {children}
        </div>
      </div>
      {right &&
        (booking ? (
          <div className="grid min-w-0 items-center bg-background px-4 py-16 sm:px-6 lg:bg-muted">
            {right}
          </div>
        ) : (
          <div
            aria-hidden
            className="relative hidden min-w-0 overflow-hidden lg:block"
            inert
          >
            {right}
          </div>
        ))}
    </div>
  );
}

/**
 * OpenBot Desktop on macOS draws its title bar over the page and marks this strip as where a press
 * moves the window (`OVERLAY_TITLE_BAR_PAGE` in desktop/src-tauri/src/main.rs). Empty, and drawn
 * only under that title bar, so it never covers anything to press. Every onboarding screen has
 * one: `Stage` draws it, and a screen drawn without a stage (the first task) draws its own.
 */
export function DesktopDragStrip() {
  return (
    <div
      aria-hidden
      className="fixed inset-x-0 top-0 z-10 hidden h-10 in-data-[desktop-titlebar=overlay]:block"
      data-desktop-drag=""
    />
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
 * A part of a step that is not words (a card, a list, the buttons): it rises 20px out of a 12px
 * blur as a word does, and `after` ms in (700 unless said) calls `onShown`, so the part after it
 * comes in while it still settles, as in the prototype. In a `Part`, it waits for its turn. With
 * "reduce motion" it is there at once.
 */
export function Reveal({
  children,
  onShown,
  after = REVEAL_NEXT_MS,
  className,
}: {
  children: ReactNode;
  onShown?: () => void;
  after?: number;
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
    const timer = setTimeout(() => shown.current?.(), after);
    return () => clearTimeout(timer);
  }, [reduce, playing, after]);
  return (
    <motion.div
      animate={playing ? REVEAL_IN : REVEAL_OUT}
      className={className}
      initial={reduce ? false : REVEAL_OUT}
      transition={
        reduce
          ? { duration: 0 }
          : {
              opacity: { duration: 0.9, ease: "easeOut" },
              y: { duration: 1.2, ease: SETTLE_EASE },
              filter: { duration: 1, ease: "easeOut" },
            }
      }
    >
      {children}
    </motion.div>
  );
}

/** The rise's ease, the prototype's: fast out, long settle. */
export const SETTLE_EASE = [0.2, 0.8, 0.2, 1] as const;

const REVEAL_OUT = { opacity: 0, y: 20, filter: "blur(12px)" };
const REVEAL_IN = { opacity: 1, y: 0, filter: "blur(0px)" };
const REVEAL_NEXT_MS = 700;

/**
 * A screen of onboarding (a step, and the terms before the first step) leaves in 0.3s, rising 8px
 * into a 4px blur, and the next comes in over 0.5s from 12px below: the prototype's.
 */
export const STEP_FADE_MS = 300;
export const STEP_ENTER_S = 0.5;
export const STEP_LEAVING = {
  opacity: 0,
  y: -8,
  scale: 0.985,
  filter: "blur(4px)",
};
export const STEP_COMING = {
  opacity: 0,
  y: 12,
  scale: 0.985,
  filter: "blur(4px)",
};
export const STEP_HERE = { opacity: 1, y: 0, scale: 1, filter: "blur(0px)" };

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
