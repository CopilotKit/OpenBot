import { useCallback } from "react";
import { useOpenArtifact } from "@/components/artifacts/artifact-tool-cards";
import {
  type SidePanel,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { showInChat } from "@/lib/channels/show-in-chat";
import { FILES_AND_LINKS, FilesAndLinksPanel } from "./conversation-files";

/*
 * A CONVERSATION'S FILES AND LINKS IN THE NEW DESIGN'S SIDE PANEL, for a press outside the
 * conversation's own header: Computer settings' Files and links. It opens as a panel of its own, with
 * Back to where it was opened from, as the computer panel does (`useOpenComputerPanel`). The list and
 * what its presses open are the conversation's own (`FilesAndLinksPanel`): an artifact opens beside
 * the conversation as its card opens it, and Show in chat takes the transcript to the item.
 */

/** The panel's name in the side panel's way back. */
export const FILES_PANEL = "files";

/** The list, with what its presses open from the side panel. */
function FilesInPanel({ conversationId }: { conversationId: string }) {
  const openArtifact = useOpenArtifact();
  return (
    <FilesAndLinksPanel
      actions={{
        openArtifact: (id) => openArtifact(id),
        showInChat: (place) => showInChat(conversationId, place),
      }}
      conversationId={conversationId}
    />
  );
}

/** Open a conversation's Files and links in `panel`. */
export function openFilesPanel(
  panel: Pick<SidePanel, "open">,
  { chat, bot = null }: { chat: string; bot?: string | null },
) {
  panel.open(
    { name: FILES_PANEL, view: null, chat, bot },
    FILES_AND_LINKS,
    <FilesInPanel conversationId={chat} />,
  );
}

/** Open a conversation's Files and links in the side panel. For a press only, never an effect. */
export function useOpenFilesPanel(): (open: {
  chat: string;
  bot?: string | null;
}) => void {
  const panel = useSidePanel();
  return useCallback((open) => openFilesPanel(panel, open), [panel]);
}
