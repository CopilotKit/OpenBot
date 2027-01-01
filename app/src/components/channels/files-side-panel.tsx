import { useCallback } from "react";
import { useOpenArtifact } from "@/components/artifacts/artifact-tool-cards";
import {
  type SidePanel,
  useSidePanel,
  useSidePanelIfAny,
} from "@/components/redesign-shell/side-panel/side-panel";
import { type ChatPlace, showInChat } from "@/lib/channels/show-in-chat";
import { useHasCanvas } from "./canvas";
import { openCanvasPanel } from "./canvas-side-panel";
import {
  DraftFilesAndLinks,
  FILES_AND_LINKS,
  FilesAndLinksList,
} from "./conversation-files";
import { FilePreviewPage, type ViewedFile } from "./file-viewer";

/*
 * A CONVERSATION'S FILES AND LINKS IN THE NEW DESIGN'S SIDE PANEL (`#chatFiles`, `openWork('files')`):
 * the conversation head's Files and links, and a press outside it (Computer settings' Files and
 * links). It opens as a panel of its own, with Back to where it was opened from. An artifact opens
 * beside the conversation as its card opens it; a file opens as a page of the panel (the design's
 * `filePanel`), with Back to the list; Show in conversation takes the transcript to the item.
 */

/** The panel's name in the side panel's way back. */
export const FILES_PANEL = "files";
/** A file's page, opened from the list. */
export const FILE_PANEL = "file";

/** The list, with what its presses open from the side panel. */
function FilesInPanel({
  conversationId,
  bot,
  threadId,
}: {
  conversationId: string;
  bot: string | null;
  threadId: string | undefined;
}) {
  const openArtifact = useOpenArtifact();
  const panel = useSidePanel();
  // The conversation's canvas, when it has an answer in it: "Open canvas" after the list.
  const hasCanvas = useHasCanvas(threadId);
  return (
    <FilesAndLinksList
      actions={{
        openArtifact: (id) => openArtifact(id),
        openFile: (file, place) =>
          openFilePage(panel, { file, place, chat: conversationId, bot }),
        showInChat: (place) => showInChat(conversationId, place),
        ...(hasCanvas && threadId
          ? {
              openCanvas: () =>
                openCanvasPanel(panel, { threadId, chat: conversationId, bot }),
            }
          : {}),
      }}
      conversationId={conversationId}
    />
  );
}

/** Open one file's page in `panel`, with Back to where it was opened from (the list). */
export function openFilePage(
  panel: Pick<SidePanel, "open">,
  {
    file,
    place,
    chat,
    bot = null,
  }: {
    file: ViewedFile;
    place?: ChatPlace;
    chat: string;
    bot?: string | null;
  },
) {
  panel.open(
    { name: FILE_PANEL, view: { arg: file.url }, chat, bot },
    file.name,
    <FilePreviewPage
      file={file}
      {...(place ? { showInConversation: () => showInChat(chat, place) } : {})}
    />,
  );
}

/** Open a conversation's Files and links in `panel`. */
export function openFilesPanel(
  panel: Pick<SidePanel, "open">,
  {
    chat,
    bot = null,
    threadId,
  }: { chat: string; bot?: string | null; threadId?: string },
) {
  panel.open(
    { name: FILES_PANEL, view: null, chat, bot },
    FILES_AND_LINKS,
    <FilesInPanel bot={bot} conversationId={chat} threadId={threadId} />,
  );
}

/**
 * Open a new subthread's draft's Files and links in `panel`: empty until the first send makes the
 * subthread, with the rows after the list. `draft` names the draft, for a second press to close it.
 */
export function openDraftFilesPanel(
  panel: Pick<SidePanel, "open">,
  { draft, bot }: { draft: string; bot: string },
) {
  panel.open(
    { name: FILES_PANEL, view: null, chat: draft, bot },
    FILES_AND_LINKS,
    <DraftFilesAndLinks />,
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

/**
 * The conversation head's Files and links in the new design's side panel, as its Canvas is
 * (`useCanvasSidePanel`): open while the list or one of its files is shown for this conversation, and
 * a second press closes it. Null outside the new design's frame, where the conversation keeps its own
 * pane (the `files` search flag).
 */
export function useFilesSidePanel(
  chat: string,
  bot: string | null,
  threadId: string | undefined,
): { open: boolean; setOpen: (open: boolean) => void } | null {
  const panel = useSidePanelIfAny();
  const name = panel?.current?.name;
  const open =
    (name === FILES_PANEL || name === FILE_PANEL) &&
    panel?.current?.chat === chat;
  const setOpen = useCallback(
    (next: boolean) => {
      if (!panel) return;
      if (!next) {
        const shown = panel.current?.name;
        if (shown === FILES_PANEL || shown === FILE_PANEL) panel.close();
        return;
      }
      openFilesPanel(panel, { chat, bot, threadId });
    },
    [panel, chat, bot, threadId],
  );
  return panel ? { open, setOpen } : null;
}
