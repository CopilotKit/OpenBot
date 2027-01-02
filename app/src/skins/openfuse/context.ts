import { createContext, useContext } from "react";
import type { AgentProfile } from "@/lib/agents/queries";
import { useFuseCentre } from "./centre";
import { setFuseSheet } from "./sheet-store";

export type FuseSheetKind = "menu" | "notifications" | "bots";

export type FuseContextValue = {
  /** The Bot at the centre of the frame, or undefined while the roster loads or when there is none. */
  bot: AgentProfile | undefined;
  /**
   * Why there is no `bot`: the roster is still loading, or its read failed (the error). A screen
   * says either instead of "No Bots yet", which is true only of a roster that loaded empty.
   */
  roster: { pending: boolean; failed: unknown };
  /** The signed-in person, whose choice of centre Bot this browser remembers. */
  userId: string | undefined;
  openSheet: (sheet: FuseSheetKind) => void;
};

export const FuseContext = createContext<FuseContextValue | null>(null);

/**
 * The centre Bot and the sheets. Inside today's frame, what that frame provides. In the new design's
 * frame (variant.tsx) the skin's header and its screens are siblings, so the same answer is worked out
 * from the same reads (`useFuseCentre`), and a sheet opens through the header's store.
 */
export function useFuse(): FuseContextValue {
  const context = useContext(FuseContext);
  const centre = useFuseCentre();
  if (context) return context;
  return {
    bot: centre.bot,
    roster: centre.roster,
    userId: centre.userId,
    openSheet: setFuseSheet,
  };
}
