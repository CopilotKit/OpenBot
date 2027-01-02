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
 * - `visibility`: private, as every new Bot starts, or Organization where the person picks it (never in the personal
 *   edition).
 * - `isolated`: a computer of its own, where this OpenBot offers one and the person turns it on.
 * - `defaultModel`: the model picked on the Model screen (`makerGroups`); none follows OpenBot's default.
 *
 * A template fills the form in (`withTemplate`, `withoutTemplate`); the apps and the template's skills are added once
 * the Bot exists (./new-bot-settle.ts).
 *
 * Today's New Bot (the new design off) asks Name, "What it does" and Instructions: `todaysNewBotRequest`.
 *
 * Words and rules both apps use come from shared/ (shared/new-bot.ts, shared/bot-text.ts) through the phone's copies.
 * It imports nothing that needs a phone, so it can be tested.
 */
import type { CreateBotRequest, ModelCatalogue } from "./api/generated/model";
import type { SavedModel } from "./bot-settings";
import { FINISHES, type Finish, type FinishName } from "./finishes";
import { botFinish } from "./orb-palette";
import { PROVIDER_BRANDS } from "./shared-copy/ai-provider-brands";
import type { BotTemplate } from "./shared-copy/bot-templates";
import { BOT_TEXT_MOST, botTextProblem } from "./shared-copy/bot-text";
import {
  BLANK_INSTRUCTIONS,
  BUILT_IN_SUBTITLE,
  DEFAULT_BOT_ENGINE,
  nameIssue,
  templateName,
  tidyName,
} from "./shared-copy/new-bot";

/** Who can use a new Bot: only its maker, or everyone in their organization. */
export type NewBotVisibility = "private" | "public";

/** The form as the person fills it in. */
export type NewBotDraft = {
  name: string;
  instructions: string;
  finish: FinishName;
  /** The model it starts new conversations on; absent or null follows OpenBot's default. */
  model?: SavedModel | null;
  /** Who can use it; private unless the person chose Organization. */
  visibility?: NewBotVisibility;
  /** A computer of its own, where this OpenBot offers one. */
  isolated?: boolean;
};

/** What this OpenBot and the person's edition let New Bot offer. */
export type NewBotOffers = {
  /** The personal edition: one person, nothing to share, every connector on for every Bot. */
  personal: boolean;
  /** Whether this OpenBot can give a Bot a computer of its own (`deployment.isolatedBots`), never in personal. */
  isolatedBots: boolean;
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

/** Today's New Bot, where the new design is off: Name, "What it does" and Instructions, as typed. */
export type TodaysNewBotDraft = {
  name: string;
  title: string;
  instructions: string;
};

/**
 * What today's New Bot sends. "What it does" is the line under its name (`title`), and Instructions are what it runs
 * on (`roleDescription`), where the server keeps them for every Bot; left empty, it runs on what it does. It used to
 * send them as `instructions`, which the server keeps only for the starter Bot, so what the person typed was lost.
 */
export function todaysNewBotRequest(
  draft: TodaysNewBotDraft,
): CreateBotRequest {
  const title = draft.title.trim();
  return {
    name: draft.name.trim(),
    title,
    roleDescription: draft.instructions.trim() || title,
    visibility: "private",
  };
}

/**
 * The most a person can type in New Bot's Name and Instructions: typing stops there, as the web app's New Bot stops
 * it. Each is the server's limit for the field it is sent as (Instructions go as `roleDescription`). The phone counts
 * typed text as the browser does, in UTF-16 units, which never come to fewer than the characters the server counts, so
 * nothing typed up to the limit is refused.
 */
export const NEW_BOT_MOST = {
  name: BOT_TEXT_MOST.name,
  instructions: BOT_TEXT_MOST.roleDescription,
} as const;

/**
 * What Create Bot sends for the form, or the errors to show beside each field. `bots` are the person's Bots, whose
 * names a new one may not take. The form is shown only where the server turned the new design on, and a server that
 * does takes `finish` and `harness`; src/new-bot-apps.ts adds `connectedApps: "none"`.
 */
export function newBotRequest(
  draft: NewBotDraft,
  bots: readonly { name: string }[],
  offers: NewBotOffers = { personal: false, isolatedBots: false },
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
      // The personal edition has nobody to share with: always private there.
      visibility: offers.personal ? "private" : (draft.visibility ?? "private"),
      harness: DEFAULT_BOT_ENGINE,
      finish: draft.finish,
      ...(draft.isolated && offers.isolatedBots && !offers.personal
        ? { isolated: true }
        : {}),
      ...(draft.model ? { defaultModel: draft.model } : {}),
    },
  };
}

