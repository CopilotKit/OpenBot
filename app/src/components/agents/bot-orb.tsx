import { type ComponentProps, type CSSProperties, useId } from "react";
import silk24 from "@/assets/orb-silk/24.webp";
import silk32 from "@/assets/orb-silk/32.webp";
import silk48 from "@/assets/orb-silk/48.webp";
import silk64 from "@/assets/orb-silk/64.webp";
import silk96 from "@/assets/orb-silk/96.webp";
import silk128 from "@/assets/orb-silk/128.webp";
import silk192 from "@/assets/orb-silk/192.webp";
import silk256 from "@/assets/orb-silk/256.webp";
import { type OrbLook, orbLook } from "@/lib/orb-look";
import type { Rgb } from "@/lib/orb-palette";
import { cn } from "@/lib/utils";

/*
 * The designers' orb, layer for layer (Figma, OpenBot Redesign: "Orb / Core" and "Orb / Glow", the
 * Bot Avatar component). Each is a radial gradient whose place Figma gives as a transform from the
 * layer's box to the gradient's own square, where the gradient fills the circle at its middle; SVG
 * wants the other way round, so each is inverted below. The numbers are Figma's own, so the orb sits
 * exactly as drawn.
 */
type FigmaTransform = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
];

/** A Figma gradient transform as an SVG `gradientTransform` in the layer's box. */
function gradientTransform([[a, b, c], [d, e, f]]: FigmaTransform): string {
  const det = a * e - b * d;
  const matrix = [
    e / det,
    -d / det,
    -b / det,
    a / det,
    (b * f - c * e) / det,
    (c * d - a * f) / det,
  ];
  return `matrix(${matrix.map((value) => Number(value.toFixed(5))).join(" ")})`;
}

/** The core's sweep, from `from` at the top left to `to` at the foot. */
const SWEEP = gradientTransform([
  [-0.13319803774356842, 0.8185624480247498, 0.24803656339645386],
  [-0.8185624480247498, -0.13319803774356842, 1.0424792766571045],
]);
/** The core's bright spot, at the top left. */
const HOT = gradientTransform([
  [0.43411630392074585, 0.769320011138916, 0.19211722910404205],
  [-0.769320011138916, 0.43411630392074585, 0.6405518054962158],
]);
/** The core's white light, from the right. */
const LIGHT = gradientTransform([
  [-0.8328213095664978, 1.2572393417358398, 0.9166927933692932],
  [-1.044533610343933, -0.6919206380844116, 1.7735496759414673],
]);
/** The glow's pale rim, widest at the bottom left. */
const RIM = gradientTransform([
  [-0.24840044975280762, 0.8397014737129211, 0.2713552415370941],
  [-0.8733195066452026, -0.2583453357219696, 1.0753146409988403],
]);
/** The glow's light at the foot, in its own box (below). */
const FOOT = gradientTransform([
  [0, 1, 0],
  [-0.9931785464286804, 0, 0.9965893030166626],
]);
/**
 * The box the foot's light fills: Figma's rectangle on the 28px orb, turned 56.5°, in the drawing's
 * 100 units.
 */
const FOOT_BOX = (() => {
  const unit = 100 / 28;
  const [x, y] = [7.1970906257629395 * unit, 26.62848472595215 * unit];
  return {
    width: 33.46141815185547 * unit,
    height: 30.62560272216797 * unit,
    transform: `matrix(0.55162 -0.8341 0.8341 0.55162 ${x.toFixed(3)} ${y.toFixed(3)})`,
  };
})();

/**
 * The designers' picture of silk folds (4000px in their Figma), with their exposure (+0.27) worked
 * into it, at a ladder of sizes. Figma paints an image fill at about the size of its layer, however
 * far in it is zoomed or exported, which is why the designers' small orbs show soft folds: drawn
 * from the 4000px picture, a 24px orb shows sharp, streaky ones, a third more contrast than theirs.
 * So each orb takes the picture nearest its own size, as Figma would, within a color distance of
 * 1.8 to 2.7 (OKLab ×100) of the designers' renders at 28px and 69px. The ones of 4 KB and under
 * come inlined, so a sidebar of orbs waits on no request.
 */
const SILK: readonly (readonly [size: number, href: string])[] = [
  [24, silk24],
  [32, silk32],
  [48, silk48],
  [64, silk64],
  [96, silk96],
  [128, silk128],
  [192, silk192],
  [256, silk256],
];

