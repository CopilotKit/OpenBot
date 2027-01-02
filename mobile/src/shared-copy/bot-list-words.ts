/**
 * Written by scripts/generate-mobile-shared.ts from shared/bot-list-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * THE BOTS LIST'S WORDS FOR HIDDEN BOTS, in one place for the web app and OpenBot Mobile (the phone reads them through
 * mobile/src/shared-copy/, written by scripts/generate-mobile-shared.ts). Bots a person hid from their own list wait,
 * folded away, at the foot of the Bots list, each with Show, which puts it back on the list (unhideBot).
 */
export const HIDDEN_BOTS_WORDS = {
  /** The folded section's heading, with how many Bots wait under it. */
  heading: (count: number) => `Hidden · ${count}`,
  /** The button on each hidden Bot that puts it back on the list. */
  show: "Show",
  /** The same button, as a screen reader names it. */
  showBot: (name: string) => `Show ${name}`,
  /**
   * What the brief message says once a Bot is hidden, or put back (prototype `hideBot`, `revealBot`):
   * hiding takes it off the list and stops nothing it does.
   */
  hiddenSaid: "Hidden from your list. Your work continues.",
  shownSaid: "Back on your Bots list.",
} as const;
