import { HIDDEN_BOTS_WORDS } from "@openbot/shared/bot-list-words";
import { type FinishName, finishNamed } from "@openbot/tokens/finishes";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  HANDOFF_TITLE,
  showsHandoffs,
} from "@/components/agents/handoff-panel";
import { connectorCount } from "@/components/bot-profile/access";
import { useDefaultModelEditor } from "@/components/bot-profile/default-model";
import { deleteRowSaid, resetRowSaid } from "@/components/bot-profile/manage";
import {
  SYSTEM_OWNED_SAID,
  useIsolatedState,
} from "@/components/bot-profile/setup";
import { hasConnection } from "@/components/bot-profile/setup-fields";
import { useBot, useBotPlugins } from "@/components/bot-profile/use-bot-reads";
import { BusinessComputerLink } from "@/components/edition/team-features-dialog";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
import { toast } from "@/components/ui/toast";
import {
  FinishPicker,
  FinishPickerTrigger,
} from "@/components/bots/finish-picker";
import {
  IconActivity,
  IconAdjustments,
  IconAiMagic,
  IconArrowsExchange,
  IconBell,
  IconCanvas,
  IconCopy,
  IconDeviceDesktop,
  IconLayoutGrid,
  IconLink,
  IconMemory,
  IconMessage,
  IconMinus,
  IconPencil,
  IconPin02,
  IconPlug,
  IconPlus,
  IconRefresh,
  IconRepeat,
  IconShieldTick,
  IconStack2,
  IconTrash,
  IconUserAccount,
  IconUsers,
} from "@/components/icons";
import { usePlanPanel } from "@/components/planning/openers";
import {
  type SidePanel,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { setupSummary } from "@/lib/agents/bot-summaries";
import { botChange } from "@/lib/agents/form";
import {
  setAgentFinishMutationOptions,
  setAgentHiddenMutationOptions,
  setAgentPinnedMutationOptions,
  updateAgentMutationOptions,
} from "@/lib/agents/mutations";
import {
  type AgentProfile,
  agentHandoffQueryOptions,
} from "@/lib/agents/queries";
import { useBotSharing } from "@/lib/agents/sharing";
import { useWhoseBot } from "@/lib/agents/whose";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { approvalSettingsOptions, botSkipQueryOptions } from "@/lib/approvals";
import { useBotInstructionsText } from "@/lib/bot-determined/instructions-text";
import { setBotPausedMutationOptions } from "@/lib/bot-lifecycle/mutations";
import {
  type BotNotify,
  botLifecycleQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
} from "@/lib/deployment/queries";
import { botFinish } from "@/lib/finish";
import { failureSaid } from "@/lib/load-failure";
import { memoriesQueryOptions } from "@/lib/memory";
import {
  proactiveAllowedQueryOptions,
  proactiveSettingsQueryOptions,
  proactivityPauseQueryOptions,
} from "@/lib/proactive";
import { responsibilitiesQueryOptions } from "@/lib/responsibilities";
import { mergeRoutines, working } from "@/lib/routines/merged";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { instructionsQueryOptions } from "@/lib/settings/queries";
import { queryClient } from "@/query-client";
import { useSharingWords } from "./bot-page-lists";
import {
  BOT_PAGE_TITLES,
  type BotPageScreen,
  BotSectionPage,
} from "./bot-pages";
import { ComputerSettingsPage } from "./computer-settings";
import { useDuplicateBot } from "./duplicate-bot";
import { ExploreBots, ExploreBotsActions } from "./explore-bots";
import { InstructionsFiles } from "./instructions-files";
import { ButtonRow, LinkRow, SwitchRow, useFollow } from "./rows";

/*
 * BOT SETTINGS, the new design's side panel for one Bot (the sliders beside a conversation's Bot, or
 * the Bot's card in the rail). Its profile page: who the Bot is and its finish, Active, then what the
 * Bot has, then how it is set up, then the person's own list. Its Setup page: the Bot's instructions,
 * editing and duplicating it, and where and on what it runs.
 *
 * Every value is read as today's Bot page reads it. Each row the design opens as a page of the panel
 * (Plugins, Artifacts, Memory, Skills, Activity, Setup, Approvals, Sharing, Notifications, Computer
 * settings; in Setup, Edit setup, Default model, Connected agent and Computer settings; in Sharing,
 * People and teams; in Memory, Add fact; Explore Bots) opens there, with Back (`openBotPage`,
 * bot-pages.tsx, bot-page-lists.tsx, computer-settings.tsx and explore-bots.tsx). Routines and
 * Proactivity open the Bot's plan panel (`usePlanPanel`), with Back to here.
 */

/** The panel's name, for the side panel's Back and for whoever asks which panel is shown. */
export const BOT_SETTINGS_PANEL = "bot-settings";

/** Open Bot settings for the Bot `botId`, from the conversation `chatId` (null: from its rail). */
export function openBotSettings(
  panel: SidePanel,
  { botId, chatId }: { botId: string; chatId: string | null },
) {
  panel.open(
    { name: BOT_SETTINGS_PANEL, view: null, chat: chatId, bot: botId },
    "Bot settings",
    <BotSettingsPanel botId={botId} chatId={chatId} />,
    { actions: <BotPinToggle botId={botId} /> },
  );
}

/** Which Bot the panel is about, and the conversation it was opened from. */
export type BotAt = { botId: string; chatId: string | null };

/**
 * Open a page of Bot settings (`BOT_PAGE_TITLES`) in the panel, titled as the design titles it, with
 * Back to the page it was opened from. Every row that the design opens as a page of the panel goes
 * through here, so none leaves for today's Bot page, and so does an address that names the page
 * (from-address.tsx).
 */
export function openBotPage(
  panel: SidePanel,
  at: BotAt,
  screen: BotPageScreen,
) {
  panel.open(
    {
      name: BOT_SETTINGS_PANEL,
      view: { screen },
      chat: at.chatId,
      bot: at.botId,
    },
    BOT_PAGE_TITLES[screen],
    screen === "bots" ? <ExploreBots /> : <BotPage at={at} screen={screen} />,
    screen === "bots" ? { actions: <ExploreBotsActions /> } : undefined,
  );
}

/**
 * Open the Bot's Computer settings in the panel, as a page of Bot settings: from its Computer rows,
 * and from the computer panel's own settings button, so every way in is the same page, with Back to
 * where it was opened from.
 */
export function openComputerSettings(panel: SidePanel, at: BotAt) {
  openBotPage(panel, at, "computer");
}

/** A page of Bot settings, for the Bot as it is read now. */
function BotPage({
  at,
  screen,
}: {
  at: BotAt;
  screen: Exclude<BotPageScreen, "bots">;
}) {
  const panel = useSidePanel();
  const read = useBot(at.botId);
  if (read.isPending) return null;
  if (read.error)
    return (
      <p className="bot-settings-refused" role="alert">
        {failureSaid(read.error)}
      </p>
    );
  if (screen === "setup") return <Setup at={at} bot={read.data} />;
  if (screen === "computer")
    return <ComputerSettingsPage bot={read.data} chatId={at.chatId} />;
  return (
    <BotSectionPage
      back={panel.back}
      bot={read.data}
      open={(next) => openBotPage(panel, at, next)}
      screen={screen}
    />
  );
}

/** Pin Bot / Unpin Bot, in the panel's header beside Close: the person's own list only. */
export function BotPinToggle({ botId }: { botId: string }) {
  const bot = useBot(botId).data;
  const pin = useMutation(setAgentPinnedMutationOptions(queryClient));
  if (!bot) return null;
  // An administrator put it in this person's list: it stays pinned.
  const pinned = bot.pinned || bot.assignedToMe;
  const label = pinned ? "Unpin Bot" : "Pin Bot";
  return (
    <button
      aria-label={label}
      aria-pressed={pinned}
      className="bot-settings-pin"
      disabled={bot.assignedToMe || pin.isPending}
      onClick={() => pin.mutate({ agentId: bot.id, pinned: !pinned })}
      title={label}
      type="button"
    >
      <IconPin02 aria-hidden />
    </button>
  );
}

const NOTIFY_VALUE: Record<BotNotify, string> = {
  all: "Everything",
  needs_input: "When needed",
  none: "Badges only",
};

/** A row that opens a page of Bot settings in the panel, as the design opens it. */
function PageRow({
  screen,
  at,
  ...body
}: Omit<Parameters<typeof ButtonRow>[0], "onClick"> & {
  screen: BotPageScreen;
  at: BotAt;
}) {
  const panel = useSidePanel();
  return <ButtonRow {...body} onClick={() => openBotPage(panel, at, screen)} />;
}

/**
 * Who the Bot is: its orb (the finish picker's trigger, for whoever may change the Bot), its name or
 * title, and what it does. The palette opens under it.
 */
function Intro({
  bot,
  title,
  about,
  full = false,
  whose = null,
}: {
  bot: AgentProfile;
  title: string;
  about: string;
  /** The Setup page says what it does in full; the profile keeps three lines. */
  full?: boolean;
  /** Whose it is ("Your Bot.", or the organization's shared Bot), under what it does. */
  whose?: string | null;
}) {
  const paletteId = useId();
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState("");
  const finish = useMutation(
    setAgentFinishMutationOptions(queryClient, bot.id),
  );
  const chosen = botFinish(bot.avatarSeed, bot.finish ?? null).finish;
  const triggerId = `${paletteId}-orb`;
  const close = () => {
    setOpen(false);
    document.getElementById(triggerId)?.focus({ preventScroll: true });
  };
  return (
    <>
      <div className="bot-settings-intro" data-full={full ? "" : undefined}>
        {bot.canManage ? (
          <FinishPickerTrigger
            controls={paletteId}
            expanded={open}
            finish={bot.finish ?? null}
            id={triggerId}
            name={bot.name}
            onToggle={() => setOpen((now) => !now)}
            seed={bot.avatarSeed}
            size={36}
          />
        ) : (
          <BotOrb
            finish={bot.finish ?? null}
            name={bot.name}
            seed={bot.avatarSeed}
            size={36}
          />
        )}
        <div>
          {title ? <strong>{title}</strong> : null}
          <p>{about}</p>
          {whose ? (
            <p className="bot-settings-whose" data-testid="bot-whose">
              {whose}
            </p>
          ) : null}
        </div>
      </div>
      {bot.canManage && open ? (
        <FinishPicker
          className="bot-settings-palette"
          id={paletteId}
          onChoose={(name: FinishName) => {
            // The finish it has already: nothing to save, and the palette closes.
            if (name === chosen.name) return close();
            finish.reset();
            finish.mutate(name, {
              onSuccess: () => setSaid(`${bot.name} · ${labelOf(name)}`),
            });
            setSaid(`${bot.name} · ${labelOf(name)}`);
          }}
          onClose={close}
          value={chosen.name}
        />
      ) : null}
      {finish.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(finish.error)}
        </p>
      ) : null}
      <span className="sr-only" role="status">
        {finish.isError ? "" : said}
      </span>
    </>
  );
}

