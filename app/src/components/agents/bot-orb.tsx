import {
  fadeToWhiteStops,
  ORB_FOOT_BOX,
  ORB_GRADIENTS,
  ORB_RIM_STOPS,
  type OrbLook,
  type OrbSilkSize,
  orbColor as paletteColor,
  orbRgb,
  silkSizeFor,
} from "@openbot/shared/orb";
import { type ComponentProps, type CSSProperties, useId } from "react";
import silk128 from "../../../../shared/orb-silk/128.webp";
import silk192 from "../../../../shared/orb-silk/192.webp";
import silk24 from "../../../../shared/orb-silk/24.webp";
import silk256 from "../../../../shared/orb-silk/256.webp";
import silk32 from "../../../../shared/orb-silk/32.webp";
import silk48 from "../../../../shared/orb-silk/48.webp";
import silk64 from "../../../../shared/orb-silk/64.webp";
import silk96 from "../../../../shared/orb-silk/96.webp";
import { orbLook } from "@/lib/orb-look";
import { cn } from "@/lib/utils";

/*
 * The designers' orb, layer for layer (Figma, OpenBot Redesign: "Orb / Core" and "Orb / Glow", the
 * Bot Avatar component). The numbers are in `shared/orb.ts`, which the Desktop setup window's mark
 * draws from too; this is the web app's renderer of them.
 */

/**
 * The designers' picture of silk folds at each size `shared/orb.ts` keeps it at (`silkSizeFor`). The
 * ones of 4 KB and under come inlined, so a sidebar of orbs waits on no request.
 */
const SILK: Record<OrbSilkSize, string> = {
  24: silk24,
  32: silk32,
  48: silk48,
  64: silk64,
  96: silk96,
  128: silk128,
  192: silk192,
  256: silk256,
};

function fadeToWhite(color: OrbLook["silk"]["hot"]) {
  return fadeToWhiteStops(color).map((stop) => (
    <stop
      key={stop.offset}
      offset={stop.offset}
      stopColor={stop.color}
      stopOpacity={stop.opacity}
    />
  ));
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
          gradientTransform={ORB_GRADIENTS.sweep}
          id={`${id}s`}
          r="0.5"
        >
          <stop offset="0" stopColor={orbRgb(from)} />
          <stop offset="1" stopColor={orbRgb(to)} />
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={ORB_GRADIENTS.hot}
          id={`${id}h`}
          r="0.5"
        >
          {fadeToWhite(hot)}
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={ORB_GRADIENTS.light}
          id={`${id}l`}
          r="0.5"
        >
          <stop offset="0" stopColor="#fff" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={ORB_GRADIENTS.rim}
          id={`${id}r`}
          r="0.5"
        >
          {ORB_RIM_STOPS.map((stop) => (
            <stop
              key={stop.offset}
              offset={stop.offset}
              stopColor={orbRgb(rim)}
              stopOpacity={stop.opacity === 1 ? undefined : stop.opacity}
            />
          ))}
        </radialGradient>
        <radialGradient
          cx="0.5"
          cy="0.5"
          gradientTransform={ORB_GRADIENTS.foot}
          id={`${id}f`}
          r="0.5"
        >
          <stop offset="0" stopColor={orbRgb(glow)} />
          <stop offset="1" stopColor={orbRgb(glow)} stopOpacity="0" />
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
            href={SILK[silkSizeFor(size)]}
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
          height={ORB_FOOT_BOX.height}
          transform={ORB_FOOT_BOX.transform}
          width={ORB_FOOT_BOX.width}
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
export function orbColor(look: OrbLook): string {
  return paletteColor(look);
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
