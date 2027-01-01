import {
  type BotSettingsPage,
  botSettingsTrail,
} from "@openbot/shared/bot-settings-addresses";
import { useEffect, useRef } from "react";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import { usePlanPanel } from "@/components/planning/openers";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import type { BotPageScreen } from "./bot-pages";
import { openRunTrace } from "./bot-run-trace";
import { type BotAt, openBotPage, openBotSettings } from "./bot-settings-panel";

/*
 * A PAGE OF BOT SETTINGS OPENED FROM AN ADDRESS (shared/bot-settings-addresses.ts).
 *
 * `/bots/<id>?settings=<page>` opens the Bot's main chat with `?botSettings=<page>`; the chat draws
 * this, which opens Bot settings on that page, with its parents behind it, so Back goes where it
 * would have had the person pressed their way there. Then the page is taken off the address
 * (`onOpened`): in the new design a panel doesn't reopen on a reload of its own.
 */

/**
 * Every page of the panel has an address. A page added to bot-pages.tsx without a line in
 * shared/bot-settings-addresses.ts fails to type-check here.
 */
type Unaddressed = Exclude<BotPageScreen, BotSettingsPage>;
const EVERY_PAGE_HAS_AN_ADDRESS: [Unaddressed] extends [never] ? true : never =
  true;
void EVERY_PAGE_HAS_AN_ADDRESS;

/** Open `page` of the Bot's settings, its parents first, in the side panel. */
export function BotSettingsFromAddress({
  at,
  page,
  item,
  onOpened,
}: {
  at: BotAt;
  page: BotSettingsPage;
  /** The one thing the page shows, where it shows one: a run's trace names its run. */
  item?: string;
  /** The page is open: take it off the address. */
  onOpened: () => void;
}) {
  const panel = useSidePanel();
  const plan = usePlanPanel();
  // Routines and Proactivity are the plan panel's, titled with the Bot's name.
  const needsName = page === "routines" || page === "proactivity";
  const bot = useBot(at.botId);
  const name = bot.data?.name;
  const done = useRef<string | null>(null);
  const key = `${at.botId}:${at.chatId}:${page}:${item ?? ""}`;

  useEffect(() => {
    if (done.current === key) return;
    if (needsName && name === undefined && !bot.error) return;
    done.current = key;
    for (const step of botSettingsTrail(page)) {
      if (step === "profile") openBotSettings(panel, at);
      else if (step === "routines" || step === "proactivity") {
        // Its name when read; a Bot that can't be read opens Bot settings, which says so.
        if (name === undefined) break;
        const opener =
          step === "routines" ? plan.openRoutines : plan.openProactivity;
        opener({ id: at.botId, name }, { chat: at.chatId });
      } else if (step === "trace") {
        // A run's trace is of one run: without it, Activity, where each run's trace opens.
        if (item)
          openRunTrace(panel, {
            botId: at.botId,
            runId: item,
            chat: at.chatId,
          });
      } else openBotPage(panel, at, step);
    }
    onOpened();
  }, [key, needsName, name, bot.error, page, item, panel, plan, at, onOpened]);

  return null;
}
