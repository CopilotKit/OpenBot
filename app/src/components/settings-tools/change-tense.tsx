import { createContext, type ReactNode, useContext } from "react";

/**
 * WHETHER A CHANGE DRAWN HERE HAS HAPPENED, DECIDED IN ONE PLACE FOR EVERY SETTINGS CARD.
 *
 * The same rows are drawn twice for one change: on the approval card while it waits for the person,
 * and on the call's own card once it ran. FOUND IN THE V4 END-TO-END RUN: a delete waiting on the
 * person already showed a red "Removed" badge, and a Learning run waiting on them already read
 * "Learning in progress", because the parts drawing them couldn't tell which of the two they were in.
 *
 * The approval card says so once, around whatever body the tool draws (`InlineApproval`), and every
 * part that words an outcome reads it here: a waiting change says what will happen, as a plan does
 * (Terraform's "will be destroyed"), never what has.
 */

export type ChangeTense = "proposed" | "made";

const Tense = createContext<ChangeTense>("made");

/** Draws its children as a change that hasn't happened yet: the approval card's body. */
export function ProposedChange({ children }: { children: ReactNode }) {
  return <Tense.Provider value="proposed">{children}</Tense.Provider>;
}

/** Whether the change drawn here is still waiting on the person. */
export function useProposed(): boolean {
  return useContext(Tense) === "proposed";
}

/**
 * The words for an outcome, as it has happened and as it will. One list, so a part can't word a
 * waiting change as a done one, and the test holding every waiting card to it reads the same list.
 */
export const OUTCOME_WORDS = {
  removed: { made: "Removed", proposed: "Will be removed" },
  learning: {
    made: "Learning in progress. Proposed skills show up for review when it finishes.",
    proposed:
      "Learning starts once you allow it. Proposed skills show up for review when it finishes.",
  },
} as const satisfies Record<string, Record<ChangeTense, string>>;

/** An outcome's words in the tense this part is drawn in. */
export function useOutcomeWords(outcome: keyof typeof OUTCOME_WORDS): string {
  return OUTCOME_WORDS[outcome][useProposed() ? "proposed" : "made"];
}