function labelOf(name: FinishName): string {
  return finishNamed(name)?.label ?? name;
}

/** The Bot's profile page in the panel. */
export function BotSettingsPanel({
  botId,
  chatId,
}: {
  botId: string;
  chatId: string | null;
}) {
  const read = useBot(botId);
  if (read.isPending) return null;
  if (read.error)
    return (
      <p className="bot-settings-refused" role="alert">
        {failureSaid(read.error)}
      </p>
    );
  return <Profile bot={read.data} chatId={chatId} />;
}

function Profile({
  bot,
  chatId,
}: {
  bot: AgentProfile;
  chatId: string | null;
}) {
  const follow = useFollow();
  // Routines and Proactivity open the Bot's plan in the panel, with Back to here.
  const plan = usePlanPanel();
  const id = bot.id;
  const here: BotAt = { botId: id, chatId };
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const memoryOffered = useOffersMemory();
  const lifecycle = useQuery(botLifecycleQueryOptions(id));
  const pause = useMutation(setBotPausedMutationOptions(queryClient));
  const hide = useMutation(setAgentHiddenMutationOptions(queryClient));
  const routines = useQuery(routinesQueryOptions());
  const goals = useQuery(responsibilitiesQueryOptions());
  const checkIns = useQuery(proactiveSettingsQueryOptions());
  const checksAllowed = useQuery(proactiveAllowedQueryOptions());
  const proactivityPause = useQuery(proactivityPauseQueryOptions(id));
  const plugins = useBotPlugins(id);
  const memories = useQuery({
    ...memoriesQueryOptions(),
    enabled: memoryOffered,
  });
  const approvals = useQuery(approvalSettingsOptions());
  const skip = useQuery(botSkipQueryOptions(id));
  const model = useDefaultModelEditor(bot, async () => undefined);
  const whose = useWhoseBot(bot);

  const paused = lifecycle.data?.paused === true;

  // Its routines and goals at work, counted as the Routines list draws them.
  const activeRoutines =
    routines.data && goals.data
      ? mergeRoutines({
          routines: routines.data.routines,
          goals: goals.data,
          checkIns: [],
          agentId: id,
        }).filter(working).length
      : null;
  const proactive = checkIns.data?.some(
    (checkIn) => checkIn.botId === id && checkIn.enabled,
  );
  const facts = memories.data?.filter(
    (memory) =>
      memory.enabled &&
      memory.reviewState !== "unreviewed" &&
      (memory.formedByBotId === null || memory.formedByBotId === id),
  ).length;
  const setupValue = hasConnection(bot)
    ? (bot.framework ?? setupSummary(bot, personal ? "personal" : "team"))
    : bot.defaultModel
      ? model.shortSummary
      : "";
  const approvalValue =
    skip.data?.skipApprovals && skip.data.available
      ? "Skip approvals"
      : approvals.data?.preferences?.effectiveMode === "auto"
        ? "Auto"
        : approvals.data
          ? "Manual"
          : "";
  const sharingValue = useSharingWords(bot);
  const refused = pause.error ?? hide.error;
  const identityAbout = [
    bot.title && bot.title !== bot.name ? shownSubtitle(bot.title) : "",
    bot.roleDescription,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="bot-settings">
      <Intro about={identityAbout} bot={bot} title={bot.name} whose={whose} />
      {refused ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(refused)}
        </p>
      ) : null}
      <SwitchRow
        disabled={!lifecycle.data || pause.isPending}
        on={!paused}
        onChange={(active) => {
          hide.reset();
          pause.mutate({ agentId: id, paused: !active });
        }}
        sub={paused ? "Work is paused for you." : undefined}
        title="Active"
      />
      <ButtonRow
        icon={IconRepeat}
        onClick={() =>
          plan.openRoutines({ id, name: bot.name }, { chat: chatId })
        }
        title="Routines"
        value={
          paused ? "Paused" : activeRoutines ? `${activeRoutines} active` : ""
        }
      />
      <ButtonRow
        icon={IconBell}
        onClick={() =>
          plan.openProactivity({ id, name: bot.name }, { chat: chatId })
        }
        title="Proactivity"
        value={
          paused || proactivityPause.data
            ? "Paused"
            : checkIns.data && checksAllowed.data !== undefined
              ? proactive && checksAllowed.data
                ? "On"
                : "Off"
              : ""
        }
      />
      <div className="bot-settings-group">
        {/* Whether this Bot's calls on a shared account are refused now, with the button that asks
            an admin: about what it can reach, so above Plugins, as today's Bot page puts it in For
            you. Nothing where there is nothing to say. */}
        {bot.canManage ? (
          <div className="bot-settings-notice">
            <SharedAppNotice botId={id} reason="publish" />
          </div>
        ) : null}
        <PageRow
          at={here}
          icon={IconPlug}
          screen="connectors"
          title="Plugins"
          value={
            plugins.data ? `${connectorCount(plugins.data)} connected` : ""
          }
        />
        <PageRow
          at={here}
          icon={IconCanvas}
          screen="library"
          title="Artifacts"
          value=""
        />
        {memoryOffered ? (
          <PageRow
            at={here}
            icon={IconMemory}
            screen="memory"
            title="Memory"
            value={
              facts === undefined
                ? ""
                : `${facts} ${facts === 1 ? "fact" : "facts"}`
            }
          />
        ) : null}
        <PageRow
          at={here}
          icon={IconAiMagic}
          screen="skills"
          title="Skills"
          value={plugins.data ? String(plugins.data.skills.length) : ""}
        />
        <PageRow
          at={here}
          icon={IconActivity}
          screen="activity"
          title="Activity"
          value=""
        />
      </div>
      <div className="bot-settings-group">
        <PageRow
          at={here}
          icon={IconAdjustments}
          screen="setup"
          title="Setup"
          value={setupValue}
        />
        <PageRow
          at={here}
          icon={IconDeviceDesktop}
          screen="computer"
          title="Computer"
          value={bot.isolated ? "Isolated" : ""}
        />
        <PageRow
          at={here}
          icon={IconShieldTick}
          screen="approvals"
          title="Approvals"
          value={approvalValue}
        />
        {personal ? null : (
          <PageRow
            at={here}
            icon={IconUsers}
            screen="sharing"
            title="Sharing"
            value={sharingValue}
          />
        )}
        <PageRow
          at={here}
          icon={IconMessage}
          screen="reach"
          title="Notifications"
          value={lifecycle.data ? NOTIFY_VALUE[lifecycle.data.notify] : ""}
        />
      </div>
      <div className="bot-settings-group">
        {bot.assignedToMe ? null : (
          <ButtonRow
            chevron={false}
            disabled={hide.isPending}
            icon={bot.hidden ? IconPlus : IconMinus}
            onClick={() => {
              pause.reset();
              const hidden = !bot.hidden;
              hide.mutate(
                { agentId: id, hidden },
                {
                  // The design says what happened, and that hiding stops none of the Bot's work.
                  onSuccess: () =>
                    toast.add({
                      title: hidden
                        ? HIDDEN_BOTS_WORDS.hiddenSaid
                        : HIDDEN_BOTS_WORDS.shownSaid,
                      type: "success",
                    }),
                },
              );
            }}
            title={bot.hidden ? "Show in my list" : "Hide from my list"}
          />
        )}
        <PageRow
          at={here}
          icon={IconLayoutGrid}
          screen="bots"
          title="Explore Bots"
        />
      </div>
    </div>
  );
}

