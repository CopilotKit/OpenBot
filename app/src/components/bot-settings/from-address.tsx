import {
  type BotSettingsPage,
  botSettingsTrail,
  isBotSettingsPage,
  skillFileOf,
} from "@openbot/shared/bot-settings-addresses";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import { openAdminRoutines } from "@/components/plan-admin/admin-routines";
import { usePlanPanel } from "@/components/planning/openers";
import {
  type PanelRestorer,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { botDeterminedQueryOptions } from "@/lib/bot-determined/queries";
import type { PanelAddress } from "@/lib/sidebar-layout/panel-address";
import type { BotPageScreen } from "./bot-pages";
import { openRunTrace } from "./bot-run-trace";
import { type BotAt, openBotPage, openBotSettings } from "./bot-settings-panel";
import { openNewSkill, openSkill, openSkillFile } from "./instructions-files";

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
 */

/**
 * Every page of the panel has an address. A page added to bot-pages.tsx without a line in
 * shared/bot-settings-addresses.ts fails to type-check here.
 */
type Unaddressed = Exclude<BotPageScreen, BotSettingsPage>;
const EVERY_PAGE_HAS_AN_ADDRESS: [Unaddressed] extends [never] ? true : never =
  true;
void EVERY_PAGE_HAS_AN_ADDRESS;

/** The views of Bot settings that aren't pages of the shared list: a skill, its file, New skill. */
const SKILL_VIEW = "botSkill";
const SKILL_FILE_VIEW = "botSkillFile";
const NEW_SKILL_VIEW = "botNewSkill";

/** What an address of Bot settings opens: a page, and on it a file, a run, a skill or New skill. */
export type BotSettingsAt = {
  page: BotSettingsPage;
  /** On the Bot's files' page, a skill's file, by its path in Bot admin's tree. */
  file?: string;
  /** The one thing the page shows, where it shows one: a run's trace names its run. */
  item?: string;
  /** Under Setup, a skill's page, by its slug. */
  skill?: string;
  /** Under Setup, New skill. */
  newSkill?: true;
};

/**
 * The panel's address of a page of Bot settings, as a page's own address names it
 * (`/bots/<id>?settings=<page>&item=<item>` or `&file=<path>`): what the panel would write had the
 * person pressed their way there.
 */
export function botSettingsAddress(
  botId: string,
  { page, file, item }: { page: BotSettingsPage; file?: string; item?: string },
): PanelAddress {
  const skillFile =
    page === "instructionsFile" && file ? skillFileOf(file) : null;
  const [view, at] = skillFile
    ? [SKILL_FILE_VIEW, `${skillFile.slug}/${skillFile.path}`]
    : [page === "profile" ? null : page, item ?? null];
  return {
    name: "bot-settings",
    bot: botId,
    view,
    item: at,
    tab: null,
  };
}

/** The page of Bot settings the panel's address names, or null for a view it doesn't know. */
export function botSettingsAtAddress(
  address: PanelAddress,
): BotSettingsAt | null {
  const { view, item } = address;
  if (view === null) return { page: "profile" };
  if (view === SKILL_FILE_VIEW)
    return item
      ? { page: "instructionsFile", file: `determined/skills/${item}` }
      : { page: "setup" };
  if (view === SKILL_VIEW)
    return item ? { page: "setup", skill: item } : { page: "setup" };
  if (view === NEW_SKILL_VIEW) return { page: "setup", newSkill: true };
  if (!isBotSettingsPage(view)) return null;
  return item ? { page: view, item } : { page: view };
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
  page: { page, file, item, skill, newSkill },
  reopen,
}: {
  at: BotAt;
  page: BotSettingsAt;
  reopen: (opens: () => void) => void;
}) {
  const panel = useSidePanel();
  const plan = usePlanPanel();
  // Routines and Proactivity are the plan panel's, titled with the Bot's name; so is Bot Admin's
  // Routines & triggers, opened under Routines.
  const needsName =
    page === "routines" || page === "proactivity" || page === "adminRoutines";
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
  const done = useRef(false);

  useEffect(() => {
    if (done.current) return;
    if (needsName && name === undefined && !bot.error) return;
    if (skillSlug && folder.isPending) return;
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
        } else openBotPage(panel, at, step);
      }
      // A skill or file the Bot no longer has opens its page all the same, which says so.
      if (skillSlug) openSkill(panel, at, skillSlug, skillTitle ?? skillSlug);
      if (skillFile) openSkillFile(panel, at, skillFile.slug, skillFile.path);
      if (newSkill) openNewSkill(panel, at);
    });
  }, [
    needsName,
    name,
    bot.error,
    page,
    item,
    newSkill,
    skillFile,
    skillSlug,
    skillTitle,
    folder.isPending,
    panel,
    plan,
    at,
    reopen,
  ]);

  return null;
}
