import { usePathname } from "expo-router";
import { NativeTabs } from "expo-router/native-tabs";
import { useState } from "react";
import { Platform, Pressable, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable } from "uniwind";
import { MoreMenu } from "../../src/more-menu";
import { useWaitingCount } from "../../src/waiting-count";

/**
 * More is a menu: the bar's last button opens it over the tab the person is on, and what they pick opens in the
 * app's stack. On iOS it is drawn by the app above the bar (src/more-menu.tsx), and on Android it is Material's
 * own (src/more-menu.android.tsx). The tab is told not to open, and still says it was pressed. Where a press
 * opens the tab all the same, it is the same list as a screen (app/(tabs)/(more)/more.tsx).
 */

/** How many tabs the bar has. */
const TABS = 4;

/**
 * Where iOS draws the bar's buttons, measured on the phone: they share the bar's width less this much, the bar
 * is this tall, and it sits this far into the room the home indicator keeps. For the press that is caught over
 * More, below.
 */
const BAR_SIDES = 57;
const BAR_HEIGHT = 62;
const BAR_INTO_HOME_ROOM = 12;

/** Material's navigation bar: its buttons share the screen's width, and it is this tall from the screen's foot. */
const ANDROID_BAR_HEIGHT = 80;
const MENU_GAP = 8;

/**
 * The Bots tab is OpenBot's orb as a flat glyph, at SF Symbols' line weight: an outline with the orb's
 * sheen, filled when the tab is open, tinted as the other tabs' icons are.
 */
const ORB = require("../../assets/tab-orb.png");
const ORB_FILLED = require("../../assets/tab-orb-filled.png");

/**
 * The signed-in app's tabs, in the platform's own tab bar: UIKit's on iOS (iOS 26's glass, with SF
 * Symbols), Material 3's navigation bar on Android (with Material Symbols), as icons with no words
 * under them: Chats, Bots (OpenBot's orb), your account and More. Each tab is a stack of its own with the
 * native header. A conversation, a Bot and the rest of what is pushed from a tab open in the app's stack over
 * the tabs, so the tab bar steps aside for them.
 *
 * More's badge counts what waits on the person, which Notifications lists (app/approvals.tsx): it is in More,
 * so the count is on the way to it.
 */
export default function TabsLayout() {
  // Read again on each move between screens, so answering or hiding something in Notifications shows here.
  const waiting = useWaitingCount(true, usePathname());
  const [menuOpen, setMenuOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [foreground, muted, background, highlight, danger] = useCSSVariable([
    "--color-foreground",
    "--color-muted",
    "--color-background",
    "--color-sidebar-accent",
    "--color-danger",
  ]) as (string | undefined)[];
  // Where the bar's last button is, on each platform.
  const moreButton =
    Platform.OS === "ios"
      ? ({
          position: "absolute",
          right: BAR_SIDES / 2,
          width: (width - BAR_SIDES) / TABS,
          height: BAR_HEIGHT,
          bottom: Math.max(insets.bottom - BAR_INTO_HOME_ROOM, 8),
        } as const)
      : ({
          position: "absolute",
          // Clear of the screen's edge, which the menu lines up with.
          right: MENU_GAP,
          width: width / TABS - MENU_GAP,
          // A little taller than the bar, so the menu stands clear of it and its shadow has room.
          height: ANDROID_BAR_HEIGHT + MENU_GAP,
          bottom: 0,
        } as const);
  return (
    <View className="flex-1">
      <NativeTabs
        screenListeners={{
          tabPress: (event) => {
            // The route's key starts with its name: only More's press opens the menu.
            if (event.target?.startsWith("(more)")) setMenuOpen(true);
          },
        }}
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
          name="(more)"
          // Icons only, so a screen reader is told what the tab is, and how many wait behind it.
          accessibilityLabel={
            waiting > 0 ? `More, ${waiting} waiting for you` : "More"
          }
          disabled
        >
          <NativeTabs.Trigger.Icon sf="ellipsis.circle" md="more_horiz" />
          <NativeTabs.Trigger.Label hidden>More</NativeTabs.Trigger.Label>
          {waiting > 0 ? (
            <NativeTabs.Trigger.Badge>
              {waiting > 99 ? "99+" : String(waiting)}
            </NativeTabs.Trigger.Badge>
          ) : null}
        </NativeTabs.Trigger>
      </NativeTabs>
      {/*
       * The press on More is caught over the button, before the bar has it: by the button below on iOS, and by
       * the menu's own on Android. A tab that is told not to open still slid the bar's highlight to itself and
       * back on every press. The tab stays told not to open, for a screen reader, which presses the tab itself,
       * and for a bar laid out another way.
       */}
      {Platform.OS === "ios" ? (
        <Pressable
          accessible={false}
          onPress={() => setMenuOpen(true)}
          style={moreButton}
        />
      ) : null}
      <MoreMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        count={waiting}
        anchor={moreButton}
      />
    </View>
  );
}
