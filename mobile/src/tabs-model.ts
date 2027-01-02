/**
 * The signed-in app's four tabs, as words and glyphs, in today's design and in the new one. A pure rule, so the tab bar
 * (app/(tabs)/_layout.tsx) and each tab's header draw from one place and tests/tabs-model.test.ts holds both designs.
 *
 * THE ROUTES NEVER CHANGE. Each tab keeps the route group it has always had, so every address a released app, a push or
 * a link opens still opens the same tab: `(conversations)` is Subthreads, `(notifications)` is Inbox. Only what a person
 * reads and hears changes, and only while the new design is on.
 *
 * - Off: today's tabs, unchanged: Chats, Bots (OpenBot's orb), Tasks and Account, as icons with no words under them.
 * - On: Subthreads, Bots, Inbox and Account, with their names under their icons, and Home in each tab's header
 *   (./header.tsx). Inbox keeps Tasks' spoken waiting count and its 99+ badge.
 */
import type { AndroidSymbol, SFSymbol } from "expo-symbols";

/** A tab's route group, the name the tab bar and released links know it by. */
export type TabRoute =
  | "(conversations)"
  | "(bots)"
  | "(notifications)"
  | "(account)";

export type TabGlyph =
  /** An SF Symbol on iOS and a Material Symbol on Android, filled when the tab is open. */
  | { kind: "symbol"; sf: SFSymbol; sfSelected: SFSymbol; md: AndroidSymbol }
  /** OpenBot's orb as a flat glyph: today's Bots tab. */
  | { kind: "orb" };

export type Tab = {
  route: TabRoute;
  /** What the tab is called: its label, its header's title. */
  label: string;
  /** Whether the label is drawn under the icon. */
  labelShown: boolean;
  glyph: TabGlyph;
  /** Whether the tab carries the waiting count (its badge and its spoken count). */
  counts: boolean;
};

const TODAY: readonly Tab[] = [
  {
    route: "(conversations)",
    label: "Chats",
    labelShown: false,
    glyph: {
      kind: "symbol",
      sf: "bubble.left.and.bubble.right",
      sfSelected: "bubble.left.and.bubble.right.fill",
      md: "forum",
    },
    counts: false,
  },
  {
    route: "(bots)",
    label: "Bots",
    labelShown: false,
    glyph: { kind: "orb" },
    counts: false,
  },
  {
    route: "(notifications)",
    label: "Tasks",
    labelShown: false,
    glyph: {
      kind: "symbol",
      sf: "checklist",
      sfSelected: "checklist.checked",
      md: "checklist",
    },
    counts: true,
  },
  {
    route: "(account)",
    label: "Account",
    labelShown: false,
    glyph: {
      kind: "symbol",
      sf: "person.crop.circle",
      sfSelected: "person.crop.circle.fill",
      md: "account_circle",
    },
    counts: false,
  },
];

/** The new design's tabs: the design's glyphs (a speech bubble, a grid of four, a tray, a person in a circle). */
const REDESIGN: readonly Tab[] = [
  {
    route: "(conversations)",
    label: "Subthreads",
    labelShown: true,
    glyph: {
      kind: "symbol",
      sf: "text.bubble",
      sfSelected: "text.bubble.fill",
      md: "chat",
    },
    counts: false,
  },
  {
    route: "(bots)",
    label: "Bots",
    labelShown: true,
    glyph: {
      kind: "symbol",
      sf: "square.grid.2x2",
      sfSelected: "square.grid.2x2.fill",
      md: "grid_view",
    },
    counts: false,
  },
  {
    route: "(notifications)",
    label: "Inbox",
    labelShown: true,
    glyph: { kind: "symbol", sf: "tray", sfSelected: "tray.fill", md: "inbox" },
    counts: true,
  },
  {
    route: "(account)",
    label: "Account",
    labelShown: true,
    glyph: {
      kind: "symbol",
      sf: "person.crop.circle",
      sfSelected: "person.crop.circle.fill",
      md: "account_circle",
    },
    counts: false,
  },
];

/** The tabs, in order, for the design the person is offered (`on`: the new design's switch, ./redesign.ts). */
export function tabsOf(on: boolean): readonly Tab[] {
  return on ? REDESIGN : TODAY;
}

/** One tab, for its header's title. */
export function tabOf(on: boolean, route: TabRoute): Tab {
  const tab = tabsOf(on).find((one) => one.route === route);
  if (!tab) throw new Error(`no tab ${route}`);
  return tab;
}

/** The badge on the counting tab: the count, 99+ past 99, or none at all. */
export function waitingBadge(waiting: number): string | null {
  if (!(waiting > 0)) return null;
  return waiting > 99 ? "99+" : String(Math.floor(waiting));
}

/** What a screen reader says for a tab: its name, and how many are for review on the counting tab. */
export function tabSpoken(tab: Tab, waiting: number): string {
  return tab.counts && waiting > 0
    ? `${tab.label}, ${waiting} for review`
    : tab.label;
}

/** Where the header's Home button goes, in the new design. */
export const HOME_HREF = "/home" as const;
