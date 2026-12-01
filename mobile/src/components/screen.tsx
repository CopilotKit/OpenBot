import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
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
import { useCSSVariable, withUniwind } from "uniwind";
import { cn } from "./cn";

/** A scroll view that keeps the field being typed in above the keyboard, styled by class names. */
const AwareScrollView = withUniwind(KeyboardAwareScrollView);

/** How far above the keyboard the field being typed in sits. */
const ABOVE_KEYBOARD = 24;

/**
 * What the phone's bars leave of a screen: how tall the part is that none covers (under the header, over the
 * tab bar and the home indicator), and how far the header reaches into the screen from its top.
 */
type Seen = { height: number; top: number };

/**
 * What a `Screen` tells the list inside it (`ScreenList`): the room it has ({@link Seen}), so a list as tall as
 * that at least can put what it says while it is empty in the middle of what the person sees (`EmptyState`) and
 * is never made taller than the screen by it.
 */
const ScreenRoom = createContext<{ height: number | undefined } | undefined>(
  undefined,
);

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
 * A screen's ground: the scheme's `background`, under the native header the route draws. Nothing is drawn where
 * the content meets the header: it scrolls under the bar's own edge, as the phone's own apps do.
 */
export function Screen({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const [seen, setSeen] = useState<Seen>();
  const room = useMemo(() => ({ height: seen?.height }), [seen?.height]);
  return (
    <View className={cn("flex-1 bg-background", className)}>
      <ScreenRoom.Provider value={room}>{children}</ScreenRoom.Provider>
      <SeenProbe onChange={setSeen} />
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
}: {
  children: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  className?: string;
}) {
  const [seen, setSeen] = useState<Seen>();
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
        refreshControl={
          onRefresh ? (
            <Refresh refreshing={Boolean(refreshing)} onRefresh={onRefresh} />
          ) : undefined
        }
      >
        {children}
      </AwareScrollView>
      <SeenProbe onChange={setSeen} />
    </View>
  );
}

/**
 * A `Screen`'s long list: a `FlatList` as tall as what the person sees at least ({@link ScreenRoom}), so what
 * it says while it is empty stands in the middle of the screen. It takes what a `FlatList` takes.
 */
export function ScreenList<Item>(props: FlatListProps<Item>) {
  const room = useContext(ScreenRoom);
  return (
    <FlatList
      {...props}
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
