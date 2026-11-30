/**
 * The parts of the app that have no tab of their own, in the order they are listed: what the More menu offers
 * on iOS (app/(tabs)/_layout.tsx) and what the More screen lists on Android (app/(tabs)/(more)/more.tsx). One
 * list, so the two never say different things.
 *
 * It imports nothing, so it can be tested without a phone.
 */
export type MoreItem = {
  key: "routines" | "notifications" | "memory" | "skills" | "connections";
  title: string;
  /** What the screen's row says under the title. The menu has no room for it. */
  description: string;
  /** The screen it opens, in the app's stack over the tabs. */
  route: "/routines" | "/approvals" | "/memory" | "/skills" | "/connections";
  /** Its glyph in iOS's own set, which the platform's chrome is drawn with. */
  sf: string;
  /** The screen's second group, under "Your Bots". The menu draws a line before the first of them. */
  yourBots: boolean;
};

export const MORE_ITEMS: readonly MoreItem[] = [
  {
    key: "routines",
    title: "Routines",
    description: "What your Bots do for you on a schedule",
    route: "/routines",
    sf: "clock",
    yourBots: false,
  },
  {
    // What the Bots ask the person (approvals and questions), and whether this phone is told: one place.
    key: "notifications",
    title: "Notifications",
    description: "What your Bots ask you, and this phone's alerts",
    route: "/approvals",
    sf: "bell.badge",
    yourBots: false,
  },
  {
    key: "memory",
    title: "Memory",
    description: "What your Bots remember about you",
    route: "/memory",
    sf: "brain",
    yourBots: true,
  },
  {
    key: "skills",
    title: "Skills",
    description: "What your Bots know how to do",
    route: "/skills",
    sf: "book",
    yourBots: true,
  },
  {
    key: "connections",
    title: "Connections",
    description: "The apps your Bots use as you",
    route: "/connections",
    sf: "powerplug",
    yourBots: true,
  },
];

/** How many wait in Notifications, as a row says it: nothing for none, and no more than two digits. */
export function waitingLabel(count: number): string | undefined {
  if (count <= 0) return undefined;
  return count > 99 ? "99+" : String(count);
}

/** The same, as the menu says it under Notifications: "3 waiting". Nothing for none. */
export function waitingLine(count: number): string | undefined {
  const label = waitingLabel(count);
  return label ? `${label} waiting` : undefined;
}
