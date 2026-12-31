import {
  fadeToWhiteStops,
  ORB_FOOT_BOX,
  ORB_GRADIENTS,
  ORB_RIM_STOPS,
  type OrbLook,
  type OrbSilkSize,
  orbColor as paletteColor,
  orbRgb,
  type Rgb,
  silkSizeFor,
} from "@openbot/shared/orb";
import {
  type FinishLighting,
  finishLighting,
  type LightingLayer,
} from "@openbot/tokens/finish-lighting";
import type { Finish, FinishPaint } from "@openbot/tokens/finishes";
import { type ComponentProps, type CSSProperties, useId } from "react";
import metal118s128 from "../../../../shared/orb-silk/metal-118/128.webp";
import metal118s192 from "../../../../shared/orb-silk/metal-118/192.webp";
import metal118s24 from "../../../../shared/orb-silk/metal-118/24.webp";
import metal118s256 from "../../../../shared/orb-silk/metal-118/256.webp";
import metal118s32 from "../../../../shared/orb-silk/metal-118/32.webp";
import metal118s48 from "../../../../shared/orb-silk/metal-118/48.webp";
import metal118s64 from "../../../../shared/orb-silk/metal-118/64.webp";
import metal118s96 from "../../../../shared/orb-silk/metal-118/96.webp";
import metal96s128 from "../../../../shared/orb-silk/metal-96/128.webp";
import metal96s192 from "../../../../shared/orb-silk/metal-96/192.webp";
import metal96s24 from "../../../../shared/orb-silk/metal-96/24.webp";
import metal96s256 from "../../../../shared/orb-silk/metal-96/256.webp";
import metal96s32 from "../../../../shared/orb-silk/metal-96/32.webp";
import metal96s48 from "../../../../shared/orb-silk/metal-96/48.webp";
import metal96s64 from "../../../../shared/orb-silk/metal-96/64.webp";
import metal96s96 from "../../../../shared/orb-silk/metal-96/96.webp";
import silk128 from "../../../../shared/orb-silk/128.webp";
import silk192 from "../../../../shared/orb-silk/192.webp";
import silk24 from "../../../../shared/orb-silk/24.webp";
import silk256 from "../../../../shared/orb-silk/256.webp";
import silk32 from "../../../../shared/orb-silk/32.webp";
import silk48 from "../../../../shared/orb-silk/48.webp";
import silk64 from "../../../../shared/orb-silk/64.webp";
import silk96 from "../../../../shared/orb-silk/96.webp";
import { botFinish } from "@/lib/finish";
import { orbLook } from "@/lib/orb-look";
import { usePageMarks } from "@/lib/page-marks";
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

/**
 * The grey silk a material's orb is drawn with (Marble and the metals), by its contrast, at each silk
 * size: the silk above through the design's grey filter, drawn ahead of time by
 * app/scripts/metal-silk.ts, so no orb carries an SVG filter (WebKit's slow path in a long list).
 */
