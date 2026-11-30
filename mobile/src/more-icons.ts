/**
 * Each part of More's glyph in the app's own set (Tabler), by the part's key (./more-items.ts): for Android's
 * menu (./more-menu.android.tsx) and for More as a screen (app/(tabs)/(more)/more.tsx). iOS's menu draws the
 * phone's own glyphs, which the list names itself (`sf`).
 */
import {
  IconBell,
  IconBook,
  IconBrain,
  IconClock,
  IconPlug,
  type TablerIcon,
} from "./icons";
import type { MoreItem } from "./more-items";

export const MORE_ICONS: Record<MoreItem["key"], TablerIcon> = {
  routines: IconClock,
  notifications: IconBell,
  memory: IconBrain,
  skills: IconBook,
  connections: IconPlug,
};
