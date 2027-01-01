import type { BotTemplate } from "@openbot/shared/bot-templates";
import { BOT_TEXT_MOST } from "@openbot/shared/bot-text";
import { WEB_HARNESSES } from "@openbot/shared/harnesses";
import { BUILT_IN_SUBTITLE, nameTaken } from "@openbot/shared/new-bot";
import { CreateBotRequestHarness } from "@/lib/api/generated/model";
import { idempotencyKey } from "@/lib/api/request";
import { sendRetrying } from "@/lib/api/retrying";
import { giveBotApp } from "@/lib/app-access/mutations";

/*
 * The rules of making a Bot, kept in one place for both New Bot surfaces: today's sheet
 * (components/agents/new-bot-sheet.tsx) and the new design's dialog (components/bots/bot-maker.tsx).
 * Pure rules and the apps a new Bot is given or refused, never a screen.
 */

/**
 * Where the Bot runs: on this deployment, or behind a framework somebody hosts.
 *
 * The framework is kept for its connection instructions and default role description, and sent with
 * the create. Every framework but Mastra is reached the same way, at an AG-UI address. A Mastra
 * server is reached through Mastra's own API, which the server picks from the framework sent.
 */
export type Runtime =
  | { kind: "builtin" }
  | { kind: "managed"; harness: string };

/** The frameworks an agent can be connected from, "An agent you already run" (AG-UI) first. */
export const CONNECTION_OPTIONS = [
  ...WEB_HARNESSES.filter((harness) => harness.id === "byo-url"),
  ...WEB_HARNESSES.filter((harness) => harness.id !== "byo-url"),
];

/**
 * The framework as the API names it, or undefined for "An agent you already run" (`byo-url`), which
 * names none. The API lists the same ids as the harness catalogue, and api/openapi-harnesses.test.ts
 * fails if the two drift apart.
 */
export function declaredFramework(
  id: string,
): CreateBotRequestHarness | undefined {
  const known: readonly string[] = Object.values(CreateBotRequestHarness);
  return id !== "" && known.includes(id)
    ? (id as CreateBotRequestHarness)
    : undefined;
}

/**
 * The subtitle under a new Bot's name: what runs it. OpenBot itself for a Bot that runs here, the
 * framework for one picked from the list. Nothing for an agent somebody already runs, since OpenBot
 * cannot know what is behind its address.
 */
export function poweredBy(runtime: Runtime): string {
  if (runtime.kind === "builtin") return BUILT_IN_SUBTITLE;
  if (runtime.harness === "byo-url") return "";
  const framework = WEB_HARNESSES.find(
    (harness) => harness.id === runtime.harness,
  );
  return framework ? `Powered by ${framework.name}` : "";
}

/** Framework name used in default custom-agent instructions. */
function frameworkName(runtime: Runtime): string {
  if (runtime.kind === "builtin") return "Assistant";
  if (runtime.harness === "byo-url") return "AG-UI agent";
  const harness = WEB_HARNESSES.find(
    (harness) => harness.id === runtime.harness,
  );
  return harness ? harness.name : "AG-UI agent";
}

/**
 * The role description today's sheet sends when the person wrote no instructions.
 *
 * The server requires one, and for a Bot that runs here it is more than a description: it is the
 * system prompt the Bot runs on. So that one gets a sentence it can actually act on. A Bot somebody
 * else runs takes its instructions from wherever it runs, and gets a plain line saying where. The new
 * design's dialog sends `BLANK_INSTRUCTIONS` for a Bot that runs here instead.
 */
export function defaultInstructions(name: string, runtime: Runtime): string {
  if (runtime.kind === "builtin") {
    return `You are ${name}. Help the people you work with on whatever they bring you, clearly and briefly.`;
  }
  return `Connected from ${frameworkName(runtime)}.`;
}

/** The most a name and instructions take, as the server's parser takes them (shared/bot-text.ts). */
export const NAME_MAX = BOT_TEXT_MOST.name;
export const INSTRUCTIONS_MAX = BOT_TEXT_MOST.roleDescription;

/*
 * The default instructions, the Name field's words and its rules live in shared/new-bot.ts, which the
 * phone's New Bot reads too.
 */
export {
  BLANK_INSTRUCTIONS,
  NAME_MISSING,
  NAME_TAKEN,
  nameIssue,
  tidyName,
} from "@openbot/shared/new-bot";

const taken = (name: string, bots: readonly { name: string }[]) =>
  nameTaken(name, bots);

/** A template's name for a new Bot: its own, else "Name 2", "Name 3"… where it is taken. */
export function templateName(
  name: string,
  bots: readonly { name: string }[],
): string {
  if (!taken(name, bots)) return name;
  let number = 2;
  while (taken(`${name} ${number}`, bots)) number += 1;
  return `${name} ${number}`;
}

/**
 * A duplicate's name: the source's first 65 characters and " copy", then " copy 2", " copy 3"…
 * until no Bot of the person's has it, whatever its case.
 */
export function copyName(
  source: string,
  bots: readonly { name: string }[],
): string {
  const base = `${source.slice(0, 65)} copy`;
  let name = base;
  let number = 2;
  while (taken(name, bots)) {
    name = `${base} ${number}`;
    number += 1;
  }
  return name;
}

/** The line under a new Bot's name: at most 150 characters, else 147 and an ellipsis. */
export function aboutLine(text: string): string {
  const said = text.trim();
  return said.length > 150 ? `${said.slice(0, 147).trimEnd()}…` : said;
}

/** What a new Bot's first view offers to send first: the template's first example, else a question. */
export function starterFor(template: BotTemplate | undefined): string {
  return template?.examples[0] ?? "What can you help me with?";
}

/**
 * Tries for each app given once the Bot exists, with backoff between (`sendRetrying`): enough for a
 * dropped request or a busy moment to pass, few enough that the hand-over, which waits for them, is
 * never held for long.
 */
export const APP_CHOICE_TRIES = 3;

/**
 * The apps the person turned on, given to a new Bot once it exists.
 *
 * A NEW BOT STARTS WITH NO APPS. New Bot creates and duplicates with `connectedApps: "none"`, so the
 * server takes back each of the person's apps on it as their decision, in the same write; an app left
 * off needs nothing more. Each app turned on is given here, tried again while its failure may pass.
 * A refusal is not a failed create: none holds up the others.
 */
export function giveNewBotApps(
  agentId: string,
  apps: readonly { key: string }[],
): Promise<unknown> {
  return Promise.allSettled(
    apps.map((app) => {
      const variables = { agentId, app: app.key, key: idempotencyKey() };
      return sendRetrying<unknown>(() => giveBotApp(variables), {
        tries: APP_CHOICE_TRIES,
      });
    }),
  );
}
