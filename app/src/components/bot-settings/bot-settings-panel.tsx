import { type FinishName, finishNamed } from "@openbot/tokens/finishes";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, type LinkComponentProps } from "@tanstack/react-router";
import { type ComponentType, type ReactNode, useId, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { connectorCount } from "@/components/bot-profile/access";
import { useDefaultModelEditor } from "@/components/bot-profile/default-model";
import { useIsolatedState } from "@/components/bot-profile/setup";
import { hasConnection } from "@/components/bot-profile/setup-fields";
import { useBot, useBotPlugins } from "@/components/bot-profile/use-bot-reads";
import {
  FinishPicker,
  FinishPickerTrigger,
} from "@/components/bots/finish-picker";
import {
  IconActivity,
  IconAdjustments,
  IconAiMagic,
  IconBell,
  IconCanvas,
  IconChevronRight,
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
  IconRepeat,
  IconShieldTick,
  IconStack2,
  IconUserAccount,
  IconUserGroup,
} from "@/components/icons";
import { useMedia } from "@/components/redesign-shell/shell-state";
import {
  COMPACT_PANEL,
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
import type { AgentProfile } from "@/lib/agents/queries";
import { useBotSharing } from "@/lib/agents/sharing";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { approvalSettingsOptions, botSkipQueryOptions } from "@/lib/approvals";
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
import { useDuplicateBot } from "./duplicate-bot";

/*
 * BOT SETTINGS, the new design's side panel for one Bot (the sliders beside a conversation's Bot, or
 * the Bot's card in the rail). Its profile page: who the Bot is and its finish, Active, then what the
 * Bot has, then how it is set up, then the person's own list. Its Setup page: the Bot's instructions,
 * editing and duplicating it, and where and on what it runs.
 *
 * Every value is read as today's Bot page reads it. A row whose screen isn't in the new design yet
 * opens today's page for that section; Setup opens in the panel.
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

function openSetup(
  panel: SidePanel,
  { botId, chatId }: { botId: string; chatId: string | null },
) {
  panel.open(
    {
      name: BOT_SETTINGS_PANEL,
      view: { screen: "setup" },
      chat: chatId,
      bot: botId,
    },
    "Setup",
    <BotSetupPage botId={botId} chatId={chatId} />,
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

/** A row's glyph, as the design draws it. */
type Glyph = ComponentType<{ "aria-hidden"?: boolean; className?: string }>;

/** What a row says: its glyph, its title, a line under it or a value at its end, and a chevron. */
function RowBody({
  icon: Icon,
  title,
  sub,
  value,
  chevron = true,
}: {
  icon?: Glyph;
  title: string;
  sub?: string;
  value?: string;
  chevron?: boolean;
}) {
  return (
    <>
      {Icon ? <Icon aria-hidden className="bot-settings-glyph" /> : null}
      <span className="bot-settings-text">
        <b>{title}</b>
        {sub ? <em>{sub}</em> : null}
      </span>
      {value !== undefined ? (
        <em className="bot-settings-value">{value}</em>
      ) : null}
      {chevron ? (
        <IconChevronRight aria-hidden className="bot-settings-chevron" />
      ) : null}
    </>
  );
}

type RowProps = Parameters<typeof RowBody>[0];

/** A row that opens a screen of the app. */
function LinkRow({
  link,
  onFollow,
  ...body
}: RowProps & { link: LinkComponentProps; onFollow?: () => void }) {
  return (
    <Link {...link} className="bot-settings-row" onClick={onFollow}>
      <RowBody {...body} />
    </Link>
  );
}

/** A row that does something here. */
function ButtonRow({
  onClick,
  disabled,
  ...body
}: RowProps & { onClick: () => void; disabled?: boolean }) {
  return (
    <button
      className="bot-settings-row"
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      <RowBody {...body} />
    </button>
  );
}

/** A row that is a switch: the whole row turns it, and the line under it says what it does. */
function SwitchRow({
  title,
  sub,
  on,
  disabled,
  onChange,
}: {
  title: string;
  sub?: ReactNode;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  // Named by its title alone; the line under it describes it.
  const id = useId();
  return (
    <button
      aria-checked={on}
      aria-describedby={sub ? `${id}-sub` : undefined}
      aria-labelledby={`${id}-title`}
      className="bot-settings-row"
      data-switch=""
      disabled={disabled}
      onClick={() => onChange(!on)}
      role="switch"
      type="button"
    >
      <span className="bot-settings-text">
        <b id={`${id}-title`}>{title}</b>
        {sub ? <em id={`${id}-sub`}>{sub}</em> : null}
      </span>
      <i aria-hidden className="bot-settings-track" data-on={on} />
    </button>
  );
}

/**
 * Leaving the panel for a screen of the app: below 1,120px the panel lies over the page, so it closes
 * to show the screen; beside the page it stays.
 */
function useFollow() {
  const panel = useSidePanel();
  const compact = useMedia(COMPACT_PANEL);
  return () => {
    if (compact) panel.close({ focus: false });
  };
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
}: {
  bot: AgentProfile;
  title: string;
  about: string;
  /** The Setup page says what it does in full; the profile keeps three lines. */
  full?: boolean;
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
  const panel = useSidePanel();
  const follow = useFollow();
  const id = bot.id;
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
  const sharing = useBotSharing(bot);
  const model = useDefaultModelEditor(bot, async () => undefined);

  const paused = lifecycle.data?.paused === true;
  const at = { agentId: id };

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
  const sharingValue =
    sharing === "everyone"
      ? "Organization"
      : sharing === "people"
        ? "Shared"
        : sharing === "private"
          ? "Private"
          : "";
  const refused = pause.error ?? hide.error;
  const identityAbout = [
    bot.title && bot.title !== bot.name ? shownSubtitle(bot.title) : "",
    bot.roleDescription,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="bot-settings">
      <Intro about={identityAbout} bot={bot} title={bot.name} />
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
      <LinkRow
        icon={IconRepeat}
        link={{ to: "/bots/$agentId/routines", params: at }}
        onFollow={follow}
        title="Routines"
        value={
          paused ? "Paused" : activeRoutines ? `${activeRoutines} active` : ""
        }
      />
      <LinkRow
        icon={IconBell}
        link={{ to: "/bots/$agentId/proactivity", params: at }}
        onFollow={follow}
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
        <LinkRow
          icon={IconPlug}
          link={{ to: "/bots/$agentId/apps", params: at }}
          onFollow={follow}
          title="Plugins"
          value={
            plugins.data ? `${connectorCount(plugins.data)} connected` : ""
          }
        />
        <LinkRow
          icon={IconCanvas}
          link={{ to: "/artifacts" }}
          onFollow={follow}
          title="Artifacts"
          value=""
        />
        {memoryOffered ? (
          <LinkRow
            icon={IconMemory}
            link={{ to: "/bots/$agentId/memory", params: at }}
            onFollow={follow}
            title="Memory"
            value={
              facts === undefined
                ? ""
                : `${facts} ${facts === 1 ? "fact" : "facts"}`
            }
          />
        ) : null}
        <LinkRow
          icon={IconAiMagic}
          link={{ to: "/bots/$agentId/skills", params: at }}
          onFollow={follow}
          title="Skills"
          value={plugins.data ? String(plugins.data.skills.length) : ""}
        />
        <LinkRow
          icon={IconActivity}
          link={{ to: "/bots/$agentId/activity", params: at }}
          onFollow={follow}
          title="Activity"
          value=""
        />
      </div>
      <div className="bot-settings-group">
        <ButtonRow
          icon={IconAdjustments}
          onClick={() => openSetup(panel, { botId: id, chatId })}
          title="Setup"
          value={setupValue}
        />
        <LinkRow
          icon={IconDeviceDesktop}
          link={{ to: "/bots/$agentId/computer", params: at }}
          onFollow={follow}
          title="Computer"
          value={bot.isolated ? "Isolated" : ""}
        />
        <LinkRow
          icon={IconShieldTick}
          link={{ to: "/bots/$agentId/approvals", params: at }}
          onFollow={follow}
          title="Approvals"
          value={approvalValue}
        />
        {personal ? null : (
          <LinkRow
            icon={IconUserGroup}
            link={{ to: "/bots/$agentId/sharing", params: at }}
            onFollow={follow}
            title="Sharing"
            value={sharingValue}
          />
        )}
        <LinkRow
          icon={IconMessage}
          link={{ to: "/bots/$agentId/reach", params: at }}
          onFollow={follow}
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
              hide.mutate({ agentId: id, hidden: !bot.hidden });
            }}
            title={bot.hidden ? "Show in my list" : "Hide from my list"}
          />
        )}
        <LinkRow
          icon={IconLayoutGrid}
          link={{ to: "/bots" }}
          onFollow={follow}
          title="Explore Bots"
        />
      </div>
    </div>
  );
}

