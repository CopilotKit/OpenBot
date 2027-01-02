import { NativeTabs } from "expo-router/native-tabs";
import { useCSSVariable } from "uniwind";
import { tabSpoken, tabsOf, waitingBadge } from "../../src/tabs-model";
import { useRedesign } from "../../src/use-redesign";
import { useWaitingCount } from "../../src/waiting-count";

/**
 * The Bots tab is OpenBot's orb as a flat glyph, at SF Symbols' line weight: an outline with the orb's
 * sheen, filled when the tab is open, tinted as the other tabs' icons are.
 */
const ORB = require("../../assets/tab-orb.png");
const ORB_FILLED = require("../../assets/tab-orb-filled.png");

/**
 * The signed-in app's tabs, in the platform's own tab bar: UIKit's on iOS (iOS 26's glass, with SF
 * Symbols), Material 3's navigation bar on Android (with Material Symbols). Each tab is a stack of its own with
 * the native header. A conversation, a Bot and the rest of what is pushed from a tab open in the app's stack
 * over the tabs, so the tab bar steps aside for them.
 *
 * What the tabs are called and drawn with is ../../src/tabs-model.ts: today's Chats, Bots (OpenBot's orb), Tasks and
 * your account, as icons with no words under them; in the new design, Subthreads, Bots, Inbox and Account, named under
 * their icons, with Home in each tab's header. Either way each tab keeps its route group, so every address a released
 * app or a notification opens still opens the same tab.
 *
 * The counting tab's badge (Tasks, or Inbox) counts what needs the person there (app/approvals.tsx). Its route group
 * keeps the name it had as Notifications. Everything else a person sets (routines, memory, skills, connections,
 * approvals, AI providers, organizations) is listed on Account.
 */
export default function TabsLayout() {
  // Notifications' own reads, so the badge always says what the list shows.
  const waiting = useWaitingCount(true);
  const { on } = useRedesign();
  const [foreground, muted, background, highlight, danger] = useCSSVariable([
    "--color-foreground",
    "--color-muted",
    "--color-background",
    "--color-sidebar-accent",
    "--color-danger",
  ]) as (string | undefined)[];
  const badge = waitingBadge(waiting);
  return (
    <NativeTabs
      // The open tab in the text color, the rest in the quieter one: the scheme has no brand blue.
      tintColor={foreground}
      iconColor={{ default: muted, selected: foreground }}
      // Android's bar on the screen's ground, with the sidebar's soft highlight behind the open tab.
      backgroundColor={background}
      indicatorColor={highlight}
      /*
       * The badge stays the platform's red in both designs: iOS draws its number in white and lets no app change that,
       * so the design's ink badge would be white on white in dark.
       */
      badgeBackgroundColor={danger}
      labelVisibilityMode={on ? "labeled" : "unlabeled"}
    >
      {tabsOf(on).map((tab) => (
        <NativeTabs.Trigger
          key={tab.route}
          name={tab.route}
          // Spoken: the tab's name, and how many need the person behind the counting one.
          accessibilityLabel={tabSpoken(tab, waiting)}
        >
          {tab.glyph.kind === "orb" ? (
            <NativeTabs.Trigger.Icon
              src={{ default: ORB, selected: ORB_FILLED }}
              renderingMode="template"
            />
          ) : (
            <NativeTabs.Trigger.Icon
              sf={{ default: tab.glyph.sf, selected: tab.glyph.sfSelected }}
              md={tab.glyph.md}
            />
          )}
          <NativeTabs.Trigger.Label hidden={!tab.labelShown}>
            {tab.label}
          </NativeTabs.Trigger.Label>
          {tab.counts && badge ? (
            <NativeTabs.Trigger.Badge>{badge}</NativeTabs.Trigger.Badge>
          ) : null}
        </NativeTabs.Trigger>
      ))}
    </NativeTabs>
  );
}