/** The silk nearest an orb of `size` px, by ratio. */
function silkFor(size: number): string {
  let best = SILK[0];
  for (const entry of SILK)
    if (
      Math.abs(Math.log(entry[0] / size)) < Math.abs(Math.log(best[0] / size))
    )
      best = entry;
  return best[1];
}

const rgb = ([r, g, b]: Rgb) => `rgb(${r},${g},${b})`;

/**
 * Stops that fade a color out to transparent white, as Figma fades one: it mixes the color with
 * white as it goes, where a browser would fade it to its own color, transparent.
 */
function fadeToWhite([r, g, b]: Rgb) {
  return [0, 0.25, 0.5, 0.75, 1].map((at) => {
    const whiter = (value: number) => Math.round(value + (255 - value) * at);
    return (
      <stop
        key={at}
        offset={at}
        stopColor={rgb([whiter(r), whiter(g), whiter(b)])}
        stopOpacity={1 - at}
      />
    );
  });
}

/**
 * The drawing of a Bot's orb, filling its box, as the designers paint theirs: a sweep of the Bot's
 * two colors with a bright spot at the top left and a white light from the right; over the three,
 * the designers' own picture of silk folds, in soft light, so the folds take the Bot's colors; a
 * pale rim and a light at the foot. Gradients and one small picture that every orb of a size
 * shares (`SILK`), with no blur to redraw, so a list of many orbs costs little.
 *
 * Each Bot's folds are turned by its own tilt, so two Bots of one color still differ. The colors
 * are the Bot's, the same in light and in dark. The whole orb breathes while it is live
 * (styles.css); its drawing itself never moves.
 */
export function BotOrbArt({
  look,
  size,
  className,
  ...svg
}: {
  look: OrbLook;
  /** Its size in px, which picks the silk drawn at about that size (`SILK`). */
  size: number;
} & Omit<ComponentProps<"svg">, "children">) {
  // Ids are the document's, so each orb names its own gradients and clip.
  const id = `orb${useId().replace(/[^\w-]/g, "")}`;
  const ref = (part: string) => `url(#${id}${part})`;
  const { from, to, hot, rim, glow } = look.silk;
  return (
    <svg
      aria-hidden="true"
      className={cn("block", className)}
      height="100%"
      // It clips to its box, so the orb draws nothing past it, with a pixel's margin: a browser snaps
      // an svg's clip to whole device pixels but draws inside it at the exact place, so at a
      // fractional place (a zoomed window, a row 36.99px tall) the clip shaved the circle's bottom
      // row flat, its pale rim a hard line. The circle's own clip keeps the drawing inside the box.
      style={{ overflow: "clip", overflowClipMargin: "1px" }}
      viewBox="0 0 100 100"
      width="100%"
      {...svg}
    >
      <defs>
        <clipPath id={`${id}c`}>
          <circle cx="50" cy="50" r="50" />
        </clipPath>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={SWEEP}
          id={`${id}s`}
          r="0.5"
        >
          <stop offset="0" stopColor={rgb(from)} />
          <stop offset="1" stopColor={rgb(to)} />
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={HOT}
          id={`${id}h`}
          r="0.5"
        >
          {fadeToWhite(hot)}
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={LIGHT}
          id={`${id}l`}
          r="0.5"
        >
          <stop offset="0" stopColor="#fff" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={RIM}
          id={`${id}r`}
          r="0.5"
        >
          <stop offset="0.6198" stopColor={rgb(rim)} stopOpacity="0" />
          <stop offset="0.7969" stopColor={rgb(rim)} stopOpacity="0" />
          <stop offset="1" stopColor={rgb(rim)} />
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={FOOT}
          id={`${id}f`}
          r="0.5"
        >
          <stop offset="0" stopColor={rgb(glow)} />
          <stop offset="1" stopColor={rgb(glow)} stopOpacity="0" />
        </radialGradient>
      </defs>
      <g clipPath={ref("c")}>
        {/* The core. Isolated, so the silk blends with the core's colors alone, never the page. */}
        <g style={{ isolation: "isolate" }}>
          <rect
            className="bot-orb-ground"
            fill={ref("s")}
            height="100"
            width="100"
          />
          <rect fill={ref("h")} height="100" width="100" />
          <rect fill={ref("l")} height="100" width="100" />
          <image
            className="bot-orb-silk"
            height="100"
            href={silkFor(size)}
            preserveAspectRatio="xMidYMid slice"
            style={{ mixBlendMode: "soft-light" }}
            transform={`rotate(${look.tilt} 50 50)`}
            width="100"
          />
        </g>
        {/* The glow: the rim, and the light at the foot. */}
        <rect fill={ref("r")} height="100" width="100" />
        <rect
          fill={ref("f")}
          height={FOOT_BOX.height}
          transform={FOOT_BOX.transform}
          width={FOOT_BOX.width}
        />
      </g>
    </svg>
  );
}

