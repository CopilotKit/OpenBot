import { useEffect } from "react";
import { useRedesign } from "@/lib/deployment/queries";

/**
 * Marks `<html>` with `data-redesign` while the server offers the new design to the person signed in
 * (`redesign` on getDeployment), and takes the mark off the moment it doesn't. The new design's
 * tokens (Bot finishes, its surfaces, corners and the glass message box) apply only under that mark,
 * so a person not offered it, an older server and a tab still waiting for the answer keep today's
 * design exactly.
 */
export function RedesignRoot() {
  const redesign = useRedesign();
  useEffect(() => {
    markRedesign(redesign);
    return () => markRedesign(false);
  }, [redesign]);
  return null;
}

/** Put the mark on `<html>`, or take it off. Nothing to mark without a document. */
export function markRedesign(on: boolean) {
  if (typeof document === "undefined") return;
  if (on) document.documentElement.dataset.redesign = "";
  else delete document.documentElement.dataset.redesign;
}
