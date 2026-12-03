import { type ComponentProps, Fragment, useId } from "react";
import { type OrbLook, orbLook } from "@/lib/orb-look";
import type { Rgb } from "@/lib/orb-palette";
import { cn } from "@/lib/utils";

/** Larger than this, an orb draws its folds; at this size and under they would be a smudge. */
const FOLDS_OVER = 40;

/**
 * Where each mesh color sits, in % of the orb: the 3×3 grid it was read off. The middle one is the
 * ground, so it has no blob of its own.
 */
const GRID: readonly (readonly [number, number])[] = [
  [24, 24],
  [50, 20],
  [76, 24],
  [20, 50],
  [50, 50],
  [80, 50],
  [24, 76],
  [50, 80],
  [76, 76],
];
/** The blobs' order, bottom first: the sides, then the corners over them. */
const PAINT_ORDER = [1, 3, 5, 7, 0, 2, 6, 8];

/**
 * The designers' four folds, traced off their orbs (all eight share them): a hook that falls from
 * the top and turns right, the bright main fold stepping down through the middle, and two more under
 * it, the lowest casting the deepest shade. Each is a step in the silk: a sheen, brightest at the
 * fold's edge, fading up the layer above it, and a shade, darkest at the edge, fading down the layer
 * below. `up` closes the region above the fold, `fade` softens the top of the hook, `ridge` draws
 * the main fold's lit edge.
 */
const FOLDS: readonly {
  d: string;
  up?: string;
  fade?: boolean;
  sheen: number;
  shade: number;
  ridge?: number;
}[] = [
  {
    d: "M41 -4 C44 10, 52 30, 55.5 40 C57.5 46, 61 48.6, 68 48.6 C78 48.6, 90 47, 106 44",
    up: "L 112 -12 Z",
    fade: true,
    sheen: 0.17,
    shade: 0.07,
  },
  {
    d: "M4 10 C14 18, 28 32, 38 39.5 C44 43.5, 48 47, 51 54 C53.5 59.5, 58 63.8, 66 64.4 C76 65, 90 62, 106 58",
    sheen: 0.22,
    shade: 0.09,
    ridge: 0.34,
  },
  {
    d: "M-4 30 C8 37, 24 48, 33 55 C40 60.5, 43 69, 50 74.5 C55 78, 62 79.5, 70 78.5 C80 77.5, 92 72, 106 65",
    sheen: 0.18,
    shade: 0.08,
  },
  {
    d: "M-2 50 C8 64, 22 76, 32 81 C42 85.5, 52 87.5, 62 88 C70 88, 80 82, 106 68",
    sheen: 0.16,
    shade: 0.16,
  },
];

const rgb = ([r, g, b]: Rgb) => `rgb(${r},${g},${b})`;

/**
 * The drawing of a Bot's orb, filling its box: its colors as a soft mesh on a sphere, the
 * designers' folds turned by the Bot's own tilt, a shade at the foot, a shine at the top right, a
 * frosted rim and a faint edge, so it reads on a light page as on a dark one. SVG and gradients
 * only, in the Bot's colors, which are the same in light and in dark.
 *
 * The whole orb breathes while it is live (styles.css); its drawing itself never moves.
 */