/* The rows on New Bot, and the screens they open. */

/** One model the Model screen offers, under its maker. */
export type MakerModel = { key: string; label: string; saved: SavedModel };

/**
 * The models a new Bot can run on, grouped by who makes them, as the web app's New Bot groups them (`makerGroups`):
 * every AI connection's (the default first), or the catalogue's own where there is one connection. A model two
 * connections list is offered once. What is saved names the kind of connection (`source`) where there are several, at
 * the model's own thinking level.
 */
export function makerGroups(
  catalogue: ModelCatalogue | undefined,
): { maker: string; models: MakerModel[] }[] {
  if (!catalogue) return [];
  const connections = catalogue.connections ?? [];
  const grouped =
    connections.length === 0 ||
    (connections.length === 1 && connections[0]?.isDefault)
      ? []
      : [
          ...connections.filter((one) => one.isDefault),
          ...connections.filter((one) => !one.isDefault),
        ];
  const sources =
    grouped.length > 0
      ? grouped.map((one) => ({
          id: one.id,
          source: one.source as string | undefined,
          models: one.models,
        }))
      : [{ id: "", source: undefined, models: catalogue.models }];
  const seen = new Set<string>();
  const byMaker = new Map<string, MakerModel[]>();
  for (const from of sources)
    for (const model of from.models) {
      if (seen.has(model.id)) continue;
      seen.add(model.id);
      const maker =
        (model.vendor &&
          (PROVIDER_BRANDS as Record<string, { name: string }>)[model.vendor]
            ?.name) ||
        "Other models";
      const rows = byMaker.get(maker) ?? [];
      rows.push({
        key: `${from.id}|${model.id}`,
        label: model.label,
        saved: {
          model: model.id,
          effort: null,
          ...(from.source ? { source: from.source } : {}),
        },
      });
      byMaker.set(maker, rows);
    }
  return [...byMaker].map(([maker, models]) => ({ maker, models }));
}

/** The Model row's answer: "Default", or the model chosen. */
export function modelSaid(model: MakerModel | null): string {
  return model ? model.label : "Default";
}

/** The app New Bot turns on from the start, as the web app's `ALWAYS_ON_APP`: the Bot's own routines. */
export const ALWAYS_ON_APP = "routines";

/**
 * The Connectors & computer row's answer: how many connectors it will have besides its routines ("None" for none),
 * and " · Isolated" with a computer of its own. "All" in the personal edition, where every connector is every Bot's.
 */
export function resourcesSaid(
  given: ReadonlySet<string>,
  giveable: readonly { id: string }[],
  isolated: boolean,
  offers: NewBotOffers,
): string {
  if (offers.personal) return "All";
  const counted = giveable.filter(
    (app) => app.id !== ALWAYS_ON_APP && given.has(app.id),
  ).length;
  return (
    (counted === 0 ? "None" : String(counted)) +
    (isolated && offers.isolatedBots ? " · Isolated" : "")
  );
}

/** The fields a template fills in; also what the form held before the first template, given back when it goes. */
export type TemplateFill = {
  name: string;
  instructions: string;
  finish: FinishName;
};

/**
 * Choosing a template, as the web app's does: its name (numbered where one of the person's Bots has it), its
 * instructions, and its colour unless the person chose one.
 */
export function withTemplate(
  now: TemplateFill,
  template: Pick<BotTemplate, "name" | "instructions" | "finish">,
  bots: readonly { name: string }[],
  customColor: boolean,
): TemplateFill {
  return {
    name: templateName(template.name, bots),
    instructions: template.instructions,
    finish: customColor ? now.finish : template.finish,
  };
}

/**
 * The template chip's ×: the template's text goes, anything the person wrote since stays, and the colour goes back
 * unless the person chose one.
 */
export function withoutTemplate(
  now: TemplateFill,
  template: Pick<BotTemplate, "name" | "instructions">,
  before: TemplateFill,
  bots: readonly { name: string }[],
  customColor: boolean,
): TemplateFill {
  return {
    name:
      now.name === template.name ||
      now.name === templateName(template.name, bots)
        ? before.name
        : now.name,
    instructions:
      now.instructions === template.instructions
        ? before.instructions
        : now.instructions,
    finish: customColor ? now.finish : before.finish,
  };
}
