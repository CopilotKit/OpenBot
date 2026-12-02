import {
  MotionConfigContext,
  type MotionValue,
  useAnimationFrame,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useTransform,
} from "motion/react";
import {
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import { Spots } from "./reel-parts";

/*
 * Onboarding's pictures: what OpenBot does, as scenes that play in turn, drawn in code to the
 * designers' videos second for second (Figma, "animation for claude").
 *
 * ANIMATED IN CODE, NOT IN VIDEO (docs/design-system.md, "Animate in code"). Every part is drawn with
 * the scheme's tokens, so a reel follows light and dark, a skin and a customer's theme.
 *
 * ONE STAGE. A reel is drawn in the designers' frame, 856×876 px, the right-hand pane at 1440×900,
 * and scaled as a whole to fit a smaller pane, so every part keeps its place in the frame. It is
 * never drawn larger than the frame: a wider pane centres it in the spots.
 *
 * ONE CLOCK. Each part reads where it is from the reel's clock, in seconds along the loop: when it
 * fades in, where the pointer is, how much of the request is typed. The clock drives the drawing
 * without rendering React. It moves only on the frames the browser draws, at most 40ms a frame, so a
 * hidden tab, which draws none, finds the reel where it left it. With reduced motion it stands
 * still on one moment of the loop.
 *
 * A PICTURE, AND SAID TO BE ONE. Nothing in it can be clicked, typed in or tabbed to (`inert`), and a
 * screen reader hears what the scene on screen shows. The caption under it says it in words, and the
 * dots say which scene is on.
 */

/** The designers' frame, in px. */
export const STAGE = { width: 856, height: 876 } as const;

export type ReelScene = {
  id: string;
  /** Said under the picture while the scene plays. */
  caption: string;
  /** What the scene shows, read in place of the picture. */
  label: string;
  /** Where the scene starts on the reel's clock, in seconds. */
  from: number;
};

/** A value along the clock: `[second, value]` pairs, in order, moving between them and holding beyond. */
export type Track = Array<[second: number, value: number]>;

export function useTrack(
  clock: MotionValue<number>,
  points: Track,
  ease?: (progress: number) => number,
) {
  return useTransform(
    clock,
    points.map(([second]) => second),
    points.map(([, value]) => value),
    ease ? { ease } : undefined,
  );
}

/** Eased in: slow from the start, as something sets off. */
export const easeIn = (progress: number) => progress * progress;
/** Eased out: quick from the start, settling, as something arrives. */
export const easeOut = (progress: number) => 1 - (1 - progress) ** 2;
/** Eased in and out, as something moves from one place to another. */
export const easeInOut = (progress: number) =>
  progress < 0.5 ? 2 * progress ** 2 : 1 - (-2 * progress + 2) ** 2 / 2;

/**
 * The reel's clock: seconds along its loop of `loop` seconds, `still` with reduced motion. `skip`
 * leaves out a stretch of the loop, a scene that doesn't apply, which the clock jumps over.
 */
export function useReelClock({
  loop,
  still,
  skip,
}: {
  loop: number;
  still: number;
  skip?: readonly [from: number, to: number];
}) {
  // The person's setting, or a `MotionConfig` that always reduces motion around the reel.
  const always = useContext(MotionConfigContext).reducedMotion === "always";
  const reduced = useReducedMotion() === true || always;
  const gap = skip ? skip[1] - skip[0] : 0;
  const playhead = useMotionValue(0);
  useAnimationFrame((_, delta) => {
    if (reduced) return;
    playhead.set((playhead.get() + delta / 1000) % (loop - gap));
  });
  const running = useTransform(playhead, (second) =>
    skip && second >= skip[0] ? second + gap : second,
  );
  const held = useMotionValue(still);
  return reduced ? held : running;
}

/** The scene on at a second of the clock: the last one started. */
function sceneAt(scenes: ReelScene[], second: number) {
  const at = scenes.findLastIndex((scene) => scene.from <= second);
  return scenes[Math.max(at, 0)] as ReelScene;
}

/**
 * The scale that fits the stage in its box, kept as the box changes size: smaller in a smaller box,
 * never larger than the designers' frame, so a wide window keeps the video's proportions.
 */
function useFit() {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const fit = () => {
      const { width, height } = box.getBoundingClientRect();
      if (width > 0 && height > 0)
        setScale(Math.min(width / STAGE.width, height / STAGE.height, 1));
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return { ref, scale };
}

/**
 * A reel: its stage filling the pane, with the dots and the caption over its foot. `scenes` are in
 * the order the clock plays them; a scene can come twice (the loop ends on its first scene coming
 * back), and has one dot however often it comes. `skip` names a scene left out, which has no dot.
 */
export function Reel({
  kind,
  intro = false,
  scenes,
  skip = [],
  clock,
  children,
}: {
  /** Which step's picture this is, as `data-demo`. */
  kind: string;
  /** The welcome step's reel, which the frame and its tests know as `data-intro-reel`. */
  intro?: boolean;
  scenes: ReelScene[];
  skip?: string[];
  clock: MotionValue<number>;
  children: ReactNode;
}) {
  const dots = [
    ...new Set(
      scenes.map((scene) => scene.id).filter((id) => !skip.includes(id)),
    ),
  ];
  const [scene, setScene] = useState(() => sceneAt(scenes, clock.get()));
  useMotionValueEvent(clock, "change", (second) => {
    const next = sceneAt(scenes, second);
    setScene((current) => (current.id === next.id ? current : next));
  });
  const { ref, scale } = useFit();

  return (
    // The pane's whole height from `lg`; a card of the frame's shape in one column, on a phone.
    <div
      className="relative flex aspect-[856/876] w-full flex-col items-center justify-end overflow-hidden rounded-xl px-8 pb-6 lg:absolute lg:inset-0 lg:aspect-auto lg:rounded-none lg:pb-19"
      data-demo={kind}
      data-intro-reel={intro ? "" : undefined}
      data-onboarding-reel=""
      data-scene={scene.id}
    >
      <div
        aria-label={scene.label}
        className="absolute inset-0"
        ref={ref}
        role="img"
      >
        {/* The frame draws the spots behind the pane from `lg`; on a phone the card has its own. */}
        <Spots className="lg:hidden" />
        <div
          className="pointer-events-none absolute top-1/2 left-1/2 select-none"
          data-reel-stage=""
          inert
          style={{
            height: STAGE.height,
            transform: `translate(-50%, -50%) scale(${scale})`,
            width: STAGE.width,
          }}
        >
          {children}
        </div>
      </div>
      {dots.length > 1 ? (
        <div aria-hidden="true" className="relative flex items-center gap-1">
          {dots.map((id) => (
            <span
              className={cn(
                "h-1.5 rounded-full transition-all duration-300 motion-reduce:transition-none",
                id === scene.id
                  ? "w-6 bg-foreground"
                  : "w-1.5 bg-muted-foreground/50",
              )}
              data-slide-dot={id}
              key={id}
            />
          ))}
        </div>
      ) : null}
      {/* Figma's "Onboarding_it2": the caption in the ink at 16px, 12px under the dots. */}
      <p className="text-base relative mt-3 max-w-2xl text-center text-pretty text-foreground">
        {scene.caption}
      </p>
    </div>
  );
}
