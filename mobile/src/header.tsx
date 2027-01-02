import { router } from "expo-router";
import type { SFSymbol } from "expo-symbols";
import {
  Platform,
  Pressable,
  useColorScheme,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable } from "uniwind";
import { Icon, IconButton, Text } from "./components";
import { IconChevronDown, IconHome, type TablerIcon } from "./icons";
import { HOME_HREF, type TabRoute, tabOf } from "./tabs-model";
import { useRedesign } from "./use-redesign";
import { sideRoom, WIDE } from "./wide";

/**
 * The native header in the scheme's colors, for every stack: the app's and each tab's. The way back
 * is the platform's own: iOS's back button (a glass chevron on iOS 26) with its edge swipe, and
 * Android's arrow with its back gesture.
 */
export function useHeaderOptions() {
  const [background, foreground] = useCSSVariable([
    "--color-background",
    "--color-foreground",
  ]) as (string | undefined)[];
  const scheme = useColorScheme();
  const wide = useWindowDimensions().width >= WIDE;
  return {
    // On a big screen (iPhone Duo open) iOS starts a page's title at the display's edge, its way back being in
    // the rail: the title heads the page's column instead, centered over it (BarTitle). A sheet keeps iOS's own
    // title, centered over the sheet (SHEET in app/_layout.tsx).
    ...(wide && Platform.OS === "ios"
      ? {
          headerTitle: ({ children }: { children: string }) => (
            <BarTitle>{children}</BarTitle>
          ),
        }
      : {}),
    // Android's top app bar starts its title at the display's edge too: on a big screen (a foldable open, a tablet)
    // it is Material's center-aligned top app bar instead, its title over the page's column.
    ...(wide && Platform.OS === "android"
      ? { headerTitleAlign: "center" as const }
      : {}),
    /*
     * The header's own light or dark, for what the system draws in it: the search field, its
     * keyboard, a menu. Left alone it follows React Navigation's theme, which is always light here.
     */
    headerUserInterfaceStyle: scheme === "dark" ? "dark" : "light",
    // Only the chevron: the screen it goes back to is the one the person just came from.
    headerBackButtonDisplayMode: "minimal",
    headerShadowVisible: false,
    headerTintColor: foreground,
    // A solid bar in the page's ground, with no line or fade where the page meets it.
    headerStyle: { backgroundColor: background },
    headerTitleStyle: { fontFamily: "Inter_600SemiBold", color: foreground },
    headerLargeTitleStyle: { fontFamily: "Inter_700Bold", color: foreground },
    headerLargeTitleShadowVisible: false,
    contentStyle: { backgroundColor: background },
  } as const;
}

/** A button in a header: its name for a screen reader, and its glyph on each platform. */
export type HeaderAction = {
  label: string;
  /** iOS: an SF Symbol, drawn by the system in the header's glass. */
  sf: SFSymbol;
  /** Android: the app's icon, in the toolbar. */
  icon: TablerIcon;
  onPress: () => void;
};

/**
 * Buttons at the right of a header, as each platform draws its own: on iOS, bar button items with SF
 * Symbols, which iOS 26 sets in its glass; on Android, icon buttons in the toolbar.
 */
export function headerActions(actions: HeaderAction[]) {
  if (Platform.OS === "ios")
    return {
      unstable_headerRightItems: () =>
        actions.map((action) => ({
          type: "button" as const,
          label: action.label,
          accessibilityLabel: action.label,
          icon: { type: "sfSymbol" as const, name: action.sf },
          onPress: action.onPress,
        })),
    } as const;
  return {
    headerRight: () => (
      <View className="flex-row items-center gap-1">
        {actions.map((action) => (
          <IconButton
            key={action.label}
            icon={action.icon}
            label={action.label}
            onPress={action.onPress}
          />
        ))}
      </View>
    ),
  } as const;
}

/**
 * A tab's own screen. Its title sits at the start of the bar, level with the screen's buttons at the
 * end: on iOS drawn in the bar's left slot, with no glass of its own; on Android it is Material's top
 * app bar title. The person's account is a tab of its own, so no header carries it.
 *
 * With `home` (the new design, `useTabRoot`), Home leads the bar, before the title: on iOS a bar button item with
 * SF Symbols' house, which iOS 26 sets in its glass; on Android an icon button before Material's title.
 */
