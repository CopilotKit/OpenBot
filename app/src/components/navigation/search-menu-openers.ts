import { useSyncExternalStore } from "react";
import type {
  PlanBot,
  PlanPanelOpeners,
} from "@/components/planning/openers";

/*
 * What the new design's frame opens, while it is drawn (search-menu-bridge.tsx): the plan panel, the
 * side panel's other views and focus mode. Kept apart from the openers themselves, so the search menu
 * reads them without loading the side panel, which loads the menu.
 */

export type FrameOpeners = {
  /** The plan panel: a Bot's tasks, routines, goals and Proactivity. */
  plan: PlanPanelOpeners;
  /** Workspace, in the side panel (Home's nine-dot button). */
  openWorkspace: () => void;
  /** A Bot's settings, in the side panel. */
  openBotSettings: (bot: PlanBot, chat: string | null) => void;
  /** A Bot's Plugins, a page of its settings. */
  openBotPlugins: (bot: PlanBot, chat: string | null) => void;
  /** A Bot's computer, in the side panel. */
  openComputer: (bot: PlanBot, chat: string | null) => void;
  /** A conversation's Files and links, in the side panel. */
  openFiles: (chat: string, bot: string | null) => void;
  /** Focus mode, where the frame offers it (not on a phone): whether it is on, and the switch. */
  focusMode: { offered: boolean; on: boolean; toggle: () => void };
};

let current: FrameOpeners | null = null;
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

/** Offers the openers; the returned function takes them back. */
export function offerFrameOpeners(openers: FrameOpeners): () => void {
  current = openers;
  changed();
  return () => {
    if (current !== openers) return;
    current = null;
    changed();
  };
}

/** The frame's openers, or null where no frame draws the side panel. */
export function useFrameOpeners(): FrameOpeners | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => null,
  );
}
