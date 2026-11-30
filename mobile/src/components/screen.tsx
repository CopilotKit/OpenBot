import { useFocusEffect } from "expo-router";
import { HeaderHeightContext } from "expo-router/react-navigation";
import {
  type ComponentRef,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  FlatList,
  type FlatListProps,
  RefreshControl,
  type RefreshControlProps,
  View,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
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

/**
 * The top edge of a screen's content: what scrolls up toward the header fades into the page's ground
 * over a few points, rather than being cut off at a hard line by the bar.
 */
export function TopFade() {
  const background = useCSSVariable("--color-background") as string | undefined;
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
        <View
          pointerEvents="none"
          className="absolute right-0 left-0"
          style={{ top, height: FADE }}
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
        </View>
      )}
    </>
  );
}

/**
 * How tall the part of a screen is that no bar covers: under the header, over the tab bar and the home
 * indicator. A list as tall as this at least has room to put what it says while it is empty in the middle of
 * what the person sees (`EmptyState`), and is never made taller than the screen by it.
 */
const SeenHeight = createContext<number | undefined>(undefined);

/** {@link SeenHeight} for the screen this is drawn in: undefined until the phone has said. */
function useSeenHeight(): number | undefined {
  return useContext(SeenHeight);
}

/** Says the height once the phone knows it, and again each time a bar grows or goes. */
function Seen({ onChange }: { onChange: (height: number) => void }) {
  const frame = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  const height = Math.max(0, frame.height - insets.top - insets.bottom);
  useEffect(() => onChange(height), [height, onChange]);
  return null;
}

/**
 * Measures {@link SeenHeight} for the screen it lies over. The phone knows how far its bars reach into a view, and
 * a safe area provider of the screen's own reads that for this screen: the app's one provider, at the root, knows
 * only the status bar and the home indicator. It draws nothing and takes no touch, and nothing is drawn inside
 * it, so what the screen's own parts read as the safe area stays the app's.
 */
function SeenProbe({ onChange }: { onChange: (height: number) => void }) {
  return (
    <View pointerEvents="none" className="absolute inset-0">
      <SafeAreaProvider>
        <Seen onChange={onChange} />
      </SafeAreaProvider>
    </View>
  );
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
  const [seen, setSeen] = useState<number>();
  return (
    <View className={cn("flex-1 bg-background", className)}>
      <SeenHeight.Provider value={seen}>{children}</SeenHeight.Provider>
      <SeenProbe onChange={setSeen} />
      {fade ? <TopFade /> : null}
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
  const [seen, setSeen] = useState<number>();
  // Inside a View: as the screen's own first child, the scroll view leaves an iOS 26 large title blank.
  return (
    <View className="flex-1 bg-background">
      <AwareScrollView
        className="flex-1"
        contentContainerClassName={cn("gap-6 px-4 pt-6 pb-12", className)}
        // As tall as what the person sees, so a page with nothing on it yet says so in the middle (`EmptyState`).
        contentContainerStyle={{ minHeight: seen }}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        bottomOffset={ABOVE_KEYBOARD}
        refreshControl={
          onRefresh ? (
            <Refresh refreshing={Boolean(refreshing)} onRefresh={onRefresh} />
          ) : undefined
        }
      >
        {children}
      </AwareScrollView>
      <SeenProbe onChange={setSeen} />
      {fade ? <TopFade /> : null}
    </View>
  );
}

/**
 * A `Screen`'s long list: a `FlatList` as tall as what the person sees at least ({@link SeenHeight}), so what
 * it says while it is empty stands in the middle of the screen. It takes what a `FlatList` takes.
 */
export function ScreenList<Item>(props: FlatListProps<Item>) {
  const seen = useSeenHeight();
  return (
    <FlatList
      {...props}
      contentContainerStyle={[{ minHeight: seen }, props.contentContainerStyle]}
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
