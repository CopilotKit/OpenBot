import { useEffect } from "react";
import { usePlanPanel } from "@/components/planning/openers";
import { offerPlanOpeners } from "./search-menu-openers";

/**
 * Hands the new design's frame's plan panel openers to the search menu, which is drawn outside the
 * frame (it opens from any signed-in page): its "{Bot} tasks", "{Bot} routines" and "Goals" open the
 * Bot's plan panel, as the design's do. Drawn once, by the frame.
 */
export function SearchMenuBridge() {
  const plan = usePlanPanel();
  useEffect(() => offerPlanOpeners(plan), [plan]);
  return null;
}
