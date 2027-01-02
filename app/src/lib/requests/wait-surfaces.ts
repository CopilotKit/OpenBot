/**
 * EVERY KIND OF WAIT ON THE PERSON THAT A CONVERSATION DRAWS, AND HOW THE DECISION DOCK CARRIES IT.
 *
 * Before the new design, a conversation drew each wait in a place of its own above the message box:
 * a Bot's question, a Bot's own interrupt, an approval a Chief of Staff's look asked for, a shared
 * conversation's waits. The new design answers every one of them in one dock, built from the
 * requests the server lists for the conversation. A wait the server didn't list there, or listed
 * with no answer the dock could send, was lost from the new design while its old card went on
 * drawing beside the dock, in the old design.
 *
 * So each wait a conversation draws is named here with how the dock carries it, and under the dock
 * its own card draws nothing (app/tests/dock-wait-surfaces.test.ts holds every mount to this):
 * - `listed`: the server lists it as a request filed under the conversation, and the dock answers it
 *   by the request's id;
 * - `offers its card`: the server lists it as a request answered in the conversation, and the card,
 *   drawn headless, offers the dock its answers (`offerCard`, live-cards.ts), sent the card's way.
 */
export const WAIT_SURFACES = {
  /** A Bot's question (ask_user): a request of source question, answered by its id. */
  QuestionNotice: { sources: ["question"], carried: "listed" },
  /**
   * What a Bot stopped its own run to ask (an AG-UI interrupt, a stock AG-UI agent's included): a
   * request of source interrupt, answered as the next run's `resume` with the card's answers: Allow,
   * Don't allow, or Continue without it.
   */
  BotApprovalNotice: { sources: ["interrupt"], carried: "offers its card" },
  /**
   * An approval asked in a run with no conversation of its own (a Chief of Staff's look): a request of
   * source approval, filed under the Chief of Staff's conversation, as the Tasks list files it.
   */
  FiledApprovals: { sources: ["approval"], carried: "listed" },
  /**
   * What a shared conversation's Bots wait on: requests of source approval or question, listed to the
   * person they wait on, and answered by their ids.
   */
  SharedWaits: { sources: ["approval", "question"], carried: "listed" },
} as const satisfies Record<
  string,
  { sources: readonly RequestSource[]; carried: "listed" | "offers its card" }
>;

/** What a request stands for (`BotRequest.source.kind`, api/openapi/requests.yaml). */
export type RequestSource =
  | "approval"
  | "question"
  | "paused_run"
  | "card"
  | "interrupt";

export type WaitSurface = keyof typeof WAIT_SURFACES;
