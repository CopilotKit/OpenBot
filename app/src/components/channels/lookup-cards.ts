import { ARTIFACT_COMMENTS_READ_TOOL } from "@openbot/shared/artifacts/comment-tools";
import {
  routinesToolOf,
  settingsToolOf,
} from "@/components/settings-tools/registry";
import { asText } from "@/lib/plugins/tool-result";

/*
 * A LOOKUP THE BOT DID FOR ITSELF IS A STEP OF ITS WORK, NOT PART OF ITS ANSWER, THOUGH THE APP DRAWS
 * IT AS A CARD. FOUND IN DOGFOODING (12 Dec 2026): asked "So it only works on GrokBot?", a Grok Bot
 * looked up the person's Bots, searched OpenBot's docs twice and asked how_do_i, then answered in
 * three short paragraphs. The fold read "Worked through 2 steps" (two tool searches), and under it, as
 * if they were the answer, stood the "Your Bots" card with all seven Bots, a docs card titled with
 * the Bot's own question over a passage about routines, a second docs card and a guide card. To the
 * person it read as the Bot dumping its research on screen instead of answering.
 *
 * Since a card the Bot draws for the person stays in view (`isWorkStep`, turn-work.ts), every OpenBot
 * app card stood outside the fold, lookups included. The leaders draw the line where the tool's
 * purpose is: OpenAI's Apps SDK has "data tools" that "fetch, compute, or mutate data and return only
 * tool results" and "render tools" that "take final data and return the widget template", and "only
 * the render tool should include" the UI (developers.openai.com/apps-sdk/build/custom-ux); MCP Apps
 * ties a view to the tool that declares one (`_meta.ui.resourceUri`); Claude folds the calls it made
 * into "Used <app> integration" and draws an app's view in the conversation only where the app made
 * one for it. So here: a card whose call only read is a step, and folds with the turn's other steps
 * (it opens to the same card), unless its tool is one made to show the person something.
 *
 * WHICH CALLS ONLY READ is what the server says about each one, on the first line of every app's
 * answer, for the Bot: "Ran: read only, nothing was changed." (`call-outcome.ts`). Said per call, so a
 * tool that both reads and changes (`manage_my_connections` listing, then removing) folds its list
 * and keeps its change in view, and said the same through both doors, so a Bot connected over plain
 * AG-UI that calls OpenBot's tools folds exactly as a built-in one does. A change, a refusal, a
 * failure, and a card that asks the person to connect or consent all stay in view.
 */

/**
 * The OpenBot app tools whose card is made to show the person something, read-only as each call is:
 * the steps for a job with the button that opens its screen (`how_do_i`, `where_do_i_change`), and
 * the models to pick from (`offer_model_choice`). A Bot calls these to answer, so their card is the
 * answer and stays in view. Every other OpenBot card that only read is a lookup.
 */
export const SHOWN_TO_THE_PERSON: ReadonlySet<string> = new Set([
  "how_do_i",
  "where_do_i_change",
  "offer_model_choice",
]);

/** Lookups the app draws a card for that are not an app's: the comments a Bot reads on an artifact. */
const OWN_LOOKUPS: ReadonlySet<string> = new Set([ARTIFACT_COMMENTS_READ_TOOL]);

/** The first words of an app's answer that changed nothing, as the server writes them. */
const READ_ONLY = /^Ran: read only\b/;

/** Whether an answer from an app is a read that changed nothing, by the server's own first line. */
export function readOnlyAnswer(result: string | undefined): boolean {
  return result !== undefined && READ_ONLY.test(asText(result).trimStart());
}

/**
 * Whether a finished call drawn as a card is a lookup the Bot did for itself: an OpenBot app tool
 * (settings or Routines) whose call only read, and that is not one made to show the person
 * something, or a lookup of the app's own. Folded as a step of the turn's work.
 */
export function isLookupCard(
  name: string,
  result: string | undefined,
): boolean {
  if (result === undefined) return false;
  if (OWN_LOOKUPS.has(name)) return true;
  const tool = settingsToolOf(name) ?? routinesToolOf(name);
  if (tool === null || SHOWN_TO_THE_PERSON.has(tool)) return false;
  return readOnlyAnswer(result);
}
