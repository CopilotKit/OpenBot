/*
 * A FILE OF A BOT NAMED BY AN ADDRESS, CARRIED TO BOT SETTINGS.
 *
 * Today a link opens one file of a Bot's Instructions & skills tab (`?file=determined/skills/<slug>/
 * <path>`, Bot Admin's tree). In the new design that tab's address opens INSTRUCTIONS.md in Bot
 * settings (`?settings=instructionsFile`), by way of the Bot's chat; the file it named is carried here
 * and opened on top as its own page (components/bot-settings/instructions-files.tsx), so the link
 * still lands on that file, with Back walking up to its skill and to INSTRUCTIONS.md.
 *
 * Held for the one landing that follows the redirect, and taken once.
 */

const carried = new Map<string, string>();

/** The file `?file=` names, for the Bot's settings to open next; nothing carried without one. */
export function carryBotFile(botId: string, file: string | undefined): void {
  if (file) carried.set(botId, file);
  else carried.delete(botId);
}

/** The file carried for this Bot, taken so it opens once. */
export function takeCarriedBotFile(botId: string): string | undefined {
  const file = carried.get(botId);
  carried.delete(botId);
  return file;
}
