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

import { OpenBotLogo } from "@/components/edition/openbot-logo";
import { useRedesign } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { cn } from "@/lib/utils";
import { FirstVisitFrame } from "./first-visit";
import { type SetupIdentity, useSetup } from "./setup-context";
import { WorkspacePreview } from "./workspace-preview";

/**
 * Onboarding uses an inset preview and a form column with the product header above it. In the new
 * design (`useRedesign`) it is the first visit's frame instead (`FirstVisitFrame`): the same step,
 * with its booking calendar under it.
 */
export function Stage({
  children,
  panel,
  bookingPanel,
  previewBackdrop,
  identity,
  termsFirst,
}: {
  children: ReactNode;
  panel?: ReactNode;
  bookingPanel?: ReactNode;
  previewBackdrop?: ReactNode;
  /** In the new design's frame, what the step is typing over what is saved (About you). */
  identity?: SetupIdentity;
  /** In the new design's frame, the terms before a new person's setup: setup's first dash. */
  termsFirst?: boolean;
}) {
  const redesign = useRedesign();
  if (redesign)
    return (
      <>
        <DesktopDragStrip />
        <FirstVisitFrame identity={identity} termsFirst={termsFirst}>
          {children}
          {bookingPanel ? (
            <div className="fv-booking" data-booking-panel="">
              {bookingPanel}
            </div>
          ) : null}
        </FirstVisitFrame>
      </>
    );
  return (
    <TodayStage
      bookingPanel={bookingPanel}
      panel={panel}
      previewBackdrop={previewBackdrop}
    >
      {children}
    </TodayStage>
  );
}

function TodayStage({
  children,
  panel,
  bookingPanel,
  previewBackdrop,
}: {
  children: ReactNode;
  panel?: ReactNode;
  bookingPanel?: ReactNode;
  previewBackdrop?: ReactNode;
}) {
  const setup = useSetup();
  const progress = setup?.progress;
  const reduced = useReducedMotionConfig();
  const booking = Boolean(bookingPanel);
  const right =
    panel === undefined && setup ? (
      <WorkspacePreview
        backdrop={previewBackdrop}
        covered={booking}
        identity={setup.identity}
        rows={setup.rows}
      />
    ) : (
      panel
    );
  return (
    <div
      // The page's Sign out moves off the preview's corner while there is one (`PageSignOut`).
      {...(right ? { "data-onboarding-panel": "" } : {})}
      className={cn(
        "grid min-h-dvh w-full flex-1",
        right && "gap-3 lg:gap-4 lg:p-4 xl:p-5",
        right && "lg:grid-cols-[minmax(0,6fr)_minmax(0,7fr)]",
      )}
    >
      <DesktopDragStrip />
      <div
        className={cn(
          "flex min-w-0 flex-col px-6 pt-12 pb-8 sm:px-10",
          right &&
            "lg:px-9 lg:pt-5 xl:px-12 in-data-[desktop-titlebar=overlay]:pt-12",
          booking && "max-lg:pb-0",
        )}
      >
        {right && (
          <header className="flex items-center justify-between gap-4">
            <span className="flex min-w-0 items-center gap-2 text-sm font-semibold">
              <OpenBotLogo aria-hidden className="size-5 shrink-0" />
              <span className="truncate">{appConfig.brand.productName}</span>
            </span>
            {progress && (
              <div
                aria-label="Setup progress"
                aria-valuemax={progress.total}
                aria-valuemin={1}
                aria-valuenow={progress.position}
                className="flex shrink-0 gap-1"
                role="progressbar"
              >
                {Array.from({ length: progress.total }, (_, i) => i + 1).map(
                  (position) => (
                    <span
                      aria-hidden
                      className={cn(
                        "h-1 w-4 rounded-full sm:w-5",
                        position <= progress.position
                          ? "bg-foreground"
                          : "bg-muted",
                      )}
                      key={position}
                    />
                  ),
                )}
              </div>
            )}
          </header>
        )}
        {/* Keep the form at a readable measure while the preview takes the other pane. */}
        <div
          className={cn(
            "m-auto w-full py-10",
            right ? "max-w-md" : "max-w-lg",
            booking && "max-lg:py-4",
          )}
        >
          {children}
        </div>
      </div>
      {right && (
        <motion.div
          animate={{ opacity: 1, x: 0 }}
          aria-hidden={booking ? undefined : true}
          className={cn(
            "relative min-w-0 overflow-hidden rounded-lg",
            !booking && "hidden lg:block",
          )}
          inert={!booking}
          initial={
            reduced || (setup && setup.step !== "welcome")
              ? false
              : { opacity: 0, x: 12 }
          }
          transition={{
            delay: reduced ? 0 : 0.12,
            duration: reduced ? 0 : 0.45,
            ease: SETTLE_EASE,
          }}
        >
          {right}
          {/* The iframe scrolls on wide windows. On narrow windows its height follows the content. */}
          {bookingPanel && (
            <motion.div
              animate={{ opacity: 1 }}
              className="relative flex flex-col px-3 py-4 max-[22rem]:px-0 sm:px-4 lg:absolute lg:inset-0 lg:min-h-0 lg:p-6"
              data-booking-panel=""
              initial={reduced ? false : { opacity: 0 }}
              transition={{ duration: reduced ? 0 : 0.2, ease: SETTLE_EASE }}
            >
              {bookingPanel}
            </motion.div>
          )}
        </motion.div>
      )}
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
 * The terms screen fades out once consent has been saved.
 */
export const STEP_FADE_MS = 300;
export const STEP_LEAVING = {
  opacity: 0,
  y: -8,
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
