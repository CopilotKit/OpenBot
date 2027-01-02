import { useEffect, useMemo } from "react";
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
import Svg, { Circle } from "react-native-svg";
import { fieldRings } from "../home";

/** How long each ring takes to turn once, in seconds: the inner one way, the outer the other (the design's). */
const TURNS = [310, 270] as const;

/**
 * Home's field of sparse dots: two rings around the message box's middle, in the picked Bot's colour toward the soft
 * grey, turning so slowly it reads as still. Decoration only: hidden from a screen reader, and nothing moves when the
 * phone asks for less motion.
 */
export function HomeField({
  size,
  tint,
  opacity,
}: {
  /** The field's width and height, in points (home.ts `fieldSize`). */
  size: number;
  /** The dots' colour (home.ts `fieldTint`). */
  tint: string;
  /** The field's opacity as a whole (home.ts `fieldOpacity`). */
  opacity: number;
}) {
  const rings = useMemo(fieldRings, []);
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, opacity }}
    >
      {rings.map((dots, index) => (
        <Ring
          // biome-ignore lint/suspicious/noArrayIndexKey: two fixed rings, never reordered.
          key={index}
          dots={dots}
          size={size}
          tint={tint}
          seconds={TURNS[index] ?? TURNS[0]}
          direction={index === 0 ? -1 : 1}
        />
      ))}
    </View>
  );
}

function Ring({
  dots,
  size,
  tint,
  seconds,
  direction,
}: {
  dots: ReturnType<typeof fieldRings>[number];
  size: number;
  tint: string;
  seconds: number;
  direction: 1 | -1;
}) {
  const reduceMotion = useReducedMotion();
  const turn = useSharedValue(0);
  useEffect(() => {
    if (reduceMotion) {
      cancelAnimation(turn);
      turn.value = 0;
      return;
    }
    turn.value = withRepeat(
      withTiming(1, { duration: seconds * 1000, easing: Easing.linear }),
      -1,
      false,
    );
    return () => cancelAnimation(turn);
  }, [reduceMotion, seconds, turn]);
  const turning = useAnimatedStyle(() => ({
    transform: [{ rotate: `${direction * turn.value * 360}deg` }],
  }));
  return (
    <Animated.View
      style={[
        { position: "absolute", left: 0, top: 0, width: size, height: size },
        turning,
      ]}
    >
      <Svg width={size} height={size} viewBox="0 0 1000 1000">
        {dots.map((dot) => (
          <Circle
            key={`${dot.x},${dot.y}`}
            cx={dot.x}
            cy={dot.y}
            r={dot.r}
            fill={tint}
            // On a phone each dot is drawn with a line of its own colour too, so the smallest still show.
            stroke={tint}
            strokeWidth={1.6}
            opacity={dot.opacity}
          />
        ))}
      </Svg>
    </Animated.View>
  );
}
