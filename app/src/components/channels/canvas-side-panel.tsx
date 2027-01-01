import { useGenerativeUIRuntime } from "@copilotkit/react-core/v2/generative-ui/native";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { useOpenArtifact } from "@/components/artifacts/artifact-tool-cards";
import { IconCanvas, IconMessage } from "@/components/icons";
import {
  AfterList,
  PlanRowButton,
  RowChevron,
  RowIcon,
  RowWords,
} from "@/components/planning/rows";
import { artifactFromDrawingQueryOptions } from "@/lib/artifacts/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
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
 * THE CANVAS'S ROWS AFTER ITS ANSWER (prototype `canvas()`'s after-list): "Open artifact" once the
 * drawing was made into one, else "Make this an artifact", which sends the person's ask as a drawn
 * answer's own button does, where the conversation can send now; and "Show in conversation", which
 * takes the transcript to the answer's card.
 *
 * Which artifact a drawing became is the server's to say (`artifactFromDrawingQueryOptions`): the Bot
 * names the drawing when it makes the artifact (artifact_create's `drawing`), built-in or connected
 * alike. A server that doesn't keep drawings (no `artifactsFromDrawings`) is never asked, and Make is
 * offered as before.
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
  if (!surface) return null;
  return (
    <CanvasAfterRows
      chat={chat}
      drawing={{
        surfaceId: surface.surfaceId,
        title: surfaceTitle({ operations: surface.operations }),
        streaming: surface.status === "streaming",
      }}
    />
  );
}

/** The canvas's rows after its drawing, for the drawing it shows (`CanvasAfterList`). */
export function CanvasAfterRows({
  chat,
  drawing,
}: {
  chat: string;
  drawing: { surfaceId: string; title: string | undefined; streaming: boolean };
}) {
  const asks = useTakesArtifactAsks(chat);
  const keepsDrawings =
    useQuery(deploymentCapabilitiesQueryOptions()).data
      ?.artifactsFromDrawings === true;
  const made = useQuery({
    ...artifactFromDrawingQueryOptions(chat, drawing.surfaceId),
    enabled: keepsDrawings,
  }).data;
  const openArtifact = useOpenArtifact();
  return (
    <AfterList>
      {made ? (
        <PlanRowButton onClick={() => openArtifact(made.id)}>
          <RowIcon icon={IconCanvas} />
          <RowWords title="Open artifact" />
          <RowChevron />
        </PlanRowButton>
      ) : asks ? (
        <PlanRowButton
          disabled={drawing.streaming}
          onClick={() => askForArtifact(chat, canvasArtifactAsk(drawing.title))}
        >
          <RowIcon icon={IconCanvas} />
          <RowWords title="Make this an artifact" />
        </PlanRowButton>
      ) : null}
      <PlanRowButton
        onClick={() =>
          showInChat(chat, { messageId: null, surfaceId: drawing.surfaceId })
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