const ISOLATED_WORDS =
  "This Bot runs on its own computer at extra cost. People who use it share its files and sign-ins.";

/** The Bot's Setup page in the panel: Back returns to Bot settings. */
function Setup({ bot, at: here }: { bot: AgentProfile; at: BotAt }) {
  const follow = useFollow();
  const id = bot.id;
  const editable = bot.canManage;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const standing = useQuery(instructionsQueryOptions());
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const duplicate = useDuplicateBot();
  const model = useDefaultModelEditor(bot, async () => undefined);
  const isolated = useIsolatedState(bot, ISOLATED_WORDS);
  const connected = hasConnection(bot);
  // What it is told, in Bot Admin's order: INSTRUCTIONS.md, its instructions, What it does.
  const told = useBotInstructionsText(bot);
  const sharingWords = useSharingWords(bot);
  const memory = useOffersMemory();
  const handoff = useQuery({
    ...agentHandoffQueryOptions(id),
    enabled: !personal,
  });

  return (
    <div className="bot-settings" data-page="setup">
      <Intro about={bot.roleDescription} bot={bot} full title={bot.title} />
      <h3 className="bot-settings-subhead">Instructions</h3>
      <p className="bot-settings-copy" data-instructions="" data-standing="">
        {told.text ||
          "No instructions yet. Tell this Bot what it's for and how it should work."}
      </p>
      {editable ? (
        <PageRow
          at={here}
          icon={IconPencil}
          screen="identity"
          sub="Name, title and instructions"
          title="Edit setup"
        />
      ) : (
        <p className="bot-settings-copy">The Bot owner manages its setup.</p>
      )}
      {bot.systemOwned ? (
        <p className="bot-settings-copy" data-system-owned="">
          System owned. {SYSTEM_OWNED_SAID}
        </p>
      ) : null}
      {editable && !connected ? (
        <ButtonRow
          disabled={duplicate.pending}
          icon={IconCopy}
          onClick={() => duplicate.open(id)}
          sub="Private copy without chats, keys or app access"
          title="Duplicate Bot"
        />
      ) : null}
      {duplicate.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(duplicate.error)}
        </p>
      ) : null}
      {standing.data ? (
        <LinkRow
          icon={IconUserAccount}
          link={{ to: "/settings" }}
          onFollow={follow}
          sub={standing.data}
          title="Instructions for every Bot"
        />
      ) : null}
      <InstructionsFiles at={here} bot={bot} />
      <div className="bot-settings-group">
        {connected ? (
          <PageRow
            at={here}
            icon={IconLink}
            screen="agent"
            sub={bot.framework ?? setupSummary(bot)}
            title="Connected agent"
          />
        ) : (
          <PageRow
            at={here}
            icon={IconStack2}
            screen="model"
            sub={model.shortSummary}
            title="Default model"
          />
        )}
        {/* Which other Bots it may ask, where it is chosen per Bot (the team edition), as today's
            Setup has it: nothing for somebody who can't change it and has nothing to read. */}
        {!personal && showsHandoffs(handoff.data) ? (
          <PageRow
            at={here}
            icon={IconArrowsExchange}
            screen="handoffs"
            sub={handoffCount(handoff.data?.reachable.length ?? 0)}
            title={HANDOFF_TITLE}
          />
        ) : null}
        {personal ? null : (
          <PageRow
            at={here}
            icon={IconUsers}
            screen="sharing"
            sub={sharingWords || undefined}
            title="Sharing"
          />
        )}
        {/* One person shares one computer in the personal edition: no switch, and where a Bot can
            have its own, as today's Setup says. */}
        {editable && !bot.systemOwned && !personal ? (
          <SwitchRow
            disabled={update.isPending || !isolated.editable}
            on={bot.isolated}
            onChange={(next) =>
              update.mutate({
                agentId: id,
                input: botChange({ isolated: next }),
              })
            }
            sub={update.error ? failureSaid(update.error) : isolated.summary}
            title="Isolated computer"
          />
        ) : null}
        {personal ||
        (editable &&
          !bot.systemOwned &&
          isolated.cloud &&
          isolated.deploymentCant &&
          !update.error) ? (
          <p className="bot-settings-note">
            <BusinessComputerLink className="text-xs" />
          </p>
        ) : null}
        <PageRow
          at={here}
          icon={IconDeviceDesktop}
          screen="computer"
          sub={bot.isolated ? "Isolated" : "Browser and saved logins"}
          title="Computer"
        />
      </div>
      {/* Last, what can't be undone, as today's Manage ends: Reset for anybody (what the Bot has
          with them), Delete for whoever may manage it. Each asks on a page of its own first. */}
      <div className="bot-settings-group">
        <PageRow
          at={here}
          chevron={false}
          icon={IconRefresh}
          screen="reset"
          sub={resetRowSaid(memory)}
          title="Reset Bot"
          tone="danger"
        />
        {bot.canManage ? (
          <PageRow
            at={here}
            chevron={false}
            icon={IconTrash}
            screen="delete"
            sub={deleteRowSaid(personal)}
            title="Delete Bot"
            tone="danger"
          />
        ) : null}
      </div>
    </div>
  );
}

/** How many Bots it may ask, as the row's line says it. */
function handoffCount(count: number): string {
  return count === 0 ? "None yet" : `${count} ${count === 1 ? "Bot" : "Bots"}`;
}
