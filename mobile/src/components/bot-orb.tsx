import { useEffect, useId } from "react";
import {
  Image,
  type ImageSourcePropType,
  useColorScheme,
  View,
} from "react-native";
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
import type { Finish } from "../finishes";
import {
  type OrbFill,
  type OrbSilkSet,
  type OrbSilkSize,
  orbLayers,
  placedInDrawing,
} from "../orb-layers";
import {
  botFinish,
  ORB_SHEEN,
  type OrbPalette,
  orbPalette,
  type Rgb,
} from "../orb-palette";
import { useRedesign } from "../use-redesign";

/**
 * The designers' picture of silk folds at each size the web keeps it at, and a material's grey
 * silk: the web app's own files (shared/orb-silk), copied into the app's assets
 * (mobile/tests/orb-layers.test.ts holds them byte for byte).
 */
const SILK: Record<OrbSilkSet, Record<OrbSilkSize, ImageSourcePropType>> = {
  colour: {
    24: require("../../assets/orb-silk/24.webp"),
    32: require("../../assets/orb-silk/32.webp"),
    48: require("../../assets/orb-silk/48.webp"),
    64: require("../../assets/orb-silk/64.webp"),
    96: require("../../assets/orb-silk/96.webp"),
    128: require("../../assets/orb-silk/128.webp"),
    192: require("../../assets/orb-silk/192.webp"),
    256: require("../../assets/orb-silk/256.webp"),
  },
  "metal-96": {
    24: require("../../assets/orb-silk/metal-96/24.webp"),
    32: require("../../assets/orb-silk/metal-96/32.webp"),
    48: require("../../assets/orb-silk/metal-96/48.webp"),
    64: require("../../assets/orb-silk/metal-96/64.webp"),
    96: require("../../assets/orb-silk/metal-96/96.webp"),
    128: require("../../assets/orb-silk/metal-96/128.webp"),
    192: require("../../assets/orb-silk/metal-96/192.webp"),
    256: require("../../assets/orb-silk/metal-96/256.webp"),
  },
  "metal-118": {
    24: require("../../assets/orb-silk/metal-118/24.webp"),
    32: require("../../assets/orb-silk/metal-118/32.webp"),
    48: require("../../assets/orb-silk/metal-118/48.webp"),
    64: require("../../assets/orb-silk/metal-118/64.webp"),
    96: require("../../assets/orb-silk/metal-118/96.webp"),
    128: require("../../assets/orb-silk/metal-118/128.webp"),
    192: require("../../assets/orb-silk/metal-118/192.webp"),
    256: require("../../assets/orb-silk/metal-118/256.webp"),
  },
};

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
 * A Bot drawn as its orb. In the new design, in its finish (`botFinish`: the one it saved, else its
 * seed's), drawn as the web app draws it, silk folds and all, so a Bot looks the same on every
 * device. Otherwise today's orb: the palette its seed picks (`orbPalette`, the web app's), its colors
 * as a soft mesh, a shade at the foot, a shine at the top right and a frosted rim, with a hairline
 * ring.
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
        <FinishSphere
          finish={drawn.finish}
          tilt={drawn.tilt}
          dark={dark}
          id={id}
          size={size}
        />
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

/** Gradient layers over the orb's 100-unit box, clipped to its circle. */
function Fills({
  fills,
  id,
  size,
}: {
  fills: readonly OrbFill[];
  id: string;
  size: number;
}) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      style={{ position: "absolute", top: 0, left: 0 }}
    >
      <Defs>
        <ClipPath id={`${id}c`}>
          <Circle cx="50" cy="50" r="50" />
        </ClipPath>
        {fills.map((fill) => (
          <RadialGradient
            key={fill.part}
            id={`${id}${fill.part}`}
            gradientUnits="userSpaceOnUse"
            cx="0.5"
            cy="0.5"
            r="0.5"
            gradientTransform={placedInDrawing(fill)}
          >
            {fill.stops.map((stop) => (
              <Stop
                key={stop.offset}
                offset={stop.offset}
                stopColor={stop.color}
                stopOpacity={stop.opacity}
              />
            ))}
          </RadialGradient>
        ))}
      </Defs>
      <G clipPath={`url(#${id}c)`}>
        {fills.map((fill) => (
          <Rect
            key={fill.part}
            width={fill.box?.width ?? 100}
            height={fill.box?.height ?? 100}
            transform={fill.box?.transform}
            fill={`url(#${id}${fill.part})`}
            opacity={fill.opacity}
          />
        ))}
      </G>
    </Svg>
  );
}

/**
 * The orb in its finish, as the web app draws it (app/src/components/agents/bot-orb.tsx), layer for
 * layer (`orbLayers`): a sweep of the finish's two colors with a bright spot at the top left and a
 * white light from the right; over them, the designers' picture of silk folds in soft light, turned
 * by the Bot's tilt, so the folds take the Bot's colors; then a pale rim and a light at the foot, in
 * the paint for light or dark. A material (Marble and the metals) adds its lighting: a broad
 * reflection under its silk, which is grey, and a glint and a lit edge over the glow.
 *
 * The web blends the silk inside one SVG. React Native's SVG has no blend modes, so the silk is a
 * picture of its own, blended with React Native's `mixBlendMode` into the core beneath it, inside a
 * circle that keeps it from the screen behind; the glow is drawn over both.
 */
function FinishSphere({
  finish,
  tilt,
  dark,
  id,
  size,
}: {
  finish: Finish;
  tilt: number;
  dark: boolean;
  id: string;
  size: number;
}) {
  const { core, silk, glow } = orbLayers(finish, dark, tilt, size);
  const box = {
    position: "absolute",
    top: 0,
    left: 0,
    width: size,
    height: size,
  } as const;
  return (
    <View style={{ width: size, height: size }}>
      {/* The core. Isolated in its circle, so the silk blends with the core alone, never the page. */}
      <View
        style={[
          box,
          { borderRadius: size / 2, overflow: "hidden", isolation: "isolate" },
        ]}
      >
        <Fills fills={core} id={`${id}k`} size={size} />
        <Image
          source={SILK[silk.set][silk.size]}
          resizeMode="cover"
          style={[
            box,
            {
              mixBlendMode: "soft-light",
              transform: [{ rotate: `${silk.tilt}deg` }],
            },
          ]}
        />
      </View>
      <Fills fills={glow} id={`${id}g`} size={size} />
    </View>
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
