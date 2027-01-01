import { useCallback } from "react";
import { useSidePanelIfAny } from "@/components/redesign-shell/side-panel/side-panel";
import { CanvasPanel } from "./canvas-panel";

/** The canvas's name in the side panel's way back. */
export const CANVAS_PANEL = "canvas";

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
      panel.open(
        { name: CANVAS_PANEL, view: null, chat, bot },
        "Canvas",
        <CanvasPanel threadId={threadId} />,
      );
    },
    [panel, threadId, chat, bot],
  );
  return panel ? { open, setOpen } : null;
}
