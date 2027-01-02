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

/** How many times the mark was decided, so a placeholder's own mark never outlives a decision. */
let decided = 0;

/** Put the mark on `<html>`, or take it off. Nothing to mark without a document. */
export function markRedesign(on: boolean) {
  decided += 1;
  setMark(on);
}

function setMark(on: boolean) {
  if (typeof document === "undefined") return;
  if (on) document.documentElement.dataset.redesign = "";
  else delete document.documentElement.dataset.redesign;
}

/**
 * The mark for a placeholder drawn from a kept answer before anything has decided the design (the
 * frame's placeholder while the signed-in check runs): on before it paints, as a page's look is set
 * before its first paint (nextjs.org/docs/app/guides/preventing-flash-before-hydration), and taken
 * off when it goes unless something has decided since (the signed-in gate, `RedesignRoot`), so a
 * sign-in screen drawn after it never keeps the new design's tokens. Gives how to take it off.
 */
export function markForPlaceholder(): () => void {
  const at = decided;
  setMark(true);
  return () => {
    if (decided === at) setMark(false);
  };
}
