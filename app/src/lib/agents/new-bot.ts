import type { BotTemplate } from "@openbot/shared/bot-templates";
import { OPENBOT_HARNESS_NAME, WEB_HARNESSES } from "@openbot/shared/harnesses";
import { CreateBotRequestHarness } from "@/lib/api/generated/model";
import { idempotencyKey } from "@/lib/api/request";
import { sendRetrying } from "@/lib/api/retrying";
import { giveBotApp, takeBackBotAppFor } from "@/lib/app-access/mutations";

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
  if (runtime.kind === "builtin") return `Powered by ${OPENBOT_HARNESS_NAME}`;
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

/** The most a name and instructions take, as the server's parser takes them. */
export const NAME_MAX = 80;
export const INSTRUCTIONS_MAX = 5000;

/** What a Bot made with no instructions is told: short answers, and to ask before acting. */
export const BLANK_INSTRUCTIONS =
  "Keep answers concise. Ask me before making changes or sharing anything.";

export const NAME_MISSING = "Give your Bot a name.";
export const NAME_TAKEN = "That name is in use. Choose a different one.";

/** A name as it is saved: no space at either end, and one space between words. */
export function tidyName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/** Whether a name is one of these Bots', whatever its case. */
function taken(name: string, bots: readonly { name: string }[]): boolean {
  const wanted = tidyName(name).toLowerCase();
  return bots.some((bot) => tidyName(bot.name).toLowerCase() === wanted);
}

/** What is wrong with a name for a new Bot among the person's Bots, if anything. */
export function nameIssue(
  name: string,
  bots: readonly { name: string }[],
): string | undefined {
  const tidy = tidyName(name);
  if (tidy === "") return NAME_MISSING;
  if (taken(tidy, bots)) return NAME_TAKEN;
  return undefined;
}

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
 * Tries for each app's give or no once the Bot exists, with backoff between (`sendRetrying`): enough
 * for a dropped request or a busy moment to pass, few enough that the hand-over, which waits for
 * them, is never held for long.
 */
export const APP_CHOICE_TRIES = 3;

/**
 * Each of the person's apps given to a new Bot or refused it, as they left its switch.
 *
 * AN APP LEFT OFF IS A NO, AND IS SENT AS ONE. Where an organization's apps are open, OpenBot gives a
 * person's own Bot every app they connected the first time its apps are read, unless the person
 * decided that app on that Bot. So each app left off is taken back on the new Bot, which the server
 * keeps as the person's decision, across runs and restarts, as the switch on the Bot's page does.
 * Each is tried again while its failure may pass, so one dropped request doesn't leave an app on that
 * the person said no to. A refusal is not a failed create: none holds up the others.
 */
export function settleNewBotApps(
  agentId: string,
  apps: readonly { key: string }[],
  given: (app: string) => boolean,
): Promise<unknown> {
  return Promise.allSettled(
    apps.map((app) => {
      const variables = { agentId, app: app.key, key: idempotencyKey() };
      return sendRetrying<unknown>(
        () =>
          given(app.key) ? giveBotApp(variables) : takeBackBotAppFor(variables),
        { tries: APP_CHOICE_TRIES },
      );
    }),
  );
}
