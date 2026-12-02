import { type MotionValue, motion, useTransform } from "motion/react";
import { type ReactNode, useId } from "react";
import { BotOrbArt } from "@/components/agents/bot-orb";
import { ORB_MESH, type OrbLook, type OrbName } from "@/lib/orb-look";
import { cn } from "@/lib/utils";

/*
 * The parts onboarding's reels are drawn with, each as the designers drew it (Figma, "animation for
 * claude") and in the scheme's tokens, so a reel follows light and dark, a skin and a customer's
 * theme. Sizes and places are the design frame's, in px of the 856×876 stage the reel scales as a
 * whole (reel.tsx); the look is the app's: its type scale, corners and shadow steps.
 */

/** A card in a reel: what floats over the pane, as the app draws a card that floats. */
export const REEL_CARD = "rounded-xl bg-card shadow-lg";

/** A placeholder bar of a drawn page: the ink, faint. */
export const PLACEHOLDER = "bg-muted-foreground/15";

/** A Bot's orb in one of the designers' eight colors, or in a look of its own, standing still. */
export function ReelOrb({
  name,
  look,
  size,
  className,
}: {
  name: OrbName;
  /** Colors of the reel's own, in place of the name's. */
  look?: OrbLook;
  size: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn("block shrink-0 rounded-full", className)}
      style={{ height: size, width: size }}
    >
      <BotOrbArt
        look={look ?? { name, ...ORB_MESH[name], tilt: 0 }}
        size={size}
      />
    </span>
  );
}

/**
 * OpenBot's orb as the designers' videos play it: turning clockwise from `start` degrees at the
 * clock's second 0, so its colors swirl round. `degrees` is how fast, a second, or, for an orb that
 * doesn't keep one speed, how far it has turned past `start` at a second.
 */
export function TurningOrb({
  clock,
  degrees,
  start,
  className,
  ...orb
}: {
  clock: MotionValue<number>;
  degrees: number | ((second: number) => number);
  start: number;
  name: OrbName;
  look?: OrbLook;
  size: number;
  className?: string;
}) {
  const rotate = useTransform(
    clock,
    (second) =>
      start +
      (typeof degrees === "number" ? degrees * second : degrees(second)),
  );
  return (
    <motion.span
      className={cn("block rounded-full", className)}
      style={{ height: orb.size, rotate, width: orb.size }}
    >
      <ReelOrb {...orb} />
    </motion.span>
  );
}

/*
 * A chip's two tones, as the designers' video has them: "in progress", what a Bot is doing, and
 * "success", what it has done or a Bot at work. Neither is a color of the scheme: the video's blue
 * and mint are lighter and brighter than `chart-1` and `success`. Measured against the video over
 * its own backdrops, the nearest the tokens come is the first chart color at a fifth and the third,
 * the scheme's mint, at 15%.
 */
export const CHIP_TONE = {
  progress: "bg-chart-1/20",
  success: "bg-chart-3/15",
} as const;

/** A word or two about what is happening, as a Bot's progress is shown. */
export function Chip({
  children,
  orb,
  tone,
  className,
}: {
  children: ReactNode;
  /** Led by a small orb: a Bot at work. */
  orb?: OrbName;
  tone: keyof typeof CHIP_TONE;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "text-xs inline-flex h-8 items-center gap-1.5 rounded-full whitespace-nowrap text-foreground",
        orb ? "ps-1.25 pe-3" : "px-3",
        CHIP_TONE[tone],
        className,
      )}
    >
      {orb ? <ReelOrb name={orb} size={22} /> : null}
      {children}
    </span>
  );
}

/**
 * The pointer the designers worked the scenes with: the system's arrow, in the page's ink with an
 * edge of the page around it, so it reads on a card in light and in dark. `x` and `y` place its
 * 32px box, whose tip is 9px in and 4px down.
 */
export function Pointer({
  x,
  y,
  opacity,
  scale,
}: {
  x: MotionValue<number>;
  y: MotionValue<number>;
  opacity: MotionValue<number>;
  scale?: MotionValue<number>;
}) {
  return (
    <motion.svg
      aria-hidden="true"
      className="absolute top-0 left-0 z-10 size-8 overflow-visible"
      style={{ x, y, opacity, scale, originX: "29%", originY: "13%" }}
      viewBox="0 0 32 32"
    >
      <g transform="translate(6.93 2.93)">
        <path
          className="fill-background"
          d="M14.2974 21.1061C14.5313 21.6673 14.3066 23.7929 13.0667 24.2856C11.8268 24.7783 10.2426 24.2856 10.2426 24.2856L7.36806 18.5365L2.4 23.5046V1.06667L17.619 16.2856H11.9487C12.227 16.8192 14.0003 20.3931 14.2974 21.1061Z"
        />
        <path
          className="fill-foreground"
          clipRule="evenodd"
          d="M3.73333 4.28562V20.2856L7.73333 16.2856L11.0667 22.9523C11.0667 22.9523 11.9684 23.24 12.4 22.9523C12.8316 22.6646 13.2609 22.0851 13.0667 21.619C12.1498 19.4184 9.73333 14.9523 9.73333 14.9523H14.4L3.73333 4.28562Z"
          fillRule="evenodd"
        />
      </g>
    </motion.svg>
  );
}

