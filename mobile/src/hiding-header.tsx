import { BlurView } from "expo-blur";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { router } from "expo-router";
import { type ReactNode, useCallback, useMemo, useRef } from "react";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  useColorScheme,
  View,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useCSSVariable } from "uniwind";
import { Icon } from "./components";
import { IconArrowLeft, IconChevronLeft } from "./icons";

/** The bar's own height under the status bar: iOS's navigation bar, and Material's top app bar. */
export const BAR = Platform.OS === "ios" ? 44 : 64;

/**
 * The least room over a bar drawn by the app. A phone's status bar leaves far more; iPhone Duo open runs its
 * status bar down the side instead and leaves none, where a bar's orb would touch the display's edge.
 */
const LEAST_TOP = 16;

/** How far down a bar drawn by the app starts: under the status bar, or clear of the edge where there is none. */
export function useTopRoom() {
  return Math.max(useSafeAreaInsets().top, LEAST_TOP);
}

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

/** How far below the bar what scrolls under it is still softened, before it is clear. */
const FADE = 40;

/**
 * iOS's blur, in bands from the top: ten faint ones, each reaching a little less far down, so they add up to a
 * blur that is strongest behind the status bar and eases out below the bar. Each is too faint for its own edge
 * to show. Each band's share of the header's height, and how strong its own blur is.
 */
const BANDS = Array.from({ length: 10 }, (_, index) => ({
  reach: 1 - index * 0.06,
  intensity: 3.5,
}));

/**
 * The bar itself, drawn by the screen over its content, which scrolls on under it: the way back at the start,
 * what is in the middle, and behind them the page, blurred and tinted with its own ground, most at the top
 * and fading out a little below the bar. On Android, which has no blur over a list, the tint alone. The bar
 * slides away by its own height; what covers the status bar stays, so the clock is never over a message. The
 * screen leaves `useHeaderHeight()` free at the top of its content.
 */
export function HidingHeader({
  shown,
  back = true,
  leading,
  trailing,
  children,
}: {
  shown: ReturnType<typeof useHidingHeader>["shown"];
  /** Whether the bar has a way back: not in a pane beside a list (iPhone Duo open), which is not a page of its own. */
  back?: boolean;
  /**
   * The bar laid out as a row, the title after the way back and buttons at the end, as the new design's chat bar (its
   * `.cHead`). `leading` takes the place of the plain way back, `trailing` sits at the end. Without either, the title
   * is centred over the bar, as before.
   */
  leading?: ReactNode;
  trailing?: ReactNode;
  children?: ReactNode;
}) {
  const row = leading !== undefined || trailing !== undefined;
  const top = useTopRoom();
  const scheme = useColorScheme();
  const background = useCSSVariable("--color-background") as string | undefined;
  const height = top + BAR + FADE;
  const slide = useAnimatedStyle(() => ({
    transform: [{ translateY: (shown.value - 1) * BAR }],
  }));
  const parts = useAnimatedStyle(() => ({ opacity: shown.value }));
  const ios = Platform.OS === "ios";
  // How much of the page's own ground lies over it, from the top down: light over iOS's blur, nearly solid
  // where there is none.
  const stops = ios
    ? [
        [0, 0.6],
        [0.45, 0.4],
        [0.75, 0.15],
        [1, 0],
      ]
    : [
        [0, 0.97],
        [0.6, 0.9],
        [0.85, 0.4],
        [1, 0],
      ];
  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        { position: "absolute", top: 0, left: 0, right: 0, height },
        slide,
      ]}
    >
      <View pointerEvents="none" className="absolute inset-0">
        {ios
          ? BANDS.map((band) => (
              <BlurView
                key={band.reach}
                intensity={band.intensity}
                tint={scheme === "dark" ? "dark" : "light"}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  height: height * band.reach,
                }}
              />
            ))
          : null}
        {background ? (
          <Svg width="100%" height={height}>
            <Defs>
              <LinearGradient id="header-ground" x1="0" y1="0" x2="0" y2="1">
                {stops.map(([offset, opacity]) => (
                  <Stop
                    key={offset}
                    offset={offset}
                    stopColor={background}
                    stopOpacity={opacity}
                  />
                ))}
              </LinearGradient>
            </Defs>
            <Rect width="100%" height={height} fill="url(#header-ground)" />
          </Svg>
        ) : null}
      </View>
      {row ? (
        <Animated.View
          pointerEvents="box-none"
          style={[{ marginTop: top, height: BAR }, parts]}
          className="flex-row items-center gap-1 px-4"
        >
          {leading ?? (back ? <BackButton /> : null)}
          <View
            pointerEvents="box-none"
            className="min-w-0 flex-1 flex-row items-center"
          >
            {children}
          </View>
          {trailing}
        </Animated.View>
      ) : (
        <Animated.View
          pointerEvents="box-none"
          style={[{ marginTop: top, height: BAR }, parts]}
          className="flex-row items-center px-4"
        >
          {back ? <BackButton /> : null}
          <View
            pointerEvents="box-none"
            className="absolute inset-0 items-center justify-center"
          >
            {children}
          </View>
        </Animated.View>
      )}
    </Animated.View>
  );
}

/** The header's height from the top of the window, for the content to start below. */
export function useHeaderHeight() {
  return useTopRoom() + BAR;
}

/**
 * The way back, as each platform draws it: iOS 26's glass chevron, and Material's arrow. `label` and `onPress` name a
 * way back somewhere in particular (a subthread's "Back to {Bot}"); by default it goes back a page.
 */
export function BackButton({
  label = "Back",
  onPress,
}: {
  label?: string;
  onPress?: () => void;
} = {}) {
  const press =
    onPress ??
    (() => (router.canGoBack() ? router.back() : router.replace("/")));
  if (Platform.OS === "android")
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={8}
        onPress={press}
        className="-ml-2 size-10 items-center justify-center rounded-full active:bg-fill"
      >
        <Icon icon={IconArrowLeft} size={24} />
      </Pressable>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={press}
      className="active:opacity-60"
    >
      <BarGlyph>
        <Icon icon={IconChevronLeft} size={24} strokeWidth={2} />
      </BarGlyph>
    </Pressable>
  );
}

/**
 * A 44pt round button's face on the bar, as iOS 26 draws its bar buttons: on glass where there is glass, on the fill
 * colour where there isn't, and bare on Android, as Material's top app bar draws its icons. What presses it wraps it.
 */
export function BarGlyph({ children }: { children: ReactNode }) {
  if (Platform.OS === "android")
    return (
      <View className="size-11 items-center justify-center rounded-full">
        {children}
      </View>
    );
  return isLiquidGlassAvailable() ? (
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
      {children}
    </GlassView>
  ) : (
    <View className="size-11 items-center justify-center rounded-full bg-fill">
      {children}
    </View>
  );
}
