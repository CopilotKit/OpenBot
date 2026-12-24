import { useEffect, useId } from "react";
import { View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";
import { ORB_SHEEN, orbPalette, type Rgb } from "../orb-palette";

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
  name,
  size = 40,
  state = "idle",
}: {
  seed: string;
  name: string;
  size?: number;
  state?: "idle" | "working";
}) {
  const colors = orbPalette(seed);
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
    </Animated.View>
  );
}
