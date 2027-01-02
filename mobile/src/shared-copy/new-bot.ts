/**
 * Written by scripts/generate-mobile-shared.ts from shared/new-bot.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * New Bot's rules and words, the same on every device: what a new Bot that runs inside OpenBot is made with, and
 * what its Name field says. The web app's New Bot (app/src/lib/agents/new-bot.ts) and the phone's (through its copy,
 * mobile/src/shared-copy, `bun run mobile:shared`) both read them, so a Bot made on the phone is made as one made on
 * the web: the same subtitle, the same engine, and the same default instructions when the person writes none. The
 * phone's old New Bot copied "What it does" into the subtitle too, a long line under the Bot's name.
 *
 * Imports nothing, so the phone's copy is this file word for word.
 */

/**
 * What a Bot that runs inside OpenBot is powered by: its subtitle's "Powered by OpenBot", and the framework it is
 * told it runs on.
 */
export const OPENBOT_HARNESS_NAME = "OpenBot";

/**
 * The engine a new Bot that runs inside OpenBot is made on, by harness id: OpenBot's own LangGraph agent in
 * TypeScript (`agent-langgraph-ts`).
 *
 * New Bot sends it with a Bot that has no address, and the server records it on that Bot. The server still decides
 * what each run uses: a Claude plan keeps the Claude Agent SDK engine, and a deployment whose administrator switched
 * the default back runs its Bots on the built-in agent.
 */
export const DEFAULT_BOT_ENGINE = "langgraph-ts";

/** The subtitle under the name of a new Bot that runs inside OpenBot: what runs it. */
export const BUILT_IN_SUBTITLE = `Powered by ${OPENBOT_HARNESS_NAME}`;

/** What a Bot made with no instructions is told: short answers, and to ask before acting. */
export const BLANK_INSTRUCTIONS =
  "Keep answers concise. Ask me before making changes or sharing anything.";

export const NAME_MISSING = "Give your Bot a name.";
export const NAME_TAKEN = "That name is in use. Choose a different one.";

/**
 * Tries for each app given once a new Bot exists, with backoff between: enough for a dropped request or a busy moment
 * to pass, few enough that the hand-over, which waits for them, is never held for long. The same on the phone as on
 * the web, which each kept as a number of its own.
 */
export const APP_CHOICE_TRIES = 3;

/** A name as it is saved: no space at either end, and one space between words. */
export function tidyName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/** Whether a name is one of these Bots', whatever its case. */
export function nameTaken(
  name: string,
  bots: readonly { name: string }[],
): boolean {
  const wanted = tidyName(name).toLowerCase();
  return bots.some((bot) => tidyName(bot.name).toLowerCase() === wanted);
}

/** A template's name for a new Bot: its own, else "Name 2", "Name 3"… where it is taken. */
export function templateName(
  name: string,
  bots: readonly { name: string }[],
): string {
  if (!nameTaken(name, bots)) return name;
  let number = 2;
  while (nameTaken(`${name} ${number}`, bots)) number += 1;
  return `${name} ${number}`;
}

/** What is wrong with a name for a new Bot among the person's Bots, if anything. */
export function nameIssue(
  name: string,
  bots: readonly { name: string }[],
): string | undefined {
  const tidy = tidyName(name);
  if (tidy === "") return NAME_MISSING;
  if (nameTaken(tidy, bots)) return NAME_TAKEN;
  return undefined;
}
