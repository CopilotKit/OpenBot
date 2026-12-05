import { createContext, useContext } from "react";

/**
 * Where a subtask's row takes the person: the subtask's own view (`SubtaskView`), given by the
 * screen that can show it. A transcript drawn where nothing can show one (a subtask's own view, a
 * preview) has none, and its rows open in place to their steps, as they did before there was a view.
 */
export type OpenSubtask = {
  /** The address of a subtask's view, so the row is a real link: a new tab, a copied link. */
  hrefOf: (toolCallId: string) => string;
  /** Open it here. */
  open: (toolCallId: string) => void;
  /** The subtask open now, if one is: its row says so. */
  openId?: string | undefined;
};

export const OpenSubtaskContext = createContext<OpenSubtask | null>(null);

export function useOpenSubtask(): OpenSubtask | null {
  return useContext(OpenSubtaskContext);
}
