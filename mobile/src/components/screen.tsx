import {
  createContext,
  type ReactNode,
  type Ref,
  useContext,
  useEffect,
  useState,
} from "react";
import {
  FlatList,
  type FlatListProps,
  RefreshControl,
  type RefreshControlProps,
  ScrollView,
  type ScrollViewProps,
  SectionList,
  type SectionListProps,
  View,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import {
  SafeAreaProvider,
  useSafeAreaFrame,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { useCSSVariable, withUniwind } from "uniwind";
import { sideRoom } from "../wide";
import { cn } from "./cn";

/** A scroll view that keeps the field being typed in above the keyboard, styled by class names. */
const AwareScrollView = withUniwind(KeyboardAwareScrollView);

/** How far above the keyboard the field being typed in sits. */
const ABOVE_KEYBOARD = 24;

/**
 * What the phone's bars leave of a screen: how tall the part is that none covers (under the header, over the
 * tab bar and the home indicator), and how far the header reaches into the screen from its top. Also how wide
 * the screen is, and how far bars reach in from its sides: on iPhone Duo open, the tab bar's rail on one side
 * and the status bar on the other.
 */
type Seen = {
  height: number;
  top: number;
  width: number;
  left: number;
  right: number;
};

/**
 * What a `Screen` tells the list inside it (`ScreenList`): the room it has ({@link Seen}), so a list as tall as
 * that at least can put what it says while it is empty in the middle of what the person sees (`EmptyState`) and
 * is never made taller than the screen by it, and keeps clear of the bars at its sides.
 */
const ScreenRoom = createContext<Seen | undefined>(undefined);

/**
 * The padding of a scroll view as wide as its screen ({@link Seen}) on a big screen (iPhone Duo open): clear of
 * the bars at its sides, with what it holds in a column `READING` wide in the middle of what is left, rather
 * than across the whole display. Nothing on a phone held upright, which has neither. On the scroll view itself,
 * so a page's own margins (its `px-*`) stay inside the column, and it scrolls from anywhere across the display.
 */
function readingPadding(seen: Seen | undefined) {
  if (!seen) return undefined;
  const side = sideRoom(seen.width - seen.left - seen.right);
  if (!seen.left && !seen.right && !side) return undefined;
  return { paddingLeft: seen.left + side, paddingRight: seen.right + side };
}

/** Says what the bars leave once the phone knows it, and again each time a bar grows or goes. */
function SeenReader({ onChange }: { onChange: (seen: Seen) => void }) {
  const frame = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  const height = Math.max(0, frame.height - insets.top - insets.bottom);
  const { top, left, right } = insets;
  const { width } = frame;
  useEffect(
    () => onChange({ height, top, width, left, right }),
    [height, top, width, left, right, onChange],
  );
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
  // A new `seen` only when one of its sizes changes (SeenReader), so the list under it reads it again only then.
  const room = seen;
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
        style={readingPadding(seen)}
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
export function ScreenList<Item>({
  keyboardAware,
  ...props
}: FlatListProps<Item> & {
  /** Keep a field being typed in one of its rows above the keyboard, as a `ScrollScreen` does. */
  keyboardAware?: boolean;
  /** The list itself, for a screen that scrolls it to a row (Inbox, to the row a link names). */
  ref?: Ref<FlatList<Item>>;
}) {
  const room = useContext(ScreenRoom);
  // A list as wide as its screen keeps clear of the screen's side bars, in a column in the middle on a big screen
  // (readingPadding). One in a column of its own beside another (the Chats list, iPhone Duo open) takes neither.
  const [width, setWidth] = useState<number>();
  const spans =
    room !== undefined && width !== undefined && width >= room.width - 1;
  const { onLayout } = props;
  return (
    <FlatList
      {...props}
      {...(keyboardAware
        ? {
            keyboardShouldPersistTaps: "handled" as const,
            keyboardDismissMode: "interactive" as const,
            renderScrollComponent: (scroll: ScrollViewProps) => (
              <KeyboardAwareScrollView
                {...scroll}
                bottomOffset={ABOVE_KEYBOARD}
              />
            ),
          }
        : {})}
      onLayout={(event) => {
        setWidth(event.nativeEvent.layout.width);
        onLayout?.(event);
      }}
      style={[spans ? readingPadding(room) : undefined, props.style]}
      contentContainerStyle={[
        { minHeight: room?.height },
        props.contentContainerStyle,
      ]}
    />
  );
}

/**
 * A `Screen`'s long list in groups (a Bot's chats by day, memories, skills, routines by Bot): a `SectionList`, so
 * only the rows near what the person sees are drawn, as tall as the screen at least, clear of the side bars and in
 * a column in the middle on a big screen. `keyboardAware` keeps a field being typed in one of its rows above the
 * keyboard, as a `ScrollScreen` does. Its rows are `CardRow`s and its section headers `SectionHeading`s, so it looks
 * as the same page drawn with `Section` and `Rows` would.
 */
export function ScreenSectionList<Item, Group>({
  keyboardAware,
  ...props
}: SectionListProps<Item, Group> & { keyboardAware?: boolean }) {
  const room = useContext(ScreenRoom);
  return (
    <SectionList
      stickySectionHeadersEnabled={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={keyboardAware ? "interactive" : "on-drag"}
      contentInsetAdjustmentBehavior="automatic"
      {...props}
      renderScrollComponent={
        keyboardAware
          ? (scroll) => (
              <KeyboardAwareScrollView
                {...scroll}
                bottomOffset={ABOVE_KEYBOARD}
              />
            )
          : props.renderScrollComponent
      }
      style={[readingPadding(room), props.style]}
      contentContainerStyle={[
        { minHeight: room?.height },
        props.contentContainerStyle,
      ]}
    />
  );
}

/**
 * A `Screen`'s own scroll view across the screen's width, for a page that is not a `ScrollScreen` (a Bot's page):
 * clear of the side bars, in a column in the middle on a big screen ({@link readingPadding}). It takes what a
 * `ScrollView` takes.
 */
export function ScreenScrollView(props: ScrollViewProps) {
  const room = useContext(ScreenRoom);
  return <ScrollView {...props} style={[readingPadding(room), props.style]} />;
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
