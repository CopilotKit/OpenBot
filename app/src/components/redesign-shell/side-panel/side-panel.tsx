import type { ReactNode } from "react";

/** The side panel: beside the page on a wide window, over it below 1,120px, with its own Back. */
export function SidePanelProvider({ children }: { children: ReactNode }) {
  return children;
}

export function SidePanelHost() {
  return null;
}
