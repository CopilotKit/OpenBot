/**
 * NEW BOT IN THE NEW DESIGN, AS EVERY DEVICE MAKES IT. The phone's form asks what the web app's asks (Name, the orb's
 * finish, and Instructions, optional) and sends the same request (app/src/components/bots/bot-maker.tsx):
 *
 * - `name`: trimmed, one space between words, required, not one of the person's Bots' names.
 * - `title`: the subtitle under its name, what runs it ("Powered by OpenBot"), never the instructions.
 * - `roleDescription`: the instructions, which a Bot that runs inside OpenBot runs on, or the default line when the
 *   person wrote none. 1 to 5000 characters, as the server counts them.
 * - `finish`: the finish chosen, first the colour none of their Bots has.
 * - `harness`: OpenBot's own engine, as the web sends it for a Bot with no address.
 * - private, as every new Bot starts.
 *
 * The phone's old New Bot asked Name and "What it does", copied that one line to both the subtitle and what the Bot
 * runs on, and sent the Instructions field as `instructions`, which the server keeps only for the starter Bot: what
 * a person typed there was dropped.
 *
 * Words and rules both apps use come from shared/ (shared/new-bot.ts, shared/bot-text.ts) through the phone's copies.
 * It imports nothing that needs a phone, so it can be tested.
 */
import type { CreateBotRequest } from "./api/generated/model";
import { FINISHES, type Finish, type FinishName } from "./finishes";
import { botFinish } from "./orb-palette";
import { botTextProblem } from "./shared-copy/bot-text";
import {
  BLANK_INSTRUCTIONS,
  BUILT_IN_SUBTITLE,
  DEFAULT_BOT_ENGINE,
  nameIssue,
  tidyName,
} from "./shared-copy/new-bot";

/** The form as the person fills it in. */
export type NewBotDraft = {
  name: string;
  instructions: string;
  finish: FinishName;
};

export type NewBotErrors = { name?: string; instructions?: string };

/** The 16 finishes in the design's order: the colours round the wheel, Marble, then the metals. */
export const PICKER_FINISHES: readonly Finish[] = FINISHES;

/** What the orb that opens the palette says: "Choose orb color, Ruby". */
export function finishPickerLabel(finish: Finish): string {
  return `Choose orb color, ${finish.label}`;
}

/**
 * The finish a new Bot starts in, as the web app's `firstFreeFinish`: the first colour (not Marble, not a metal) none
 * of the person's Bots is drawn in, else the colours in turn by how many Bots they have.
 */
export function firstFreeFinish(
  bots: readonly { avatarSeed: string; finish?: string | null }[],
): FinishName {
  const colours = FINISHES.filter((finish) => !finish.finish).map(
    (finish) => finish.name,
  );
  const used = new Set(
    bots.map(
      (bot) => botFinish(bot.avatarSeed, bot.finish ?? null).finish.name,
    ),
  );
  return (
    colours.find((name) => !used.has(name)) ??
    (colours[bots.length % colours.length] as FinishName)
  );
}

/**
 * What Create Bot sends for the form, or the errors to show beside each field. `bots` are the person's Bots, whose
 * names a new one may not take. The form is shown only where the server turned the new design on, and a server that
 * does takes `finish` and `harness`; src/new-bot-apps.ts adds `connectedApps: "none"`.
 */
export function newBotRequest(
  draft: NewBotDraft,
  bots: readonly { name: string }[],
): { errors: NewBotErrors; request: CreateBotRequest | null } {
  const errors: NewBotErrors = {};
  const name = tidyName(draft.name);
  const nameProblem = nameIssue(name, bots) ?? botTextProblem("name", name);
  if (nameProblem) errors.name = nameProblem;
  const written = draft.instructions.trim();
  const roleDescription = written || BLANK_INSTRUCTIONS;
  const tooLong = botTextProblem("roleDescription", roleDescription);
  if (tooLong) errors.instructions = tooLong;
  if (errors.name || errors.instructions) return { errors, request: null };
  return {
    errors,
    request: {
      name,
      title: BUILT_IN_SUBTITLE,
      roleDescription,
      visibility: "private",
      harness: DEFAULT_BOT_ENGINE,
      finish: draft.finish,
    },
  };
}
