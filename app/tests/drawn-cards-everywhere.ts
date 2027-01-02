import { BOT_ADMIN_SETTINGS_TOOLS } from "@openbot/shared/bot-admin-tools";
import { CONNECTOR_CARDS } from "@/components/connector-cards";
import {
  drawnSettingsToolRefs,
  SETTINGS_REF_PREFIX,
} from "@/components/settings-tools/settings-tool-card";
import { licenceSettingsToolCards } from "@/components/settings-tools/settings-tool-cards-licence";
import {
  DRAWN_TOOL_CARDS,
  REDESIGN_SETTINGS_TOOLS,
} from "@/lib/copilot/drawn-cards";

/**
 * WHAT A RUN DECLARES WHERE NOTHING MORE IS OFFERED, READ FROM THE CARDS THE APP DRAWS.
 *
 * Every card the app draws (its fixed cards, then every settings and Routines card it registers, in
 * the order it registers them), less the cards of each group of tools the server offers only in some
 * places: Bot Admin's (the shared list the server offers it from), the license's (their own card
 * file) and the new design's. So a card for a tool offered to everyone is declared the moment its
 * renderer is registered, and no test names it. A card of a group offered only in some places, in
 * that list, fails here: that was 788 bytes more on every message to a stock AG-UI agent where Bot
 * Admin was off (17 Dec 2026), and 68 more where OpenBot had no license of its own (22 Dec 2026).
 *
 * The wire names are written out, not imported: the server reads them (`DRAWN_CARDS_PROP` on the
 * server), so renaming the constant must fail here too.
 */
export function cardsWhereNothingMoreIsOffered(): {
  tools: string[];
  appAccess: true;
} {
  const onlyWhereOffered = new Set([
    ...BOT_ADMIN_SETTINGS_TOOLS,
    ...Object.keys(licenceSettingsToolCards),
    ...REDESIGN_SETTINGS_TOOLS,
  ]);
  const everywhere = drawnSettingsToolRefs().filter(
    (ref) =>
      !(
        ref.startsWith(SETTINGS_REF_PREFIX) &&
        onlyWhereOffered.has(ref.slice(SETTINGS_REF_PREFIX.length))
      ),
  );
  // Every kind of app answer the app draws a card for (`CONNECTOR_CARDS`), whichever app answered.
  const results = Object.keys(CONNECTOR_CARDS).map((kind) => `result/${kind}`);
  return {
    tools: [...new Set([...DRAWN_TOOL_CARDS, ...everywhere, ...results])],
    appAccess: true,
  };
}

/** A run's whole `forwardedProps` where nothing more is offered, in the time zone given. */
export function runPropertiesWhereNothingMoreIsOffered(
  timeZone: string,
): Record<string, unknown> {
  return {
    openbotTimeZone: timeZone,
    openbotCards: cardsWhereNothingMoreIsOffered(),
  };
}
