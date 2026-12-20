import { useCallback } from "react";
import { useKeptState } from "@/lib/kept-state";

/** How many of a Bot's conversations the Bots panel lists at a time, and Show more adds. */
export const BOT_CONVERSATIONS_PAGE = 5;

/**
 * The one Bot open in the panel, with its conversations under it: none at first, and never more than
 * one. Opening a Bot closes the one that was open. Held above the sidebar (`useKeptState`), so it
 * stays open while the window narrows to the sidebar's sheet and widens again, and never stored, so
 * every visit starts with every Bot closed.
 */
export function useOpenBot(): {
  openId: string | null;
  open: (id: string) => void;
  close: () => void;
} {
  const [openId, setOpenId] = useKeptState<string | null>("bots.open", null);
  const open = useCallback((id: string) => setOpenId(id), [setOpenId]);
  const close = useCallback(() => setOpenId(null), [setOpenId]);
  return { openId, open, close };
}
