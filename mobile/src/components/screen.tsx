import { useFocusEffect } from "expo-router";
import { HeaderHeightContext } from "expo-router/react-navigation";
import {
  type ComponentRef,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  FlatList,
  type FlatListProps,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  RefreshControl,
  type RefreshControlProps,
  View,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import {
  SafeAreaProvider,
  useSafeAreaFrame,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useCSSVariable, withUniwind } from "uniwind";
import { cn } from "./cn";

/** A scroll view that keeps the field being typed in above the keyboard, styled by class names. */
const AwareScrollView = withUniwind(KeyboardAwareScrollView);

/** How far above the keyboard the field being typed in sits. */
const ABOVE_KEYBOARD = 24;

/** How far above the header's edge what scrolls under it fades into the page. */
const FADE = 36;

/** How far a page has to be scrolled before its top counts as under the header. */
const UNDER = 6;

/**
 * The top edge of a screen's content: what scrolls up toward the header fades into the page's ground
 * over a few points, rather than being cut off at a hard line by the bar.
 *
 * `under` is whether anything has scrolled under the header. A page at rest has nothing there, and the fade
 * would only lie over the page's own first lines, so it shows once the page is scrolled. A screen whose list
 * doesn't say (`under` is undefined) keeps it always.
 */
export function TopFade({ under }: { under?: boolean }) {
  const background = useCSSVariable("--color-background") as string | undefined;
  const shown = useSharedValue(under === false ? 0 : 1);
  useEffect(() => {
    shown.value = withTiming(under === false ? 0 : 1, { duration: 160 });
  }, [under, shown]);
  const fading = useAnimatedStyle(() => ({ opacity: shown.value }));
  // The header's bottom edge, from the top of the window (it counts the status bar). Some screens' content runs
  // under the header and some starts below it, so where this screen starts is measured, and the fade sits at the
  // header's edge either way: never inside the content, never hidden behind the bar.
  const headerBottom = useContext(HeaderHeightContext) ?? 0;
  const [screenTop, setScreenTop] = useState<number | null>(null);
  const probe = useRef<ComponentRef<typeof View>>(null);
  // Measured again once the screen has settled and each time it comes back into view: its first layout can come
  // before the stack has put it below the header, and a later move doesn't lay this view out again.
  const measure = useCallback(() => {
    probe.current?.measureInWindow((_, y) => setScreenTop(Math.round(y)));
  }, []);
  useFocusEffect(
    useCallback(() => {
      const timers = [0, 250, 600, 1200].map((ms) => setTimeout(measure, ms));
      return () => {
        for (const timer of timers) clearTimeout(timer);
      };
    }, [measure]),
  );
  if (!background) return null;
  const top = screenTop === null ? null : Math.max(0, headerBottom - screenTop);
  return (
    <>
      <View
        ref={probe}
        collapsable={false}
        pointerEvents="none"
        className="absolute top-0 left-0 h-px w-px"
        onLayout={measure}
      />
      {top === null ? null : (
        <Animated.View
          pointerEvents="none"
          style={[
            { position: "absolute", left: 0, right: 0, top, height: FADE },
            fading,
          ]}
        >
          <Svg width="100%" height={FADE}>
            <Defs>
              <LinearGradient id="top-fade" x1="0" y1="0" x2="0" y2="1">
                {/* Eased, not straight: nearly solid at the bar, then a long soft tail, so no edge reads as a line. */}
                <Stop offset="0" stopColor={background} stopOpacity="1" />
                <Stop offset="0.25" stopColor={background} stopOpacity="0.92" />
                <Stop offset="0.5" stopColor={background} stopOpacity="0.62" />
                <Stop offset="0.75" stopColor={background} stopOpacity="0.25" />
                <Stop offset="1" stopColor={background} stopOpacity="0" />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height={FADE} fill="url(#top-fade)" />
          </Svg>
        </Animated.View>
      )}
    </>
  );
}

/**
 * What the phone's bars leave of a screen: how tall the part is that none covers (under the header, over the
 * tab bar and the home indicator), and how far the header reaches into the screen from its top.
 */
type Seen = { height: number; top: number };

/**
 * What a `Screen` tells the list inside it (`ScreenList`): the room it has ({@link Seen}), so a list as tall as
 * that at least can put what it says while it is empty in the middle of what the person sees (`EmptyState`) and
 * is never made taller than the screen by it, and where to say how far it is scrolled, for the fade at the top.
 */
const ScreenRoom = createContext<
  { height: number | undefined; scrolledTo: (y: number) => void } | undefined
>(undefined);

/** Says what the bars leave once the phone knows it, and again each time a bar grows or goes. */
function SeenReader({ onChange }: { onChange: (seen: Seen) => void }) {
  const frame = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  const height = Math.max(0, frame.height - insets.top - insets.bottom);
  const top = insets.top;
  useEffect(() => onChange({ height, top }), [height, top, onChange]);
  return null;
}

/**
 * Measures {@link Seen} for the screen it lies over. The phone knows how far its bars reach into a view, and a
 * safe area provider of the screen's own reads that for this screen: the app's one provider, at the root, knows
 * only the status bar and the home indicator. It draws nothing and takes no touch, and nothing is drawn inside
 * it, so what the screen's own parts read as the safe area stays the app's.
 */
function SeenProbe({ onChange }: { onChange: (seen: Seen) => void }) {
  return (
    <View pointerEvents="none" className="absolute inset-0">
      <SafeAreaProvider>
        <SeenReader onChange={onChange} />
      </SafeAreaProvider>
    </View>
  );
}

/**
 * A screen's room, and whether its page is scrolled under the header. A page at rest starts where the header
 * ends: scrolled to minus the header's reach where the page runs under the header, and to nothing where it
 * starts below it. `under` is undefined until a list has said where it is.
 */
function useScreenRoom() {
  const [seen, setSeen] = useState<Seen>();
  const [under, setUnder] = useState<boolean>();
  // Read when a list says where it is, so what says it stays the same as the header grows and shrinks.
  const top = useRef(0);
  top.current = seen?.top ?? 0;
  const scrolledTo = useCallback(
    (y: number) => setUnder(y + top.current > UNDER),
    [],
  );
  return { seen, setSeen, under, scrolledTo };
}

/** A screen's ground: the scheme's `background`, under the native header the route draws. */
export function Screen({
  children,
  className,
  fade = true,
}: {
  children: ReactNode;
  className?: string;
  /** False in a sheet, which has no header for its content to fade under. */
  fade?: boolean;
}) {
  const { seen, setSeen, under, scrolledTo } = useScreenRoom();
  const room = useMemo(
    () => ({ height: seen?.height, scrolledTo }),
    [seen?.height, scrolledTo],
  );
  return (
    <View className={cn("flex-1 bg-background", className)}>
      <ScreenRoom.Provider value={room}>{children}</ScreenRoom.Provider>
      <SeenProbe onChange={setSeen} />
      {fade ? <TopFade under={under} /> : null}
    </View>
  );
}

/**
 * A screen that scrolls, with pull to refresh when it can load again. For a short page of
 * sections, and for forms: the field being typed in scrolls above the keyboard, everything below
 * it (a form's button) can be scrolled to while the keyboard is up, and dragging the page down
 * puts the keyboard away. A long list (conversations, messages) is a `FlatList` instead
 * (docs/app-guidelines.md).
 */
export function ScrollScreen({
  children,
  refreshing,
  onRefresh,
  className,
  fade = true,
}: {
  children: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  className?: string;
  /** False in a sheet, which has no header for its content to fade under. */
  fade?: boolean;
}) {
  const { seen, setSeen, under, scrolledTo } = useScreenRoom();
  // Inside a View: as the screen's own first child, the scroll view leaves an iOS 26 large title blank.
  return (
    <View className="flex-1 bg-background">
      <AwareScrollView
        className="flex-1"
        contentContainerClassName={cn("gap-6 px-4 pt-6 pb-12", className)}
        // As tall as what the person sees, so a page with nothing on it yet says so in the middle (`EmptyState`).
        contentContainerStyle={{ minHeight: seen?.height }}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        bottomOffset={ABOVE_KEYBOARD}
        onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) =>
          scrolledTo(event.nativeEvent.contentOffset.y)
        }
        refreshControl={
          onRefresh ? (
            <Refresh refreshing={Boolean(refreshing)} onRefresh={onRefresh} />
          ) : undefined
        }
      >
        {children}
      </AwareScrollView>
      <SeenProbe onChange={setSeen} />
      {/* A page that hasn't been scrolled yet is at rest: nothing is under the header. */}
      {fade ? <TopFade under={under ?? false} /> : null}
    </View>
  );
}

