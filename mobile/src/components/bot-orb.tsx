import { useEffect, useId } from "react";
import { useColorScheme, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  G,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import { finishLighting, type LightingLayer } from "../finish-lighting";
import type { Finish } from "../finishes";
import {
  botFinish,
  fadeToWhiteStops,
  hexRgb,
  ORB_FOOT_BOX,
  ORB_GRADIENTS,
  ORB_RIM_STOPS,
  ORB_SHEEN,
  type OrbPalette,
  orbPalette,
  type Rgb,
} from "../orb-palette";
import { useRedesign } from "../use-redesign";

/**
 * Where each mesh color sits, in % of the orb: the 3×3 grid it was read off, as the web app's orb
 * places it. The middle one is the ground, so it has no blob of its own.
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

const rgb = ([r, g, b]: Rgb) => `rgb(${r},${g},${b})`;

/**
 * A Bot drawn as its orb, in the palette its seed picks (`orbPalette`, the web app's), so a Bot is
 * the same color here as in the desktop's sidebar. The sphere is the web app's orb at 40px and
 * under, which has no folds: its colors as a soft mesh, a shade at the foot, a shine at the top
 * right and a frosted rim, with a hairline ring.
 *
 * A Bot that is working breathes. Nothing moves when the phone asks for less motion.
 */
export function BotOrb({
  seed,
  finish,
  name,
  size = 40,
  state = "idle",
}: {
  /**
   * The Bot's own seed, or null where this phone holds no record of the Bot (not loaded yet, or not
   * the person's to see): then it is the neutral orb, never a colour worked out from its id.
   */
  seed: string | null;
  /**
   * The finish the Bot saved (null: none, or no Bot record yet): a name this app may not know, drawn
   * as its seed's then. Always passed, so no place draws a Bot from its seed alone.
   */
  finish: string | null | undefined;
  name: string;
  size?: number;
  state?: "idle" | "working";
}) {
  const colors = seed === null ? null : orbPalette(seed);
  const redesign = useRedesign().on;
  const dark = useColorScheme() === "dark";
  const drawn = redesign && seed !== null ? botFinish(seed, finish) : undefined;
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const reduceMotion = useReducedMotion();
  const breath = useSharedValue(1);
  const working = state === "working" && !reduceMotion;
  useEffect(() => {
    if (!working) {
      cancelAnimation(breath);
      breath.value = 1;
      return;
    }
    breath.value = withRepeat(
      withTiming(0.86, { duration: 1100, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
  }, [working, breath]);
  // Scale alone: a sphere that faced in and out showed the page through it, grey on dark.
  const animated = useAnimatedStyle(() => ({
    transform: [{ scale: 0.92 + (breath.value - 0.86) * (0.08 / 0.14) }],
  }));
  return (
    <Animated.View
      accessible
      accessibilityRole="image"
      accessibilityLabel={name}
      style={[{ width: size, height: size }, working ? animated : undefined]}
    >
      {drawn ? (
        <FinishSphere finish={drawn.finish} dark={dark} id={id} size={size} />
      ) : colors ? (
        <TodaySphere colors={colors} id={id} size={size} />
      ) : (
        // No record of the Bot: a plain disc in the muted fill, named for who it is.
        <View
          className="rounded-full border border-border bg-fill"
          style={{ width: size, height: size }}
        />
      )}
    </Animated.View>
  );
}

/**
 * The orb in its finish, as the web app's draws it (app/src/components/agents/bot-orb.tsx), layer for
 * layer: a sweep of the finish's two colors with a bright spot at the top left and a white light
 * from the right, a pale rim and a light at the foot, in the paint for light or dark. A material
 * (Marble and the metals) adds its lighting: a broad reflection, a glint and a lit edge. The web
 * orb's silk folds aren't drawn: this one, like today's, is drawn without them.
 */
function FinishSphere({
  finish,
  dark,
  id,
  size,
}: {
  finish: Finish;
  dark: boolean;
  id: string;
  size: number;
}) {
  const paint = dark ? finish.dark : finish.light;
  const { from, to, hot, rim, glow, light } = paint.sphere;
  const lighting = finishLighting(finish, paint);
  const url = (part: string) => `url(#${id}${part})`;
  const fill = (part: string, opacity?: number) => (
    <Rect width="100" height="100" fill={url(part)} opacity={opacity} />
  );
  const layer = (part: string, place: LightingLayer) => (
    <RadialGradient
      id={`${id}${part}`}
      {...(place.transform
        ? { cx: "0.5", cy: "0.5", r: "0.5", gradientTransform: place.transform }
        : {})}
    >
      {place.stops.map((stop) => (
        <Stop
          key={stop.offset}
          offset={stop.offset}
          stopColor={stop.color}
          stopOpacity={stop.opacity}
        />
      ))}
    </RadialGradient>
  );
  const at = (part: keyof typeof ORB_GRADIENTS) => ({
    cx: "0.5",
    cy: "0.5",
    r: "0.5",
    gradientTransform: ORB_GRADIENTS[part],
  });
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Defs>
        <ClipPath id={`${id}c`}>
          <Circle cx="50" cy="50" r="50" />
        </ClipPath>
        <RadialGradient id={`${id}s`} {...at("sweep")}>
          <Stop offset="0" stopColor={from} />
          <Stop offset="1" stopColor={to} />
        </RadialGradient>
        <RadialGradient id={`${id}h`} {...at("hot")}>
          {fadeToWhiteStops(hexRgb(hot)).map((stop) => (
            <Stop
              key={stop.offset}
              offset={stop.offset}
              stopColor={stop.color}
              stopOpacity={stop.opacity}
            />
          ))}
        </RadialGradient>
        <RadialGradient id={`${id}l`} {...at("light")}>
          <Stop offset="0" stopColor={ORB_SHEEN} stopOpacity={light} />
          <Stop offset="1" stopColor={ORB_SHEEN} stopOpacity="0" />
        </RadialGradient>
        <RadialGradient id={`${id}r`} {...at("rim")}>
          {ORB_RIM_STOPS.map((stop) => (
            <Stop
              key={stop.offset}
              offset={stop.offset}
              stopColor={rim}
              stopOpacity={stop.opacity}
            />
          ))}
        </RadialGradient>
        <RadialGradient id={`${id}f`} {...at("foot")}>
          <Stop offset="0" stopColor={glow} />
          <Stop offset="1" stopColor={glow} stopOpacity="0" />
        </RadialGradient>
        {lighting && layer("sweep", lighting.sweep)}
        {lighting && layer("glint", lighting.glint)}
        {lighting && layer("bevel", lighting.bevel)}
      </Defs>
      <G clipPath={url("c")}>
        {fill("s")}
        {fill("h")}
        {fill("l")}
        {lighting && fill("sweep", lighting.sweep.opacity)}
        {fill("r")}
        <Rect
          width={ORB_FOOT_BOX.width}
          height={ORB_FOOT_BOX.height}
          transform={ORB_FOOT_BOX.transform}
          fill={url("f")}
        />
        {lighting && fill("glint", lighting.glint.opacity)}
        {lighting && fill("bevel", lighting.bevel.opacity)}
      </G>
    </Svg>
  );
}

/** Today's orb: its palette's colors as a soft mesh, a shade, a shine and a frosted rim. */
function TodaySphere({
  colors,
  id,
  size,
}: {
  colors: OrbPalette;
  id: string;
  size: number;
}) {
  return (
    <>
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs>
          {PAINT_ORDER.map((index) => (
            <RadialGradient
              key={index}
              id={`${id}m${index}`}
              cx={`${GRID[index][0]}%`}
              cy={`${GRID[index][1]}%`}
              r="46%"
            >
              <Stop offset="0" stopColor={rgb(colors.mesh[index])} />
              <Stop
                offset="0.18"
                stopColor={rgb(colors.mesh[index])}
                stopOpacity="0.92"
              />
              <Stop
                offset="0.55"
                stopColor={rgb(colors.mesh[index])}
                stopOpacity="0.38"
              />
              <Stop
                offset="1"
                stopColor={rgb(colors.mesh[index])}
                stopOpacity="0"
              />
            </RadialGradient>
          ))}
          <RadialGradient id={`${id}shade`} cx="55%" cy="30%" r="76%">
            <Stop offset="0.66" stopColor="#000" stopOpacity="0" />
            <Stop offset="1" stopColor="#000" stopOpacity="0.2" />
          </RadialGradient>
          <RadialGradient id={`${id}shine`} cx="76%" cy="20%" r="36%">
            <Stop offset="0" stopColor={ORB_SHEEN} stopOpacity="0.45" />
            <Stop offset="1" stopColor={ORB_SHEEN} stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id={`${id}rim`} cx="65%" cy="35%" r="72%">
            <Stop offset="0.72" stopColor={ORB_SHEEN} stopOpacity="0" />
            <Stop offset="0.9" stopColor={ORB_SHEEN} stopOpacity="0.55" />
            <Stop offset="1" stopColor={ORB_SHEEN} stopOpacity="0.95" />
          </RadialGradient>
        </Defs>
        <Circle cx="50" cy="50" r="50" fill={rgb(colors.mesh[4])} />
        {PAINT_ORDER.map((index) => (
          <Circle
            key={index}
            cx="50"
            cy="50"
            r="50"
            fill={`url(#${id}m${index})`}
          />
        ))}
        <Circle cx="50" cy="50" r="50" fill={`url(#${id}shade)`} />
        <Circle cx="50" cy="50" r="50" fill={`url(#${id}shine)`} />
        <Circle cx="50" cy="50" r="50" fill={`url(#${id}rim)`} />
      </Svg>
      <View
        pointerEvents="none"
        className="absolute inset-0 rounded-full border border-foreground/10"
      />
    </>
  );
}