export function tabRoot(
  title: string,
  actions: HeaderAction[] = [],
  home?: () => void,
  chooser?: HeadingChooser,
) {
  // The heading the bar draws: the tab's title, or what a chooser in its place shows (the Subthreads tab's Bot).
  const heading = chooser?.title ?? title;
  if (Platform.OS === "ios")
    return {
      title,
      headerTitle: "",
      headerLeft: () =>
        home ? (
          <View className="flex-row items-center gap-1">
            <HomeButton onPress={home} />
            <TabHeading title={heading} chooser={chooser} />
          </View>
        ) : (
          <TabHeading title={heading} chooser={chooser} inBar />
        ),
      unstable_headerLeftItems: () => [
        ...(home
          ? [
              {
                type: "button" as const,
                label: HOME_LABEL,
                accessibilityLabel: HOME_LABEL,
                icon: { type: "sfSymbol" as const, name: "house" as const },
                onPress: home,
              },
            ]
          : []),
        {
          type: "custom" as const,
          // Beside Home, the title follows it; alone, it lines up with the column's rows on a big screen.
          element: (
            <TabHeading title={heading} chooser={chooser} inBar={!home} />
          ),
          hidesSharedBackground: true,
        },
      ],
      ...headerActions(actions),
    } as const;
  return {
    title,
    ...(home ? { headerLeft: () => <HomeButton onPress={home} /> } : {}),
    ...(chooser
      ? { headerTitle: () => <TabHeading title={heading} chooser={chooser} /> }
      : {}),
    ...headerActions(actions),
  } as const;
}

/**
 * A tab's title that is also a choice, in the title's place: what it shows now (`title`), pressed to choose another,
 * with a small chevron after it, as the design's Subthreads title ("All Bots", or the Bot shown). `label` names the
 * choice for a screen reader, `hint` says what is shown now.
 */
export type HeadingChooser = {
  title: string;
  label: string;
  hint?: string;
  onPress: () => void;
};

/** Home's name, for its button and a screen reader. */
const HOME_LABEL = "Home";

/** Open Home (app/home.tsx) over the tabs, from the header's Home button. */
function goHome() {
  router.push(HOME_HREF);
}

/** The header's Home button where the bar takes a view of the app's own (Android, and iOS before bar items). */
function HomeButton({ onPress }: { onPress: () => void }) {
  return <IconButton icon={IconHome} label={HOME_LABEL} onPress={onPress} />;
}

/**
 * A tab stack's root screen options, in the design the person is offered: the tab's own title (Subthreads and Inbox
 * in the new design, Chats and Tasks today, ./tabs-model.ts), its buttons at the end, and, in the new design, Home at
 * the start. Each tab's stack layout calls it for its root screen:
 *
 *     <Stack.Screen name="bots" options={useTabRoot("(bots)", actions)} />
 *
 * Off, it is exactly `tabRoot(title, actions)`, today's header.
 */
export function useTabRoot(
  route: TabRoute,
  actions: HeaderAction[] = [],
  chooser?: HeadingChooser,
) {
  const { on } = useRedesign();
  return tabRoot(
    tabOf(on, route).label,
    actions,
    on ? goHome : undefined,
    on ? chooser : undefined,
  );
}

/**
 * Where iOS's bar starts its leading item on a big screen, from the window's edge: its layout margin. A header
 * item's own layout is never reported back (no onLayout), so this is iOS 27's value rather than a measured one.
 */
const BAR_START = 20;

/**
 * A tab's title at the start of iOS's bar, at the size of a large title that fits the bar's row. Also the
 * Chats list's own title when it is a column beside a conversation (iPhone Duo open).
 *
 * In the bar (`inBar`) on a big screen, where the page is a column in the middle (`ScrollScreen`, `ScreenList`),
 * it moves in to start where the column's rows do, so the title heads the column rather than the display's
 * edge.
 */
export function TabHeading({
  title,
  inBar = false,
  chooser,
}: {
  title: string;
  inBar?: boolean;
  /** The title chooses what the tab shows: pressed, it offers the choices (the Subthreads tab's Bot). */
  chooser?: HeadingChooser;
}) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // A row's text starts 16 points into the column (`ListRow`, a page's `px-4`); the bar starts its title BAR_START
  // in from the window's edge.
  const inset =
    inBar && width >= WIDE
      ? sideRoom(width - insets.left - insets.right) + 16 - BAR_START
      : 0;
  const text = (
    <Text
      accessibilityRole={chooser ? undefined : "header"}
      numberOfLines={1}
      className="shrink font-bold text-[28px] leading-[34px]"
    >
      {title}
    </Text>
  );
  return (
    <View style={inset > 0 ? { paddingLeft: inset } : undefined}>
      {chooser ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${chooser.label}, ${title}`}
          accessibilityHint={chooser.hint}
          onPress={chooser.onPress}
          hitSlop={6}
          className="max-w-[260px] flex-row items-center gap-2 active:opacity-60"
        >
          {text}
          <Icon icon={IconChevronDown} size={14} color="accent-muted" />
        </Pressable>
      ) : (
        text
      )}
    </View>
  );
}

/**
 * A page's title in iOS's bar on a big screen (useHeaderOptions): a title of the app's own, which iOS centers in
 * the bar, clear of the rail, over the page's column, rather than starting it at the display's edge.
 */
function BarTitle({ children }: { children: string }) {
  return (
    <Text
      accessibilityRole="header"
      numberOfLines={1}
      className="font-semibold text-[17px] leading-[22px]"
    >
      {children}
    </Text>
  );
}

/** A sheet's header: no way back in it, since a sheet is put away by swiping it down. */
export const NO_HEADER_LEFT = {
  headerLeft: () => null,
  unstable_headerLeftItems: () => [],
} as const;