/**
 * A window's three buttons. The design's close, minimise and zoom colors are not the scheme's; the
 * nearest are its failure, warning and success colors.
 */
export function WindowLights({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("absolute flex gap-0.75", className)}
    >
      <span className="size-2 rounded-full bg-destructive/80" />
      <span className="size-2 rounded-full bg-warning/70" />
      <span className="size-2 rounded-full bg-success/80" />
    </span>
  );
}

/**
 * A folder as the system draws one: its back with the tab, a front over it a shade lighter, lit
 * from above. In one ink (`className` sets the text color), over the card, so a black folder is a
 * white one in dark.
 */
export function Folder({ className }: { className?: string }) {
  const id = `folder${useId().replace(/[^\w-]/g, "")}`;
  return (
    <svg
      aria-hidden="true"
      className={cn("block overflow-visible", className)}
      height="38.57"
      viewBox="0 0 45.9 38.57"
      width="45.9"
    >
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.62" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0.82" />
        </linearGradient>
      </defs>
      <path
        d="M5.625 38.574H40.273C42.242 38.574 43.227 38.574 43.979 38.191C44.64 37.854 45.178 37.316 45.515 36.655C45.898 35.903 45.898 34.918 45.898 32.949V9.238C45.898 7.269 45.898 6.285 45.515 5.533C45.178 4.871 44.64 4.334 43.979 3.996C43.227 3.613 42.242 3.613 40.273 3.613H21.265C20.215 3.613 18.872 3.516 17.554 2.515C16.235 1.514 17.358 2.368 15.967 1.294C14.575 0.22 13.866 0 12.647 0H5.625C3.656 0 2.672 0 1.92 0.383C1.258 0.72 0.72 1.258 0.383 1.92C0 2.672 0 3.656 0 5.625V32.949C0 34.918 0 35.903 0.383 36.655C0.72 37.316 1.258 37.854 1.92 38.191C2.672 38.574 3.656 38.574 5.625 38.574Z"
        fill="currentColor"
        fillOpacity="0.92"
      />
      <rect
        className="fill-card"
        height="32.03"
        rx="3.52"
        width="45.9"
        y="6.55"
      />
      <rect
        fill={`url(#${id})`}
        height="32.03"
        rx="3.52"
        width="45.9"
        y="6.55"
      />
    </svg>
  );
}

/**
 * The designers' background: three soft spots, faint, behind whatever the pane shows. Their grey
 * lavender is not a color of the scheme; it is drawn as its lavender (`ring`, which also marks the
 * empty pattern) and its muted ink, each at half the strength. Placed from the pane's bottom left, as
 * the design anchors them, so a taller pane keeps them at its foot.
 */
export function Spots({ className }: { className?: string }) {
  const id = `spots${useId().replace(/[^\w-]/g, "")}`;
  return (
    <svg
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 size-full",
        className,
      )}
      data-onboarding-spots=""
    >
      <defs>
        <filter
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="1079.03"
          id={`${id}back`}
          width="1114.3"
          x="579.25"
          y="0"
        >
          <feGaussianBlur stdDeviation="130.1" />
        </filter>
        <filter
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="743"
          id={`${id}center`}
          width="830"
          x="721.45"
          y="1061.19"
        >
          <feGaussianBlur stdDeviation="100" />
        </filter>
        <filter
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="1166.89"
          id={`${id}front`}
          width="1180.89"
          x="0"
          y="503.75"
        >
          <feGaussianBlur stdDeviation="126.72" />
        </filter>
      </defs>
      <svg aria-hidden="true" overflow="visible" y="100%">
        <g
          className="text-ring"
          opacity="0.075"
          transform="translate(-467.9 -1348.2)"
        >
          <ellipse
            cx="1136.4"
            cy="539.51"
            fill="currentColor"
            fillOpacity="0.9"
            filter={`url(#${id}back)`}
            rx="296.96"
            ry="279.32"
          />
          <ellipse
            cx="1136.45"
            cy="1432.69"
            fill="currentColor"
            filter={`url(#${id}center)`}
            rx="215"
            ry="171.5"
          />
          <ellipse
            cx="590.45"
            cy="1087.19"
            fill="currentColor"
            fillOpacity="0.8"
            filter={`url(#${id}front)`}
            rx="337"
            ry="330"
          />
        </g>
        <g
          className="text-muted-foreground"
          opacity="0.065"
          transform="translate(-467.9 -1348.2)"
        >
          <ellipse
            cx="1136.4"
            cy="539.51"
            fill="currentColor"
            fillOpacity="0.9"
            filter={`url(#${id}back)`}
            rx="296.96"
            ry="279.32"
          />
          <ellipse
            cx="1136.45"
            cy="1432.69"
            fill="currentColor"
            filter={`url(#${id}center)`}
            rx="215"
            ry="171.5"
          />
          <ellipse
            cx="590.45"
            cy="1087.19"
            fill="currentColor"
            fillOpacity="0.8"
            filter={`url(#${id}front)`}
            rx="337"
            ry="330"
          />
        </g>
      </svg>
    </svg>
  );
}
