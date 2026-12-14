import { ARTIFACT_COMMENTS_READ_TOOL } from "@openbot/shared/artifacts/comment-tools";
import {
  routinesToolOf,
  settingsToolOf,
} from "@/components/settings-tools/registry";

/*
 * A LOOKUP THE BOT DID FOR ITSELF IS A STEP OF ITS WORK, NOT PART OF ITS ANSWER, THOUGH THE APP DRAWS
 * IT AS A CARD. FOUND IN DOGFOODING (12 Dec 2026): asked "So it only works on GrokBot?", a Grok Bot
 * looked up the person's Bots, searched OpenBot's docs twice and asked how_do_i, then answered in
 * three short paragraphs. The fold read "Worked through 2 steps" (two tool searches), and under it, as
 * if they were the answer, stood the "Your Bots" card with all seven Bots, a docs card titled with
 * the Bot's own question over a passage about routines and a long table, and a second docs card. To
 * the person it read as the Bot dumping its research on screen instead of answering.
 *
 * Since a card the Bot draws for the person stays in view (`isWorkStep`, turn-work.ts), every OpenBot
 * app card stood outside the fold, lookups included. The leaders draw the line by the tool's purpose:
 * OpenAI's Apps SDK has "data tools" that "fetch, compute, or mutate data and return only tool
 * results" and "render tools" that "take final data and return the widget template", and "only the
 * render tool should include" the UI (developers.openai.com/apps-sdk/build/custom-ux); MCP Apps ties
 * a view to the tool that declares one (`_meta.ui.resourceUri`); Claude folds the calls it made into
 * "Used <app> integration" and draws an app's view in the conversation only where the app made one.
 *
 * So a data tool's card is a step: it folds with the turn's other steps and opens from its line,
 * the same card. Named here by tool, because whether a card is made for the person is the tool's
 * purpose, not the call's: reading is not enough, since `how_do_i`, `where_do_i_change`,
 * `offer_model_choice`, `get_usage` and a conversation's Move card only read too, and their answer
 * tells the Bot the card in front of the person is the answer. Keyed on the tool's name and nothing a
 * built-in engine has alone, so a Bot connected over plain AG-UI that calls OpenBot's tools folds
 * exactly as a built-in one does. A tool not named here keeps its card in view, as before.
 */

/**
 * OpenBot's own data tools whose card a Bot reads for itself: what the person has (Bots, settings,
 * skills, memories), what OpenBot's docs say, what a control would decide, what happened, what is
 * scheduled. Each answer is information for the Bot's reply; none tells it a card is the answer.
 */
export const LOOKUP_TOOLS: ReadonlySet<string> = new Set([
  "get_my_bots",
  "get_my_settings",
  "get_organization_settings",
  "get_my_skills",
  "get_learned_skills",
  "get_my_memories",
  "search_openbot_docs",
  "check_what_if",
  "search_activity",
  "get_proactivity_activity",
  "list_check_ins",
]);

/** Lookups the app draws a card for that are not an app's: the comments a Bot reads on an artifact. */
const OWN_LOOKUPS: ReadonlySet<string> = new Set([ARTIFACT_COMMENTS_READ_TOOL]);

/**
 * Whether a finished call drawn as a card is a lookup the Bot did for itself, folded as a step of
 * the turn's work: one of OpenBot's data tools (settings or Routines) or the app's own lookups.
 */
export function isLookupCard(
  name: string,
  result: string | undefined,
): boolean {
  if (result === undefined) return false;
  if (OWN_LOOKUPS.has(name)) return true;
  const tool = settingsToolOf(name) ?? routinesToolOf(name);
  return tool !== null && LOOKUP_TOOLS.has(tool);
}
