import type { Href } from "expo-router";
import {
  IconBook,
  IconBrain,
  IconChecks,
  IconClock,
  IconPlug,
  IconSparkles,
  IconStack2,
  type TablerIcon,
} from "../icons";

/** A row that opens a screen: its glyph, its name, and where it goes. */
export type SettingsPlace = { icon: TablerIcon; title: string; href: Href };

/** Where Every Bot's page is, in the new design. */
export const EVERY_BOT_HREF = "/every-bot" as const;

/**
 * Account's "Your Bots" in the new design, as the design and the web app's General draw it on a phone: Every Bot, which
 * opens a page of its own, and Connectors.
 */
export const YOUR_BOTS: readonly SettingsPlace[] = [
  { icon: IconStack2, title: "Every Bot", href: EVERY_BOT_HREF },
  { icon: IconPlug, title: "Connectors", href: "/connections" },
];

/**
 * Every Bot's page in the new design: what is set once for all of a person's Bots, in the web app's order (AI providers,
 * Routines, Memory, Skills, Connectors, Approvals). Each opens the screen today's Account opens for it. The web's
 * Computer and Activity rows have no phone screen today, so they aren't here.
 */
export const EVERY_BOT_PAGE: readonly SettingsPlace[] = [
  { icon: IconSparkles, title: "AI providers", href: "/setup/ai" },
  { icon: IconClock, title: "Routines", href: "/routines" },
  { icon: IconBrain, title: "Memory", href: "/memory" },
  { icon: IconBook, title: "Skills", href: "/skills" },
  { icon: IconPlug, title: "Connectors", href: "/connections" },
  { icon: IconChecks, title: "Approvals", href: "/rules" },
];
