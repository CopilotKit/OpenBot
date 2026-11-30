import { usePathname } from "expo-router";
import { NativeTabs } from "expo-router/native-tabs";
import { Platform, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable } from "uniwind";
import { MoreMenu } from "../../src/more-menu";
import { useNeedsYouCount } from "../../src/needs-you-count";

/**
 * More is a menu on iOS: the bar's last button opens the system's own menu over the tab the person is on, and
 * what they pick opens in the app's stack (src/more-menu.tsx). A tab can't be told to open a menu, so the menu's
 * own clear button lies over the tab's, and takes the press. A press that misses it opens More as a tab with
 * the same list, which is what Android has: a menu rising from the navigation bar is not that platform's way.
 */
const MORE_IS_A_MENU = Platform.OS === "ios";

/**
 * Where iOS draws the bar's buttons, measured on the phone: the five share the bar's width less this much, the
 * bar is this tall, and it sits this far into the room the home indicator keeps. For the menu's button, which
 * lies over More, below.
 */
const BAR_SIDES = 57;
const BAR_HEIGHT = 62;
const BAR_INTO_HOME_ROOM = 12;

/**
 * The Bots tab is OpenBot's orb as a flat glyph, at SF Symbols' line weight: an outline with the orb's
 * sheen, filled when the tab is open, tinted as the other tabs' icons are.
 */
const ORB = require("../../assets/tab-orb.png");
const ORB_FILLED = require("../../assets/tab-orb-filled.png");

/**
 * The signed-in app's tabs, in the platform's own tab bar: UIKit's on iOS (iOS 26's glass, with SF
 * Symbols), Material 3's navigation bar on Android (with Material Symbols), as icons with no words
 * under them: Chats, Bots (OpenBot's orb), your account in the middle, Needs you and More. Each tab is a stack of
 * its own with the native header. A conversation, a Bot and the rest of what is pushed from a tab
 * open in the app's stack over the tabs, so the tab bar steps aside for them.
 */
export default function TabsLayout() {
  // Read again on each move between tabs, so starting or hiding something in Needs you shows here.
  const waiting = useNeedsYouCount(true, usePathname());
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [foreground, muted, background, highlight, danger] = useCSSVariable([
    "--color-foreground",
    "--color-muted",
    "--color-background",
    "--color-sidebar-accent",
    "--color-danger",
  ]) as (string | undefined)[];
  return (
    <View className="flex-1">
      <NativeTabs
        // The open tab in the text color, the rest in the quieter one: the scheme has no brand blue.
        tintColor={foreground}
        iconColor={{ default: muted, selected: foreground }}
        // Android's bar on the screen's ground, with the sidebar's soft highlight behind the open tab.
        backgroundColor={background}
        indicatorColor={highlight}
        badgeBackgroundColor={danger}
        labelVisibilityMode="unlabeled"
      >
        <NativeTabs.Trigger name="(conversations)" accessibilityLabel="Chats">
          <NativeTabs.Trigger.Icon
            sf={{
              default: "bubble.left.and.bubble.right",
              selected: "bubble.left.and.bubble.right.fill",
            }}
            md="forum"
          />
          <NativeTabs.Trigger.Label hidden>Chats</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="(bots)" accessibilityLabel="Bots">
          <NativeTabs.Trigger.Icon
            src={{ default: ORB, selected: ORB_FILLED }}
            renderingMode="template"
          />
          <NativeTabs.Trigger.Label hidden>Bots</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="(account)" accessibilityLabel="Account">
          <NativeTabs.Trigger.Icon
            sf={{
              default: "person.crop.circle",
              selected: "person.crop.circle.fill",
            }}
            md="account_circle"
          />
          <NativeTabs.Trigger.Label hidden>Account</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
        <NativeTabs.Trigger
          name="(needs-you)"
          // Icons only, so a screen reader is told what each tab is, and how many wait here.
          accessibilityLabel={
            waiting > 0 ? `Needs you, ${waiting} waiting` : "Needs you"
          }
        >
          <NativeTabs.Trigger.Icon
            sf={{ default: "bell", selected: "bell.fill" }}
            md="notifications"
          />
          <NativeTabs.Trigger.Label hidden>Needs you</NativeTabs.Trigger.Label>
          {waiting > 0 ? (
            <NativeTabs.Trigger.Badge>
              {waiting > 99 ? "99+" : String(waiting)}
            </NativeTabs.Trigger.Badge>
          ) : null}
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="(more)" accessibilityLabel="More">
          <NativeTabs.Trigger.Icon sf="ellipsis.circle" md="more_horiz" />
          <NativeTabs.Trigger.Label hidden>More</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
      </NativeTabs>
      {MORE_IS_A_MENU ? (
        // Over the bar's last button, at its size: the press opens the menu before the bar has it, so the
        // bar's highlight stays on the tab the person is on.
        <MoreMenu
          style={{
            position: "absolute",
            right: BAR_SIDES / 2,
            width: (width - BAR_SIDES) / 5,
            height: BAR_HEIGHT,
            bottom: Math.max(insets.bottom - BAR_INTO_HOME_ROOM, 8),
          }}
        />
      ) : null}
    </View>
  );
}