/** The Bot's Setup page in the panel: Back returns to Bot settings. */
export function BotSetupPage({
  botId,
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
  return <Setup bot={read.data} />;
}

const ISOLATED_WORDS =
  "This Bot runs on its own computer at extra cost. People who use it share its files and sign-ins.";

function Setup({ bot }: { bot: AgentProfile }) {
  const follow = useFollow();
  const id = bot.id;
  const at = { agentId: id };
  const editable = bot.canManage;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const standing = useQuery(instructionsQueryOptions());
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const duplicate = useDuplicateBot();
  const model = useDefaultModelEditor(bot, async () => undefined);
  const sharing = useBotSharing(bot);
  const isolated = useIsolatedState(bot, ISOLATED_WORDS);
  const connected = hasConnection(bot);

  return (
    <div className="bot-settings" data-page="setup">
      <Intro about={bot.roleDescription} bot={bot} full title={bot.title} />
      <h3 className="bot-settings-subhead">Instructions</h3>
      <p className="bot-settings-copy" data-standing="">
        {bot.instructions ?? ""}
      </p>
      {editable ? (
        <LinkRow
          icon={IconPencil}
          link={{ to: "/bots/$agentId/setup", params: at }}
          onFollow={follow}
          sub="Name, title and instructions"
          title="Edit setup"
        />
      ) : (
        <p className="bot-settings-copy">The Bot owner manages its setup.</p>
      )}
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
      <div className="bot-settings-group">
        {connected ? (
          <LinkRow
            icon={IconLink}
            link={{ to: "/bots/$agentId/setup", params: at }}
            onFollow={follow}
            sub={bot.framework ?? setupSummary(bot)}
            title="Connected agent"
          />
        ) : (
          <LinkRow
            icon={IconStack2}
            link={{ to: "/bots/$agentId/setup", params: at }}
            onFollow={follow}
            sub={model.shortSummary}
            title="Default model"
          />
        )}
        {personal ? null : (
          <LinkRow
            icon={IconUserGroup}
            link={{ to: "/bots/$agentId/sharing", params: at }}
            onFollow={follow}
            sub={
              sharing === "everyone"
                ? "Organization"
                : sharing === "people"
                  ? "Shared"
                  : sharing === "private"
                    ? "Private"
                    : undefined
            }
            title="Sharing"
          />
        )}
        {editable && !bot.systemOwned ? (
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
        <LinkRow
          icon={IconDeviceDesktop}
          link={{ to: "/bots/$agentId/computer", params: at }}
          onFollow={follow}
          sub={bot.isolated ? "Isolated" : "Browser and saved logins"}
          title="Computer"
        />
      </div>
    </div>
  );
}
