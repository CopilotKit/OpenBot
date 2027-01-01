import { createContext, useContext } from "react";
import type { RoutineDraft } from "@/lib/api/generated/model";

/** What a New routine opened from an address, or from the Routines box's Finish, starts with. */
export type NewRoutineRequest = {
  agentId?: string | undefined;
  channelId?: string | undefined;
  /** What the Routines box read from a sentence: the form opens filled in. */
  draft?: RoutineDraft | undefined;
};

/**
 * Where New routine opens in place of its page: the new design's Routines for all Bots provides it,
 * and opens the form in a dialog over the panel. Null everywhere else, where the box's Finish is a
 * link to `/routines/new`, carrying what it read in navigation state.
 *
 * A context rather than the address because what the box read travels in navigation state, which
 * the router's blocker, that opens today's addresses in the new design's panels, never sees.
 */
export const NewRoutineHereContext = createContext<
  ((request: NewRoutineRequest) => void) | null
>(null);

export function useNewRoutineHere() {
  return useContext(NewRoutineHereContext);
}
