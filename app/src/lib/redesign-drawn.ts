import { useSyncExternalStore } from "react";

/**
 * Whether the page is drawn in the new design right now: `data-redesign` on `<html>`, which the new
 * design's frame sets while it is drawn (components/redesign-shell/frame.tsx). A primitive that lays
 * itself out differently in the new design asks this rather than the server: it needs no query
 * client, so it works wherever the primitive is drawn (OpenBot Desktop's setup window, a test), and
 * it follows the frame, so a page and its frame never disagree.
 */
export function useRedesignDrawn(): boolean {
  return useSyncExternalStore(subscribe, drawn, () => false);
}

function drawn(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.hasAttribute("data-redesign")
  );
}

function subscribe(changed: () => void): () => void {
  if (typeof MutationObserver === "undefined") return () => {};
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-redesign"],
  });
  return () => observer.disconnect();
}
