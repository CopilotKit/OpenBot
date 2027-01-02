import { useEffect, useMemo } from "react";
import {
  openBotPage,
  openBotSettings,
} from "@/components/bot-settings/open-bot-settings";
import { openFilesPanel } from "@/components/channels/files-side-panel";
import { useOpenComputerPanel } from "@/components/computer/redesign-computer";
import { usePlanPanel } from "@/components/planning/openers";
import { useRailsNavigation } from "@/components/redesign-shell/rails-toggle";
import { useShell } from "@/components/redesign-shell/shell-state";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { openWorkspace } from "@/components/workspace/workspace";
import { type FrameOpeners, offerFrameOpeners } from "./search-menu-openers";

/**
 * Hands the new design's frame's openers to the search menu, which is drawn outside the frame (it
 * opens from any signed-in page): its "{Bot} tasks", "{Bot} routines", "Goals" and Proactivity open
 * the Bot's plan panel; Workspace, "{Bot} settings", Plugins, Computer and Files and links open their
 * side panels; Enter and Exit focus mode switch it as Shift+Mod+B does. Each through the opener its
 * own button uses. Drawn once, by the frame.
 */
export function SearchMenuBridge() {
  const plan = usePlanPanel();
  const panel = useSidePanel();
  const shell = useShell();
  const rails = useRailsNavigation();
  const openComputer = useOpenComputerPanel();
  const { small, focusMode } = shell;
  const openers = useMemo<FrameOpeners>(
    () => ({
      plan,
      openWorkspace: () => openWorkspace(panel),
      openBotSettings: (bot, chat) =>
        openBotSettings(panel, { botId: bot.id, chatId: chat }),
      openBotPlugins: (bot, chat) =>
        openBotPage(panel, { botId: bot.id, chatId: chat }, "connectors"),
      openComputer: (bot, chat) =>
        openComputer({ botId: bot.id, name: bot.name, chat }),
      openFiles: (chat, bot) => openFilesPanel(panel, { chat, bot }),
      focusMode: {
        offered: !small,
        on: focusMode,
        // As Shift+Mod+B does (rails-toggle.tsx): the side panel closes, then both rails go or come back.
        toggle: () => {
          panel.close({ focus: false });
          rails(focusMode, !focusMode);
        },
      },
    }),
    [plan, panel, openComputer, rails, small, focusMode],
  );
  useEffect(() => offerFrameOpeners(openers), [openers]);
  return null;
}
