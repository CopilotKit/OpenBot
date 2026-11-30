import { usePathname } from "expo-router";
import { NativeTabs } from "expo-router/native-tabs";
import { useState } from "react";
import { Platform, Pressable, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable } from "uniwind";
import { MoreMenu } from "../../src/more-menu";
import { useNeedsYouCount } from "../../src/needs-you-count";

/**
 * More is a menu on iOS: the bar's last button opens it over the tab the person is on, and what they pick opens
 * in the app's stack (src/more-menu.tsx). The tab is told not to open, and still says it was pressed. Android
 * keeps More as a tab with its list, where a menu rising from the navigation bar is not the platform's way.
 */
const MORE_IS_A_MENU = Platform.OS === "ios";

/**
 * Where iOS draws the bar's buttons, measured on the phone: the five share the bar's width less this much, the
 * bar is this tall, and it sits this far into the room the home indicator keeps. For the press that is caught
 * over More, below.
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
  return (
    <View className="flex-1">
      <NativeTabs
        screenListeners={{
          tabPress: (event) => {
            // The route's key starts with its name: only More's press opens the menu.
            if (MORE_IS_A_MENU && event.target?.startsWith("(more)"))
              setMenuOpen(true);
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
        <NativeTabs.Trigger
          name="(more)"
          accessibilityLabel="More"
          disabled={MORE_IS_A_MENU}
        >
          <NativeTabs.Trigger.Icon sf="ellipsis.circle" md="more_horiz" />
          <NativeTabs.Trigger.Label hidden>More</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
      </NativeTabs>
      {MORE_IS_A_MENU ? (
        <>
          {/*
           * The press on More is caught here, over the button, before the bar has it. A tab that is told not to
           * open still slid the bar's highlight to itself and back on every press. The tab stays told not to
           * open, for a screen reader, which presses the tab itself, and for a bar laid out another way.
           */}
          <Pressable
            accessible={false}
            onPress={() => setMenuOpen(true)}
            style={{
              position: "absolute",
              right: BAR_SIDES / 2,
              width: (width - BAR_SIDES) / 5,
              height: BAR_HEIGHT,
              bottom: Math.max(insets.bottom - BAR_INTO_HOME_ROOM, 8),
            }}
          />
          <MoreMenu open={menuOpen} onClose={() => setMenuOpen(false)} />
        </>
      ) : null}
    </View>
  );
}