export function BotOrbArt({
  look,
  size,
  className,
  ...svg
}: {
  look: OrbLook;
  /** Its size in px, which decides whether it has room for its folds. */
  size: number;
} & Omit<ComponentProps<"svg">, "children">) {
  // Ids are the document's, so each orb names its own gradients, clips and filters.
  const id = `orb${useId().replace(/[^\w-]/g, "")}`;
  const ref = (part: string) => `url(#${id}${part})`;
  const folds = size > FOLDS_OVER;
  const deep = rgb(look.deep);
  return (
    <svg
      aria-hidden="true"
      className={cn("block", className)}
      height="100%"
      viewBox="0 0 100 100"
      width="100%"
      {...svg}
    >
      <defs>
        {look.mesh.map((color, index) =>
          index === 4 ? null : (
            <radialGradient
              cx={GRID[index][0] / 100}
              cy={GRID[index][1] / 100}
              id={`${id}m${index}`}
              // biome-ignore lint/suspicious/noArrayIndexKey: the grid is fixed, nine places
              key={index}
              r="0.46"
            >
              <stop offset="0" stopColor={rgb(color)} />
              <stop offset="0.18" stopColor={rgb(color)} stopOpacity="0.92" />
              <stop offset="0.55" stopColor={rgb(color)} stopOpacity="0.38" />
              <stop offset="1" stopColor={rgb(color)} stopOpacity="0" />
            </radialGradient>
          ),
        )}
        <clipPath id={`${id}c`}>
          <circle cx="50" cy="50" r="50" />
        </clipPath>
        {folds ? (
          <>
            {FOLDS.map(({ d, up = "L 112 -12 L -12 -12 Z" }, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the folds are fixed, four of them
              <Fragment key={index}>
                <clipPath id={`${id}u${index}`}>
                  <path d={`${d} ${up}`} />
                </clipPath>
                <clipPath id={`${id}d${index}`}>
                  <path d={`${d} L 112 112 L -12 112 L -12 -12 Z`} />
                </clipPath>
              </Fragment>
            ))}
            <linearGradient id={`${id}tg`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0.08" stopColor="#fff" stopOpacity="0" />
              <stop offset="0.42" stopColor="#fff" />
            </linearGradient>
            <mask
              height="140"
              id={`${id}t`}
              maskUnits="userSpaceOnUse"
              width="140"
              x="-20"
              y="-20"
            >
              <rect fill={ref("tg")} height="140" width="140" x="-20" y="-20" />
            </mask>
            <linearGradient id={`${id}fg`} x1="0" x2="1">
              <stop offset="0.55" stopColor="#fff" />
              <stop offset="1" stopColor="#fff" stopOpacity="0.45" />
            </linearGradient>
            <mask id={`${id}f`}>
              <rect fill={ref("fg")} height="100" width="100" />
            </mask>
            <filter height="120%" id={`${id}b0`} width="120%" x="-10%" y="-10%">
              <feGaussianBlur stdDeviation="1.1" />
            </filter>
            <filter height="160%" id={`${id}b3`} width="160%" x="-30%" y="-30%">
              <feGaussianBlur stdDeviation="3" />
            </filter>
            <filter height="200%" id={`${id}b1`} width="140%" x="-20%" y="-50%">
              <feGaussianBlur stdDeviation="0.7" />
            </filter>
          </>
        ) : null}
        <radialGradient cx="0.76" cy="0.2" id={`${id}h`} r="0.36">
          <stop offset="0" stopColor="#fff" stopOpacity="0.45" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <radialGradient cx="0.55" cy="0.3" id={`${id}s`} r="0.76">
          <stop offset="0.66" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.2" />
        </radialGradient>
        <radialGradient cx="0.65" cy="0.35" id={`${id}r`} r="0.72">
          <stop offset="0.72" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.9" stopColor="#fff" stopOpacity="0.55" />
          <stop offset="1" stopColor="#fff" stopOpacity="0.95" />
        </radialGradient>
      </defs>
      <g clipPath={ref("c")}>
        <rect
          className="bot-orb-ground"
          fill={rgb(look.mesh[4])}
          height="100"
          width="100"
        />
        {PAINT_ORDER.map((index) => (
          <rect fill={ref(`m${index}`)} height="100" key={index} width="100" />
        ))}
        {folds ? (
          <g mask={ref("f")}>
            <g transform={`rotate(${look.tilt} 50 50)`}>
              <g className="bot-orb-folds" filter={ref("b0")}>
                {FOLDS.map(({ d, sheen, shade, ridge, fade }, index) => (
                  <g
                    // biome-ignore lint/suspicious/noArrayIndexKey: the folds are fixed, four of them
                    key={index}
                    mask={fade ? ref("t") : undefined}
                  >
                    <g clipPath={ref(`u${index}`)}>
                      <path
                        d={d}
                        fill="none"
                        filter={ref("b3")}
                        stroke="#fff"
                        strokeOpacity={sheen}
                        strokeWidth="14"
                      />
                    </g>
                    <g clipPath={ref(`d${index}`)}>
                      <path
                        d={d}
                        fill="none"
                        filter={ref("b3")}
                        stroke={deep}
                        strokeOpacity={shade * 3.2}
                        strokeWidth="10"
                      />
                    </g>
                    {ridge ? (
                      <path
                        d={d}
                        fill="none"
                        filter={ref("b1")}
                        stroke="#fff"
                        strokeOpacity={ridge}
                        strokeWidth="1.4"
                      />
                    ) : null}
                  </g>
                ))}
              </g>
            </g>
          </g>
        ) : null}
        <rect fill={ref("s")} height="100" width="100" />
        <rect fill={ref("h")} height="100" width="100" />
        <rect fill={ref("r")} height="100" width="100" />
      </g>
      {/* The edge: the frosted rim is near white, and on the light page it would melt into it. Just
          inside the box, which the svg clips to, so the orb draws nothing past it. */}
      <circle
        cx="50"
        cy="50"
        fill="none"
        r="49.5"
        stroke="#000"
        strokeOpacity="0.1"
        strokeWidth="1"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/**
 * A Bot drawn as its orb, in the colors its seed picks (`orbLook`), so renaming a Bot keeps its
 * color. One drawing at every size, so a Bot is the same in the sidebar, at the top of its page and
 * at the top of a conversation; over 40px it has room for its folds.
 *
 * Still at rest and while it waits on someone (the next move is theirs, not the Bot's). While the
 * Bot works it is live: it breathes (`.bot-orb[data-variant="live"]` in styles.css). Nothing moves
 * under reduced motion.
 */
export function BotOrb({
  seed,
  name,
  size = 32,
  state = "idle",
}: {
  seed: string;
  name: string;
  size?: number;
  state?: "idle" | "working" | "waiting";
}) {
  const look = orbLook(seed);
  return (
    <span
      aria-label={name}
      className="bot-orb inline-block shrink-0 rounded-full"
      data-palette={look.name}
      data-state={state}
      data-variant={state === "working" ? "live" : "static"}
      role="img"
      style={{ height: size, width: size }}
    >
      <BotOrbArt look={look} size={size} />
    </span>
  );
}