const METAL_SILK: Record<number, Record<OrbSilkSize, string>> = {
  0.96: {
    24: metal96s24,
    32: metal96s32,
    48: metal96s48,
    64: metal96s64,
    96: metal96s96,
    128: metal96s128,
    192: metal96s192,
    256: metal96s256,
  },
  1.18: {
    24: metal118s24,
    32: metal118s32,
    48: metal118s48,
    64: metal118s64,
    96: metal118s96,
    128: metal118s128,
    192: metal118s192,
    256: metal118s256,
  },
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

/** How one orb is painted: its layers' colors, its folds' turn and silk, and a material's light. */
type OrbPaint = OrbLook["silk"] & {
  /** The white light's strength, 0 to 1. Today's orbs draw it whole. */
  light?: number;
  tilt: number;
  silk: string;
  lighting?: FinishLighting;
};

/** A hex color, `#RRGGBB`, as the orb's layers take it. */
function hexRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/**
 * How a finish paints the orb in one theme (`paint`, its light or dark one), with its folds turned
 * by `tilt`, at `size` px.
 */
function finishPaint(
  finish: Finish,
  paint: FinishPaint,
  tilt: number,
  size: number,
): OrbPaint {
  const { from, to, hot, rim, glow, light } = paint.sphere;
  const lighting = finishLighting(finish, paint);
  const silkSize = silkSizeFor(size);
  return {
    from: hexRgb(from),
    to: hexRgb(to),
    hot: hexRgb(hot),
    rim: hexRgb(rim),
    glow: hexRgb(glow),
    light,
    tilt,
    silk: lighting
      ? METAL_SILK[lighting.silkContrast][silkSize]
      : SILK[silkSize],
    lighting,
  };
}

/** A material's lighting layer as a radial gradient (`FinishLighting`). */
function LightingGradient({ id, layer }: { id: string; layer: LightingLayer }) {
  const place = layer.transform
    ? { cx: ".5", cy: ".5", r: ".5", gradientTransform: layer.transform }
    : {};
  return (
    <radialGradient id={id} {...place}>
      {layer.stops.map((stop) => (
        <stop
          key={stop.offset}
          offset={stop.offset}
          stopColor={stop.color}
          stopOpacity={stop.opacity}
        />
      ))}
    </radialGradient>
  );
}

/**
 * The drawing of a Bot's orb, filling its box, as the designers paint theirs: a sweep of the Bot's
 * two colors with a bright spot at the top left and a white light from the right; over the three,
 * the designers' own picture of silk folds, in soft light, so the folds take the Bot's colors; a
 * pale rim and a light at the foot. Gradients and one small picture that every orb of a size
 * shares (`SILK`), with no blur to redraw, so a list of many orbs costs little.
 *
 * A material (Marble and the metals, `paint.lighting`) adds the design's lighting: a broad
 * reflection under its silk, which is grey, and a glint and a lit edge over the glow.
 */
function OrbDrawing({
  paint,
  className,
  ...svg
}: { paint: OrbPaint } & Omit<ComponentProps<"svg">, "children">) {
  // Ids are the document's, so each orb names its own gradients and clip.
  const id = `orb${useId().replace(/[^\w-]/g, "")}`;
  const ref = (part: string) => `url(#${id}${part})`;
  const { from, to, hot, rim, glow, light, lighting } = paint;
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
          <stop offset="0" stopColor="#fff" stopOpacity={light} />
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
        {lighting && (
          <>
            <LightingGradient id={`${id}sweep`} layer={lighting.sweep} />
            <LightingGradient id={`${id}glint`} layer={lighting.glint} />
            <LightingGradient id={`${id}bevel`} layer={lighting.bevel} />
          </>
        )}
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
          {lighting && (
            <rect
              fill={ref("sweep")}
              height="100"
              opacity={lighting.sweep.opacity}
              width="100"
            />
          )}
          <image
            className="bot-orb-silk"
            height="100"
            href={paint.silk}
            preserveAspectRatio="xMidYMid slice"
            style={{ mixBlendMode: "soft-light" }}
            transform={`rotate(${paint.tilt} 50 50)`}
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
        {/* A material's glint, and its edge catching the light. */}
        {lighting && (
          <>
            <rect
              fill={ref("glint")}
              height="100"
              opacity={lighting.glint.opacity}
              width="100"
            />
            <rect
              fill={ref("bevel")}
              height="100"
              opacity={lighting.bevel.opacity}
              width="100"
            />
          </>
        )}
      </g>
    </svg>
  );
}

/**
 * The drawing of a Bot's orb in today's design: its palette's colors (`look`), the same in light and
 * in dark. Each Bot's folds are turned by its own tilt, so two Bots of one color still differ. The
 * whole orb breathes while it is live (styles.css); its drawing itself never moves.
 */
export function BotOrbArt({
  look,
  size,
  ...svg
}: {
  look: OrbLook;
  /** Its size in px, which picks the silk drawn at about that size (`SILK`). */
  size: number;
} & Omit<ComponentProps<"svg">, "children">) {
  return <OrbDrawing paint={lookPaint(look, size)} {...svg} />;
}

/** How today's design paints an orb: its palette's colors, at `size` px. */
function lookPaint(look: OrbLook, size: number): OrbPaint {
  return { ...look.silk, tilt: look.tilt, silk: SILK[silkSizeFor(size)] };
}

