import {
  type BotSettingsPage,
  botSettingsTrail,
  skillFileOf,
} from "@openbot/shared/bot-settings-addresses";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { ProactivitySubpage } from "@/components/bot-proactivity/in-panel";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import { openAdminRoutines } from "@/components/plan-admin/admin-routines";
import { usePlanPanel } from "@/components/planning/openers";
import {
  type PanelRestorer,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { botAppQueryOptions } from "@/lib/app-access/queries";
import { botDeterminedQueryOptions } from "@/lib/bot-determined/queries";
import { readSettled } from "@/lib/settled-read";
import { type BotSettingsAt, botSettingsAtAddress } from "./address";
import { openBotConnector } from "./bot-connector-page";
import type { BotPageScreen } from "./bot-pages";
import { openRunTrace } from "./bot-run-trace";
import { openNewSkill, openSkill, openSkillFile } from "./instructions-files";
import { type BotAt, openBotPage, openBotSettings } from "./open-bot-settings";

/*
 * A PAGE OF BOT SETTINGS OPENED FROM AN ADDRESS (shared/bot-settings-addresses.ts and the panel's own
 * address, lib/sidebar-layout/panel-address.ts).
 *
 * `/bots/<id>?settings=<page>` opens the Bot's main chat with Bot settings named in the panel's
 * address (`panel=bot-settings&panelBot=<id>&panelView=<page>`); a reload of any page of Bot
 * settings is that address too. It opens Bot settings on that page, with its parents behind it, so
 * Back goes where it would have had the person pressed their way there, and the address stays.
 *
 * A skill's file (`?settings=instructionsFile&file=determined/skills/<skill>/<file>`, or the panel's
 * `panelView=botSkillFile&panelItem=<skill>/<file>`) opens the same way: Setup, the skill's page,
 * then the file, as Setup's Files rows lead there. A skill's page and New skill open under Setup.
 * A connector's page (`panelView=botConnector&panelItem=<key>`) opens over Plugins.
 */

/**
 * Every page of the panel has an address. A page added to bot-pages.tsx without a line in
 * shared/bot-settings-addresses.ts fails to type-check here.
 */
type Unaddressed = Exclude<BotPageScreen, BotSettingsPage>;
const EVERY_PAGE_HAS_AN_ADDRESS: [Unaddressed] extends [never] ? true : never =
  true;
void EVERY_PAGE_HAS_AN_ADDRESS;

/**
 * The pages a Bot's Proactivity opens, as Bot settings' addresses name them, and as the plan panel
 * does (components/bot-proactivity/in-panel.tsx). A focus's page has no address here: today's
 * `/routines/check-ins/<id>` is its address (bots-address.tsx).
 */
const PROACTIVITY_PAGE_OF = {
  proactivityReportsTo: "reportsTo",
  proactivitySchedule: "schedule",
  proactivityAddFocus: "addFocus",
  proactivityAddEvent: "addEvent",
  proactivityLearned: "learned",
} as const satisfies Partial<Record<BotSettingsPage, ProactivitySubpage>>;

function isProactivityPage(
  page: BotSettingsPage,
): page is keyof typeof PROACTIVITY_PAGE_OF {
  return Object.hasOwn(PROACTIVITY_PAGE_OF, page);
}

/** Opens the Bot settings page its address names, its parents first, in the side panel. */
export const BotSettingsFromAddress: PanelRestorer = ({
  address,
  chat,
  reopen,
  drop,
}) => {
  const at = address.bot ? botSettingsAtAddress(address) : null;
  if (!address.bot || !at) return <Dropped drop={drop} />;
  return (
    <OpenBotSettingsAt
      at={{ botId: address.bot, chatId: chat }}
      page={at}
      reopen={reopen}
    />
  );
};

/** An address that names nothing this can open: the address lets it go. */
export function Dropped({ drop }: { drop: () => void }) {
  useEffect(() => drop(), [drop]);
  return null;
}

function OpenBotSettingsAt({
  at,
  page: { page, file, item, skill, newSkill, connector },
  reopen,
}: {
  at: BotAt;
  page: BotSettingsAt;
  reopen: (opens: () => void) => void;
}) {
  const panel = useSidePanel();
  const plan = usePlanPanel();
  // Routines and Proactivity are the plan panel's, titled with the Bot's name; so are Bot Admin's
  // Routines & triggers, opened under Routines, and the pages Proactivity opens.
  const needsName =
    page === "routines" ||
    page === "adminRoutines" ||
    botSettingsTrail(page).includes("proactivity");
  const bot = useBot(at.botId);
  const name = bot.data?.name;
  const skillFile =
    page === "instructionsFile" && file ? skillFileOf(file) : null;
  const skillSlug = skillFile?.slug ?? skill ?? null;
  // A skill's page is titled with the skill's title, read from the Bot's files.
  const folder = useQuery({
    ...botDeterminedQueryOptions(at.botId),
    enabled: skillSlug !== null,
  });
  const skillTitle = skillSlug
    ? folder.data?.skills.find((one) => one.slug === skillSlug)?.title
    : undefined;
  // A connector's page over Plugins is titled with the connector's name, read for this Bot.
  const app = useQuery({
    ...botAppQueryOptions(at.botId, connector ?? ""),
    enabled: connector !== undefined,
  });
  const done = useRef(false);
  const folderRead = readSettled(folder);
  const appRead = readSettled(app);

  useEffect(() => {
    if (done.current) return;
    if (needsName && name === undefined && !bot.error) return;
    if (skillSlug && !folderRead) return;
    if (connector && !appRead) return;
    done.current = true;
    reopen(() => {
      const underSetup = skillSlug !== null || newSkill === true;
      for (const step of botSettingsTrail(underSetup ? "setup" : page)) {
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
        } else if (step === "adminRoutines") {
          if (name === undefined) break;
          openAdminRoutines(panel, { id: at.botId, name }, { chat: at.chatId });
        } else if (isProactivityPage(step)) {
          // A page Proactivity opens, over it (opened the step before).
          if (name === undefined) break;
          plan.openProactivityPage(at.botId, PROACTIVITY_PAGE_OF[step], {
            chat: at.chatId,
          });
        } else openBotPage(panel, at, step);
      }
      // A skill or file the Bot no longer has opens its page all the same, which says so.
      if (skillSlug) openSkill(panel, at, skillSlug, skillTitle ?? skillSlug);
      if (skillFile) openSkillFile(panel, at, skillFile.slug, skillFile.path);
      if (newSkill) openNewSkill(panel, at);
      // A connector that can't be read opens its page all the same, which says so.
      if (connector)
        openBotConnector(
          panel,
          at,
          connector,
          app.data?.displayName ?? connector,
        );
    });
  }, [
    needsName,
    name,
    bot.error,
    page,
    item,
    newSkill,
    connector,
    appRead,
    app.data?.displayName,
    skillFile,
    skillSlug,
    skillTitle,
    folderRead,
    panel,
    plan,
    at,
    reopen,
  ]);

  return null;
}
