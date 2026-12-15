/**
 * THE CARDS THE PHONE DRAWS, SAID TO THE SERVER ON THE TURNS IT STARTS.
 *
 * The phone sends its messages and Carry on through the API, so the server starts the Bot's turn, and
 * a turn that names no cards is told no card is shown. The phone does draw two: an app the Bot couldn't
 * use, as its access card (./app-access.ts, `appPromptOf`, from the connect, another-account and
 * team-consent markers), and an item the Bot raised, as its card (./proactivity.ts, `suggestedItemOf`).
 * Without this a Bot whose app needed connecting was told the card wasn't there and spelled the step
 * out beside the card the phone had drawn. tests/drawn-cards.test.ts holds this to what
 * app/conversation.tsx draws.
 *
 * Copies of shared/drawn-cards.ts, which the phone, a package of its own, doesn't import;
 * tests/drawn-cards.test.ts holds them to it.
 */
import { SUGGEST_NEXT_STEP_TOOL } from "./proactivity";

/** The request header an app names the cards it draws in (`DRAWN_CARDS_HEADER`, shared/drawn-cards.ts). */
export const DRAWN_CARDS_HEADER = "OpenBot-Cards";

/** What the phone draws: the item a Bot raised, and the card for an app the Bot can't use yet. */
export const PHONE_DRAWN_CARDS = {
  tools: [SUGGEST_NEXT_STEP_TOOL],
  appAccess: true,
} as const;

/** The header's value: the same JSON a web run sends as `openbotCards`. */
export const PHONE_DRAWN_CARDS_VALUE = JSON.stringify(PHONE_DRAWN_CARDS);
