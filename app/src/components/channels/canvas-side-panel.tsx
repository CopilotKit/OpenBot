import { useGenerativeUIRuntime } from "@copilotkit/react-core/v2/generative-ui/native";
import { useCallback } from "react";
import { IconCanvas, IconMessage } from "@/components/icons";
import {
  AfterList,
  PlanRowButton,
  RowIcon,
  RowWords,
} from "@/components/planning/rows";
import {
  type SidePanel,
  useSidePanelIfAny,
} from "@/components/redesign-shell/side-panel/side-panel";
import {
  askForArtifact,
  canvasArtifactAsk,
  useTakesArtifactAsks,
} from "@/lib/channels/artifact-asks";
import { showInChat } from "@/lib/channels/show-in-chat";
import { newestCanvasSurface, useSurfacesVersion } from "./canvas";
import { CanvasPanel } from "./canvas-panel";
import { surfaceTitle } from "./drawn-answers";

/** The canvas's name in the side panel's way back. */
export const CANVAS_PANEL = "canvas";

/**
 * THE CANVAS'S ROWS AFTER ITS ANSWER (prototype `canvas()`'s after-list): "Make this an artifact",
 * which sends the person's ask as a drawn answer's own button does, where the conversation can send
 * now; and "Show in conversation", which takes the transcript to the answer's card.
 *
 * The design's "Open artifact", in place of Make, for a drawing already made into one, needs the
 * server to link an artifact to the answer it was made from, which it doesn't yet: Make is offered
 * every time, and the Bot's reply says when one already exists.
 */
function CanvasAfterList({
  threadId,
  chat,
}: {
  threadId: string;
  chat: string;
}) {
  const runtime = useGenerativeUIRuntime();
  useSurfacesVersion(runtime);
  const surface = newestCanvasSurface(runtime, threadId);
  const asks = useTakesArtifactAsks(chat);
  if (!surface) return null;
  const title = surfaceTitle({ operations: surface.operations });
  return (
    <AfterList>
      {asks ? (
        <PlanRowButton
          disabled={surface.status === "streaming"}
          onClick={() => askForArtifact(chat, canvasArtifactAsk(title))}
        >
          <RowIcon icon={IconCanvas} />
          <RowWords title="Make this an artifact" />
        </PlanRowButton>
      ) : null}
      <PlanRowButton
        onClick={() =>
          showInChat(chat, { messageId: null, surfaceId: surface.surfaceId })
        }
      >
        <RowIcon icon={IconMessage} />
        <RowWords title="Show in conversation" />
      </PlanRowButton>
    </AfterList>
  );
}

/** Open the canvas of `threadId` in `panel`, with Back to where it was opened from. */
export function openCanvasPanel(
  panel: Pick<SidePanel, "open">,
  {
    threadId,
    chat,
    bot,
  }: { threadId: string; chat: string; bot: string | null },
) {
  panel.open(
    { name: CANVAS_PANEL, view: null, chat, bot },
    "Canvas",
    <CanvasPanel
      after={<CanvasAfterList chat={chat} threadId={threadId} />}
      threadId={threadId}
    />,
  );
}

/**
 * THE CANVAS IN THE NEW DESIGN'S SIDE PANEL (`#openCanvas`, `openWork('canvas')`): the conversation head's Canvas
 * button and a canvas card open it in place beside the conversation, and a second press of the button closes it. The
 * button's `aria-expanded` follows the panel.
 *
 * Null outside the new design's frame, where the conversation keeps its own pane (the `canvas` search flag).
 */
export function useCanvasSidePanel(
  threadId: string | undefined,
  chat: string,
  bot: string | null,
): { open: boolean; setOpen: (open: boolean) => void } | null {
  const panel = useSidePanelIfAny();
  const open =
    panel?.current?.name === CANVAS_PANEL && panel.current.chat === chat;
  const setOpen = useCallback(
    (next: boolean) => {
      if (!panel) return;
      if (!next) {
        if (panel.current?.name === CANVAS_PANEL) panel.close();
        return;
      }
      if (!threadId) return;
      openCanvasPanel(panel, { threadId, chat, bot });
    },
    [panel, threadId, chat, bot],
  );
  return panel ? { open, setOpen } : null;
}