/**
 * The drawing of a Bot's orb in its finish (the new design): the finish's paint for the theme
 * (`dark`), its folds turned by `tilt` (`botFinish`), and a material's lighting. A theme change
 * repaints the same elements, so nothing running on the orb starts over.
 */
export function FinishOrbArt({
  finish,
  tilt,
  dark,
  size,
  ...svg
}: {
  finish: Finish;
  tilt: number;
  dark: boolean;
  /** Its size in px, which picks the silk drawn at about that size. */
  size: number;
} & Omit<ComponentProps<"svg">, "children">) {
  return (
    <OrbDrawing
      paint={finishPaint(finish, dark ? finish.dark : finish.light, tilt, size)}
      {...svg}
    />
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
 * In the new design (`data-redesign` on the page, OpenBot's own look) it is drawn in its finish
 * (`botFinish`): the one the Bot saved (`finish`), else the one named like its seed's palette, in the
 * paint for the page's light or dark. Switching theme or design repaints the drawing in place.
 *
 * Its `state` is drawn around it (`BotOrbState`), and what started what it said last inside it
 * (`startedBy`). The orb names the Bot alone: what either means in words is the caller's to say,
 * where it says the rest. Nothing moves under reduced motion.
 */
export function BotOrb({
  seed,
  finish,
  name,
  size = 32,
  drawnAt = size,
  state = "idle",
  startedBy,
}: {
  /**
   * The Bot's own seed, or null where the app holds no record of the Bot (not loaded yet, or not
   * the person's to see): then it is the neutral orb, never a colour worked out from its id.
   */
  seed: string | null;
  /**
   * The finish the Bot saved (null: none, or no Bot record yet): a name the table may not know, drawn
   * as its seed's then. Always passed, so no place draws a Bot from its seed alone.
   */
  finish: string | null | undefined;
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
  const { dark, redesign } = usePageMarks();
  if (seed === null)
    return (
      <NeutralBotOrb
        name={name}
        size={size}
        startedBy={startedBy}
        state={state}
      />
    );
  const look = orbLook(seed);
  const drawn = redesign ? botFinish(seed, finish) : undefined;
  // One drawing either way, so a change of theme or design repaints its elements in place.
  const paint = drawn
    ? finishPaint(
        drawn.finish,
        drawn.finish[dark ? "dark" : "light"],
        drawn.tilt,
        drawnAt,
      )
    : lookPaint(look, drawnAt);
  return (
    <span
      aria-label={name}
      className="bot-orb inline-block shrink-0 rounded-full"
      data-palette={drawn ? drawn.finish.name : look.name}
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
          "--bot-orb-color": paletteColor({ silk: paint }),
        } as CSSProperties
      }
    >
      {/*
       * Sized by a class, not only by its 100%: the app's menus, lists and pickers shrink every svg
       * in a row that has no size class to 16px (`[&_svg:not([class*='size-'])]:size-4`), so an orb
       * in a To: list or a menu was drawn small at the top of its box, above the name beside it.
       */}
      <OrbDrawing className="size-full" paint={paint} />
    </span>
  );
}

/**
 * A Bot the app holds no record of: a plain disc in the muted tone, named for who it is, with its
 * state drawn around it as any orb's. Never a colour from its id: an id seeds a colour the Bot
 * doesn't have, which then changes once its record arrives.
 */
function NeutralBotOrb({
  name,
  size,
  state,
  startedBy,
}: {
  name: string;
  size: number;
  state: BotOrbState;
  startedBy: BotOrbStartedBy | undefined;
}) {
  return (
    <span
      aria-label={name}
      className="bot-orb inline-block shrink-0 rounded-full bg-muted ring-1 ring-border ring-inset"
      data-palette="none"
      data-started-by={startedBy}
      data-state={state}
      data-variant={state === "working" ? "live" : "static"}
      role="img"
      style={
        {
          height: size,
          width: size,
          "--bot-orb-size": `${size}px`,
          "--bot-orb-color": "var(--muted-foreground)",
        } as CSSProperties
      }
    />
  );
}
