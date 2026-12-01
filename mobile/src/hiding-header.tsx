import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { router } from "expo-router";
import { type ReactNode, useCallback, useMemo, useRef } from "react";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  View,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "./components";
import { IconArrowLeft, IconChevronLeft } from "./icons";

/** The bar's own height under the status bar: iOS's navigation bar, and Material's top app bar. */
export const BAR = Platform.OS === "ios" ? 44 : 64;

/** How far a drag has to go one way before the bar follows it, so a finger's wobble doesn't flicker it. */
const TURN = 10;

/** How close to the oldest message counts as the top, where the bar always shows. */
const NEAR_TOP = 48;

type Scroll = NativeSyntheticEvent<NativeScrollEvent>;

/**
 * A header that steps aside while the person reads, as Safari's bar does: it slides up under the status bar
 * when they scroll down through a conversation, and back the moment they scroll up, or reach its top. Only
 * their own scrolling moves it. A list that moves by itself (a reply streaming in, a jump to the newest
 * message) leaves it where it is.
 *
 * For an inverted list (newest at the bottom, offset 0), which is how a conversation is drawn: its offset grows
 * toward the oldest message. `scroll` goes on the list; `show` brings the bar back from code (on sending).
 */
export function useHidingHeader() {
  const shown = useSharedValue(1);
  const touching = useRef(false);
  const last = useRef(0);
  const travelled = useRef(0);
  const set = useCallback(
    (on: boolean) => {
      const target = on ? 1 : 0;
      if (shown.value !== target)
        shown.value = withTiming(target, { duration: 200 });
    },
    [shown],
  );
  const scroll = useMemo(
    () => ({
      scrollEventThrottle: 16,
      onScrollBeginDrag: (event: Scroll) => {
        touching.current = true;
        last.current = event.nativeEvent.contentOffset.y;
        travelled.current = 0;
      },
      onScrollEndDrag: (event: Scroll) => {
        // No fling: the scroll ends with the finger.
        if (!event.nativeEvent.velocity?.y) touching.current = false;
      },
      onMomentumScrollEnd: () => {
        touching.current = false;
      },
      onScroll: (event: Scroll) => {
        const { contentOffset, contentSize, layoutMeasurement } =
          event.nativeEvent;
        const y = contentOffset.y;
        // At the oldest message, the top of the conversation, the bar is there.
        if (y >= contentSize.height - layoutMeasurement.height - NEAR_TOP) {
          set(true);
          last.current = y;
          return;
        }
        if (!touching.current) {
          last.current = y;
          return;
        }
        const step = y - last.current;
        last.current = y;
        // A turn starts the count again.
        travelled.current =
          Math.sign(step) === Math.sign(travelled.current)
            ? travelled.current + step
            : step;
        // Up toward older messages shows it; down toward the newest hides it.
        if (travelled.current > TURN) set(true);
        else if (travelled.current < -TURN) set(false);
      },
    }),
    [set],
  );
  const show = useCallback(() => set(true), [set]);
  return { shown, scroll, show };
}

/**
 * The bar itself, drawn by the screen over its content: the way back at the start, what is in the middle, and
 * the status bar's strip in the page's ground above it, which stays when the bar slides away under it, so the
 * clock is never over a message. The screen leaves `height` free at the top of its content.
 */
export function HidingHeader({
  shown,
  children,
}: {
  shown: ReturnType<typeof useHidingHeader>["shown"];
  children?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const bar = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: (shown.value - 1) * BAR }],
  }));
  return (
    <View pointerEvents="box-none" className="absolute inset-x-0 top-0">
      <Animated.View
        style={[{ marginTop: insets.top, height: BAR }, bar]}
        className="flex-row items-center bg-background px-4"
      >
        <BackButton />
        <View
          pointerEvents="box-none"
          className="absolute inset-0 items-center justify-center"
        >
          {children}
        </View>
      </Animated.View>
      <View
        style={{ height: insets.top }}
        className="absolute inset-x-0 top-0 bg-background"
      />
    </View>
  );
}

/** The header's height from the top of the window, for the content to start below. */
export function useHeaderHeight() {
  return useSafeAreaInsets().top + BAR;
}

/** The way back, as each platform draws it: iOS 26's glass chevron, and Material's arrow. */
function BackButton() {
  const press = () =>
    router.canGoBack() ? router.back() : router.replace("/");
  if (Platform.OS === "android")
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back"
        hitSlop={8}
        onPress={press}
        className="-ml-2 size-10 items-center justify-center rounded-full active:bg-fill"
      >
        <Icon icon={IconArrowLeft} size={24} />
      </Pressable>
    );
  const chevron = <Icon icon={IconChevronLeft} size={24} strokeWidth={2} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Back"
      hitSlop={8}
      onPress={press}
      className="active:opacity-60"
    >
      {isLiquidGlassAvailable() ? (
        <GlassView
          isInteractive
          glassEffectStyle="regular"
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {chevron}
        </GlassView>
      ) : (
        <View className="size-11 items-center justify-center rounded-full bg-fill">
          {chevron}
        </View>
      )}
    </Pressable>
  );
}