/**
 * A `Screen`'s long list: a `FlatList` as tall as what the person sees at least ({@link ScreenRoom}), so what
 * it says while it is empty stands in the middle of the screen, and one that says how far it is scrolled, so
 * the fade at the top shows only over what has scrolled under the header. It takes what a `FlatList` takes.
 */
export function ScreenList<Item>(props: FlatListProps<Item>) {
  const room = useContext(ScreenRoom);
  const scrolledTo = room?.scrolledTo;
  // At rest until it scrolls.
  useEffect(() => scrolledTo?.(Number.NEGATIVE_INFINITY), [scrolledTo]);
  const { onScroll } = props;
  return (
    <FlatList
      {...props}
      scrollEventThrottle={props.scrollEventThrottle ?? 16}
      onScroll={(event) => {
        scrolledTo?.(event.nativeEvent.contentOffset.y);
        onScroll?.(event);
      }}
      contentContainerStyle={[
        { minHeight: room?.height },
        props.contentContainerStyle,
      ]}
    />
  );
}

/** Pull to refresh, its spinner in the scheme's quieter text color. */
export function Refresh({
  refreshing,
  onRefresh,
  ...passed
}: RefreshControlProps) {
  const color = useCSSVariable("--color-muted") as string | undefined;
  return (
    <RefreshControl
      // What a scroll view hands its refresh control: on Android the control wraps the scroll view, so it
      // gets the scroll view as its child and the scroll view's size as its style. Dropped, the list is lost.
      {...passed}
      refreshing={refreshing}
      onRefresh={onRefresh}
      tintColor={color}
      colors={color ? [color] : undefined}
    />
  );
}