/**
 * What a Bot's orb says of it besides who it is. Each is drawn on or around the orb (styles.css,
 * `.bot-orb[data-state]`), never into its drawing, so a Bot keeps its own colors in every state.
 *
 * - `idle`: still.
 * - `working`: live, it breathes.
 * - `waiting`: something from it waits on the person, the next move theirs: still, and bolded, its
 *   own edge inked in a deeper shade of its color (`orbColor`), heavier toward the lower right, the
 *   way bold type is the same letter drawn heavier.
 *
 * A new state is one more name here and one more rule there.
 */
export type BotOrbState = "idle" | "working" | "waiting";

/**
 * What started what the orb's Bot said last, when that is worth showing, drawn inside the orb
 * (styles.css, `.bot-orb[data-started-by]`) beside whatever its state draws around it.
 *
 * - `routine`: a routine (a schedule, a check-in, a goal) spoke last, and nobody has written since.
 *   A small clock inside the orb: a pale, soft dial and one slim hand at one o'clock, a shade deeper
 *   than the orb, so a routine's conversation reads apart from the person's own.
 *
 * A trigger's run can be one more name here, or wear the same clock.
 */
export type BotOrbStartedBy = "routine";

/**
 * The one color an orb reads as from a step back: halfway between its ground's two colors, the
 * sweep from the top left to the foot that the rest of the drawing lights. What a state draws in the
 * Bot's own color (its bold rim while waiting) is drawn in this.
 */
export function orbColor({ silk: { from, to } }: OrbLook): string {
  const half = (at: 0 | 1 | 2) => Math.round((from[at] + to[at]) / 2);
  return rgb([half(0), half(1), half(2)]);
}

/**
 * A Bot drawn as its orb, in the colors its seed picks (`orbLook`), so renaming a Bot keeps its
 * color. One drawing at every size, folds and all, so a Bot is the same in the sidebar, at the top
 * of its page and at the top of a conversation.
 *
 * Its `state` is drawn around it (`BotOrbState`), and what started what it said last inside it
 * (`startedBy`). The orb names the Bot alone: what either means in words is the caller's to say,
 * where it says the rest. Nothing moves under reduced motion.
 */
export function BotOrb({
  seed,
  name,
  size = 32,
  drawnAt = size,
  state = "idle",
  startedBy,
}: {
  seed: string;
  name: string;
  size?: number;
  /**
   * The size in px it shows at on screen, where a zoom around it draws it larger than `size`. It
   * picks the silk (`SILK`), so a zoomed orb doesn't show a small picture blown up.
   */
  drawnAt?: number;
  state?: BotOrbState;
  startedBy?: BotOrbStartedBy;
}) {
  const look = orbLook(seed);
  return (
    <span
      aria-label={name}
      className="bot-orb inline-block shrink-0 rounded-full"
      data-palette={look.name}
      data-started-by={startedBy}
      data-state={state}
      data-variant={state === "working" ? "live" : "static"}
      role="img"
      // Its size and color, for what a state draws around it to scale with it and wear its color.
      style={
        {
          height: size,
          width: size,
          "--bot-orb-size": `${size}px`,
          "--bot-orb-color": orbColor(look),
        } as CSSProperties
      }
    >
      {/*
       * Sized by a class, not only by its 100%: the app's menus, lists and pickers shrink every svg
       * in a row that has no size class to 16px (`[&_svg:not([class*='size-'])]:size-4`), so an orb
       * in a To: list or a menu was drawn small at the top of its box, above the name beside it.
       */}
      <BotOrbArt className="size-full" look={look} size={drawnAt} />
    </span>
  );
}
