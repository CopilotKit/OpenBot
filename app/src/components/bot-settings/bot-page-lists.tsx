import { formatDateTime } from "@openbot/shared/time-text";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { ArtifactsList } from "@/components/artifacts/panel/artifacts-panel";
import { useSharingAudience } from "@/components/bot-admin/sharing/bot-admin-sharing-section";
import {
  CARD_SUMMARY,
  EVERYONE_LEVELS,
  EVERYONE_WITH_ACCESS,
  LEVELS,
  ONLY_SOME,
  PERSON_LEVELS,
  SHARE_CONVERSATIONS,
} from "@/components/bot-admin/sharing/words";
import { ConversationStateLine } from "@/components/channels/conversation-state";
import {
  IconArchive,
  IconBuilding,
  IconCheck,
  IconClock,
  IconHistory,
  IconLink,
  IconMemory,
  IconPlus,
  IconSquareLock,
  IconStickyNote,
  IconUsers,
  IconX,
} from "@/components/icons";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
import { PeopleTypeahead } from "@/components/teams/people-typeahead";
import { noTeamsAtAll, TeamChecklist } from "@/components/teams/team-checklist";
import { useTeamSearch } from "@/components/teams/use-teams";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { botChange } from "@/lib/agents/form";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import type { AgentProfile } from "@/lib/agents/queries";
import { useBotSharing } from "@/lib/agents/sharing";
import { useSeesAudit } from "@/lib/bot-admin/access";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import { botAuditLogQueryOptions } from "@/lib/bot-audit/queries";
import { actorWords, entryWords, whenWords } from "@/lib/bot-audit/words";
import {
  type BotSharingInput,
  setBotSharingPrincipalMutationOptions,
  updateBotSharingMutationOptions,
} from "@/lib/bot-sharing/mutations";
import {
  type BotSharingState,
  botSharingQueryOptions,
  type ConversationLevel,
  conversationLevelFor,
  levelOf,
} from "@/lib/bot-sharing/queries";
import { sidebarTitle } from "@/lib/channels/label";
import { botConversationsInfiniteQueryOptions } from "@/lib/channels/queries";
import { hasUnseenActivity } from "@/lib/channels/unread";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { failureSaid } from "@/lib/load-failure";
import {
  botOwnFacts,
  createMemoryMutationOptions,
  memoriesQueryOptions,
} from "@/lib/memory";
import { useOrganizationAudience } from "@/lib/organizations/queries";
import { ONLY_ON_THIS_COMPUTER, useOutsideLink } from "@/lib/public-address";
import {
  publishTeamBotMutationOptions,
  type TeamBot,
  teamBotLink,
  teamBotsQueryOptions,
  unpublishTeamBotMutationOptions,
} from "@/lib/team-bots";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";
import type { BotPageScreen } from "./bot-pages";
import {
  ButtonRow,
  type Glyph,
  LinkRow,
  type RowChoice,
  SelectRow,
  SwitchRow,
  useFollow,
} from "./rows";

/*
 * THE NEW DESIGN'S OWN PAGES OF BOT SETTINGS, where its page is more than today's section of the Bot's
 * page: Sharing's three choices and its People and teams, Activity's conversations, Memory's facts and
 * Add fact, and the Bot's artifacts. Each reads and writes what today's screens do (the Bot, its
 * publication, the person's memory, their conversations and artifacts); nothing here is sample data.
 */

/** Go to another page of the panel, or back to the page before. */
type Open = (screen: BotPageScreen) => void;

/* ---------------------------------------------------------------------------------------------- */
/* Sharing                                                                                          */
/* ---------------------------------------------------------------------------------------------- */

/** "Everyone in Acme", or "Everyone in the organization" where its name isn't known. */
function everyoneWords(organizationName: string | undefined): string {
  return `Everyone in ${organizationName?.trim() || "the organization"}`;
}

/** One of several choices, with its tick where a chevron would be while it is the one chosen. */
function ChoiceRow({
  icon: Icon,
  title,
  sub,
  chosen,
  disabled,
  onChoose,
}: {
  icon: Glyph;
  title: string;
  sub: string;
  chosen: boolean;
  disabled?: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      aria-pressed={chosen}
      className="bot-settings-row"
      data-choice=""
      disabled={disabled}
      onClick={onChoose}
      type="button"
    >
      <Icon aria-hidden className="bot-settings-glyph" />
      <span className="bot-settings-text">
        <b>{title}</b>
        <em>{sub}</em>
      </span>
      <IconCheck aria-hidden className="bot-settings-chevron" />
    </button>
  );
}

/**
 * Who can use the Bot, as the design offers it: only its owner, the people and teams it is published
 * to, or everyone in the organization. "Only you" makes it private and takes back its publication;
 * "Everyone" makes it public; People and teams opens the page that publishes it (`GrantsPage`).
 * Publishing is its owner's alone, as today's Sharing page has it. Whoever can't change it reads who
 * manages it. An isolated Bot says first that the people who use it share its computer.
 */
export function SharingChoices({
  bot,
  open,
}: {
  bot: AgentProfile;
  open: Open;
}) {
  const sharing = useBotSharing(bot);
  const audience = useOrganizationAudience();
  const published = useQuery(teamBotsQueryOptions()).data?.find(
    (one) => one.botId === bot.id,
  );
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const unpublish = useMutation(unpublishTeamBotMutationOptions(queryClient));
  const busy = update.isPending || unpublish.isPending;
  const refused = update.error ?? unpublish.error;

  const keepPrivate = async () => {
    update.reset();
    unpublish.reset();
    try {
      if (bot.visibility === "public")
        await update.mutateAsync({
          agentId: bot.id,
          input: botChange({ visibility: "private" }),
        });
      if (bot.mine && published) await unpublish.mutateAsync(bot.id);
    } catch {
      // Said under the choices from the mutation that refused (`refused`).
    }
  };
  const openToEveryone = () => {
    update.reset();
    unpublish.reset();
    if (bot.visibility !== "public")
      update.mutate({
        agentId: bot.id,
        input: botChange({ visibility: "public" }),
      });
  };

  return (
    <>
      {bot.isolationActive ? (
        <p className="bot-settings-copy">
          People who use this Bot share its computer, including files and
          sign-ins.
        </p>
      ) : null}
      {bot.canManage ? (
        <fieldset
          aria-label="Who can use this Bot"
          className="bot-settings-choices"
        >
          <ChoiceRow
            chosen={sharing === "private"}
            disabled={busy || sharing === null}
            icon={IconSquareLock}
            onChoose={() => void keepPrivate()}
            sub="Keep this Bot private."
            title={bot.mine ? "Only you" : "Only the owner"}
          />
          {bot.mine ? (
            <ButtonRow
              icon={IconUsers}
              onClick={() => open("grants")}
              sub={publicationWords(published, bot.visibility, audience)}
              title="People and teams"
            />
          ) : null}
          <ChoiceRow
            chosen={sharing === "everyone"}
            disabled={busy || sharing === null}
            icon={IconBuilding}
            onChoose={openToEveryone}
            sub="Allow everyone in this organization to use the Bot."
            title={everyoneWords(audience.organizationName)}
          />
        </fieldset>
      ) : (
        <p className="bot-settings-copy">
          This Bot is shared with you. Its owner manages access.
        </p>
      )}
      {/* Whoever reads it published gets its link, as today's Published section gives it. */}
      {published ? <CopyLinkRow botId={bot.id} /> : null}
      {refused ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(refused)}
        </p>
      ) : null}
      <p className="bot-settings-copy">
        Your private conversations stay private.
      </p>
    </>
  );
}

/**
 * What People and teams says under its name, as today's Published and Audience rows said it: who it
 * is published to, that other people can't see it until it has a real name and a description, or,
 * on a public Bot not yet published, that publishing it gives a link to share.
 */
function publicationWords(
  published: TeamBot | undefined,
  visibility: AgentProfile["visibility"],
  audience: { organizationName?: string },
): string {
  if (!published)
    return visibility === "public"
      ? "It's public already. Publish it to get a link to share."
      : "Choose who can use this Bot.";
  if (!published.visibleToTeam)
    return "Other people can't see it until it has a real name and a description.";
  return published.audience === "team"
    ? everyoneWords(audience.organizationName)
    : grantedTo(published);
}

/**
 * The published Bot's link, which opens a private conversation with it, copied with one press: today's
 * Published section's Link row, as a row of the panel.
 */
function CopyLinkRow({ botId }: { botId: string }) {
  const link = useOutsideLink(teamBotLink(botId, null));
  const [copied, setCopied] = useState(false);
  return (
    <ButtonRow
      chevron={false}
      icon={IconLink}
      onClick={() =>
        void navigator.clipboard
          .writeText(link.href)
          .then(() => setCopied(true))
      }
      sub={
        link.onlyHere
          ? `Opens a private conversation with it. ${ONLY_ON_THIS_COMPUTER}`
          : "Opens a private conversation with it."
      }
      title={copied ? "Copied" : "Copy link"}
    />
  );
}

/**
 * Sharing's value on Bot settings and Setup, as the design words it: "Organization", who it is
 * published to counted ("1 person, 2 teams"), or "Private"; "Shared" where the count isn't the
 * person's to read; "" until it is known.
 */
export function useSharingWords(bot: AgentProfile): string {
  const sharing = useBotSharing(bot);
  const published = useQuery({
    ...teamBotsQueryOptions(),
    enabled: bot.mine && sharing === "people",
  }).data?.find((one) => one.botId === bot.id);
  if (sharing === "everyone") return "Organization";
  if (sharing === "private") return "Private";
  if (sharing === "people")
    return published?.audience === "people"
      ? grantedTo(published, "Shared")
      : "Shared";
  return "";
}

/**
 * Share conversations, as Bot Admin's card has it today, in the panel's rows: the switch, and while
 * on, who can see the Bot's conversations (everyone with access at Read or Read & reply, or only
 * some, each at their own level). The same reads and writes as the card (getBotSharing,
 * updateBotSharing, setBotSharingPrincipal); shown where Bot Admin is offered and the server answers
 * the Bot's sharing to this person (its owner, a Bot admin of it, or an admin). Share learning stays
 * off this page.
 */
export function ConversationSharing({ bot }: { bot: AgentProfile }) {
  const botAdmin = useBotAdmin();
  const sharing = useQuery({
    ...botSharingQueryOptions(bot.id),
    enabled: botAdmin,
  }).data;
  if (!botAdmin || !sharing) return null;
  return <ConversationSharingRows bot={bot} sharing={sharing} />;
}

/** Who can see the Bot's conversations, as the menu offers it. */
const WHO_SEES: readonly RowChoice<"everyone" | "some">[] = [
  { value: "everyone", label: EVERYONE_WITH_ACCESS },
  { value: "some", label: ONLY_SOME },
];

/** What everyone with access can do in its conversations: read, or read and reply. */
const EVERYONE_LEVEL_CHOICES: readonly RowChoice<"read" | "read_reply">[] =
  EVERYONE_LEVELS.flatMap((level) =>
    level === "read" || level === "read_reply"
      ? [{ value: level, label: LEVELS[level].label }]
      : [],
  );

/** What one person or team can do in its conversations, No access to Read & reply. */
const PERSON_LEVEL_CHOICES: readonly RowChoice<ConversationLevel>[] =
  PERSON_LEVELS.map((level) => ({ value: level, label: LEVELS[level].label }));

function ConversationSharingRows({
  bot,
  sharing,
}: {
  bot: AgentProfile;
  sharing: BotSharingState;
}) {
  const audience = useSharingAudience(bot, sharing);
  const update = useMutation(updateBotSharingMutationOptions(queryClient));
  const setFor = useMutation(
    setBotSharingPrincipalMutationOptions(queryClient),
  );
  const pending = update.isPending || setFor.isPending;
  const failure = update.error ?? setFor.error;
  const change = (next: BotSharingInput) => {
    update.reset();
    setFor.reset();
    update.mutate({ botId: bot.id, change: next });
  };
  const mode = sharing.conversationAudience === "some" ? "some" : "everyone";
  return (
    <div className="bot-settings-group" data-conversation-sharing="">
      <SwitchRow
        disabled={pending}
        on={sharing.shareConversations}
        onChange={(on) => change({ shareConversations: on })}
        sub={CARD_SUMMARY.conversations}
        title={SHARE_CONVERSATIONS}
      />
      {sharing.shareConversations ? (
        <>
          <SelectRow
            choices={WHO_SEES}
            disabled={pending}
            label="Who can see conversations"
            onChange={(next) => change({ conversationAudience: next })}
            value={mode}
          />
          {mode === "everyone" ? (
            <SelectRow
              choices={EVERYONE_LEVEL_CHOICES}
              disabled={pending}
              label="They can"
              name="Level for everyone with access"
              onChange={(next) => change({ defaultConversationLevel: next })}
              value={
                EVERYONE_LEVEL_CHOICES.find(
                  (choice) =>
                    choice.value === levelOf(sharing.defaultConversationLevel),
                )?.value ?? null
              }
            />
          ) : audience.length === 0 ? (
            <p className="bot-settings-copy">
              This Bot isn’t shared with anyone yet.
            </p>
          ) : (
            audience.map((member) => (
              <SelectRow
                choices={PERSON_LEVEL_CHOICES}
                disabled={pending}
                key={`${member.principal.type}:${member.principal.id}`}
                label={member.name}
                name={`Conversations for ${member.name}`}
                onChange={(next) => {
                  update.reset();
                  setFor.reset();
                  setFor.mutate({
                    botId: bot.id,
                    principal: member.principal,
                    change: { conversationLevel: next },
                  });
                }}
                value={conversationLevelFor(sharing, member.principal)}
              />
            ))
          )}
        </>
      ) : null}
      {failure ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(failure)}
        </p>
      ) : null}
    </div>
  );
}

/** Who a Bot published to people and teams reaches, counted. */
function grantedTo(
  published: TeamBot,
  nobody = "Choose who can use this Bot.",
): string {
  const people = published.people?.length ?? 0;
  const teams = published.teams?.length ?? 0;
  const groups = published.groups?.length ?? 0;
  const parts = [
    people ? `${people} ${people === 1 ? "person" : "people"}` : "",
    teams ? `${teams} ${teams === 1 ? "team" : "teams"}` : "",
    groups ? `${groups} ${groups === 1 ? "group" : "groups"}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : nobody;
}

/**
 * People and teams: who the Bot is published to, chosen in the page and saved with Save, as today's
 * Audience offers it. To the whole organization publishes it with its link and changes nobody's
 * access. To people and teams, everyone else loses access, so a public Bot is made private with it;
 * nobody chosen takes the publication back. Directory groups it was published to before there were
 * teams stay as they are.
 */
export function GrantsPage({
  bot,
  back,
}: {
  bot: AgentProfile;
  back: () => void;
}) {
  const list = useQuery(teamBotsQueryOptions());
  if (list.isPending)
    return (
      <NotReadYet
        className="bot-settings-refused"
        loading="Loading who this Bot is published to"
        read={list}
        rows={3}
        said="Couldn't load who this Bot is published to. Try again in a moment."
      />
    );
  if (list.error)
    return (
      <p className="bot-settings-refused" role="alert">
        {failureSaid(list.error)}
      </p>
    );
  return (
    <GrantsForm
      back={back}
      bot={bot}
      current={list.data.find((one) => one.botId === bot.id)}
    />
  );
}

function GrantsForm({
  bot,
  current,
  back,
}: {
  bot: AgentProfile;
  current: TeamBot | undefined;
  back: () => void;
}) {
  const id = useId();
  const audience = useOrganizationAudience();
  // Who it is published to, as today's Audience offers it: the whole organization (with its link),
  // or the people and teams chosen here.
  const [to, setTo] = useState<"team" | "people">(
    current?.audience ?? "people",
  );
  const search = useTeamSearch({ enabled: to === "people" });
  const named = current?.audience === "people";
  const [emails, setEmails] = useState<readonly string[]>(() =>
    named ? (current?.people ?? []) : [],
  );
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set(named ? (current?.teams ?? []) : []),
  );
  const groups = named ? (current?.groups ?? []) : [];
  const chosenEmails = new Set(emails.map((email) => email.toLowerCase()));
  const publish = useMutation(publishTeamBotMutationOptions(queryClient));
  const unpublish = useMutation(unpublishTeamBotMutationOptions(queryClient));
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const busy = publish.isPending || unpublish.isPending || update.isPending;
  const refused = publish.error ?? unpublish.error ?? update.error;
  const toggle = (teamId: string) =>
    setChosen((now) => {
      const next = new Set(now);
      if (!next.delete(teamId)) next.add(teamId);
      return next;
    });

  const save = async () => {
    publish.reset();
    unpublish.reset();
    update.reset();
    try {
      if (to === "team") {
        // The whole organization: published with its link, and nobody loses access.
        await publish.mutateAsync({
          botId: bot.id,
          audience: "team",
          emails: [],
          groups: [],
          teams: [],
        });
        back();
        return;
      }
      if (emails.length === 0 && chosen.size === 0 && groups.length === 0) {
        if (current) await unpublish.mutateAsync(bot.id);
      } else
        await publish.mutateAsync({
          botId: bot.id,
          audience: "people",
          emails: [...emails],
          groups: [...groups],
          teams: [...chosen],
        });
      if (bot.visibility === "public")
        await update.mutateAsync({
          agentId: bot.id,
          input: botChange({ visibility: "private" }),
        });
      back();
    } catch {
      // Said under the form from the mutation that refused (`refused`).
    }
  };

  return (
    <form
      className="bot-settings-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <SelectRow
        choices={[
          { value: "people", label: "Specific people or teams" },
          { value: "team", label: everyoneWords(audience.organizationName) },
        ]}
        label="Published to"
        onChange={setTo}
        value={to}
      />
      {to === "team" ? (
        <p className="bot-settings-copy">
          Everyone in {audience.organizationName?.trim() || "the organization"}{" "}
          can use it, with a link to share.
        </p>
      ) : (
        <>
          <p className="bot-settings-copy">
            Choose people or teams in{" "}
            {audience.organizationName?.trim() || "the organization"}. Everyone
            else loses access.
          </p>
          {noTeamsAtAll(search) && chosen.size === 0 ? null : (
            <TeamChecklist
              chosen={[...chosen]}
              label="Teams"
              listGone
              onToggle={toggle}
              search={search}
              variant="compact"
            />
          )}
          <fieldset
            aria-labelledby={`${id}-people`}
            className="bot-settings-people"
          >
            <p className="bot-settings-label" id={`${id}-people`}>
              People
            </p>
            {emails.length > 0 ? (
              <ul aria-label="People who can use this Bot">
                {emails.map((email) => (
                  <li key={email}>
                    <span>{email}</span>
                    <Button
                      aria-label={`Remove ${email}`}
                      onClick={() =>
                        setEmails((now) => now.filter((one) => one !== email))
                      }
                      size="icon-xs"
                      type="button"
                      variant="ghost"
                    >
                      <IconX />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <PeopleTypeahead
              autoFocus={false}
              label="People who can use this Bot"
              name="People"
              onChoose={(person) => setEmails((now) => [...now, person.email])}
              unavailable={(person) =>
                chosenEmails.has(person.email.toLowerCase())
                  ? "Chosen"
                  : person.email.trim()
                    ? null
                    : "Hasn't signed in yet"
              }
            />
          </fieldset>
          {groups.length > 0 ? (
            <p className="bot-settings-copy">
              It stays published to {groups.join(", ")}.
            </p>
          ) : null}
        </>
      )}
      <SharedAppNotice botId={bot.id} reason="publish" />
      {refused ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(refused)}
        </p>
      ) : null}
      <div className="bot-settings-actions">
        <Button onClick={back} size="sm" type="button" variant="outline">
          Cancel
        </Button>
        <Button disabled={busy} size="sm" type="submit">
          Save
        </Button>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------------------------------------- */
/* Activity: the Bot's conversations                                                                */
/* ---------------------------------------------------------------------------------------------- */

/** How many of the Bot's conversations a page of Activity reads. */
const CONVERSATION_PAGE = 20;

/** When, on a row's second line: the time for today, the date before it. */
function when(at: string): string {
  const moment = Date.parse(at);
  if (Number.isNaN(moment)) return "";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return formatDateTime(
    moment,
    moment >= today.getTime()
      ? { hour: "numeric", minute: "2-digit" }
      : { day: "numeric", month: "short" },
  );
}

/**
 * The Bot's conversations, the most recently used first, each opening the conversation: the
 * design's Conversations section of Activity, read from the server (`botId`), a page at a time.
 * Each row's line is where it stands, then when ("Needs input · 10:42 AM"), as the design draws it:
 * the server's state (listConversations `state`), or how the person answered its newest approval
 * (`decision`, "Approved · 10:18 AM"), in the words every app shares (ConversationStateLine), never
 * worked out here.
 *
 * An archived conversation keeps its mark as the design marks one among others (its search): the
 * archive glyph for the clock, and "Archived · " leading its line. One with something the person
 * hasn't seen keeps its mark as the design's lists do: the unread dot at the row's end, in the Bot's
 * colour.
 */
export function BotConversations({ bot }: { bot: AgentProfile }) {
  const follow = useFollow();
  // ONE SET FOR THE SIDEBAR, ITS SEARCH AND ACTIVITY: the sidebar's, where the server lists it.
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const read = useInfiniteQuery({
    ...botConversationsInfiniteQueryOptions(
      bot.id,
      CONVERSATION_PAGE,
      capabilities.data?.subthreadSearch === true,
    ),
    // Which list to read is the server's word: asked once it has said.
    enabled: capabilities.data !== undefined || capabilities.isError,
  });
  if (read.isPending)
    return (
      <NotReadYet
        className="bot-settings-refused"
        loading="Loading this Bot's conversations"
        read={read}
        rows={3}
        said="Couldn't load this Bot's conversations. Try again in a moment."
      />
    );
  if (read.error)
    return (
      <p className="bot-settings-refused" role="alert">
        {failureSaid(read.error)}
      </p>
    );
  const recent = [...read.data].sort(
    (a, b) =>
      Date.parse(b.lastMessageAt ?? b.createdAt) -
      Date.parse(a.lastMessageAt ?? a.createdAt),
  );
  if (recent.length === 0)
    return (
      <p className="bot-settings-copy" data-empty="">
        Activity will appear after your first message.
      </p>
    );
  return (
    <section
      aria-labelledby={`${bot.id}-conversations`}
      data-conversations=""
      {...finishAttributes(bot.avatarSeed, bot.finish)}
    >
      <h3 className="bot-settings-subhead" id={`${bot.id}-conversations`}>
        Conversations
      </h3>
      {recent.map((channel) => {
        const archived = Boolean(channel.archivedAt);
        return (
          <LinkRow
            icon={archived ? IconArchive : IconClock}
            key={channel.id}
            link={{
              to: "/channel/$channelId",
              params: { channelId: channel.id },
            }}
            mark={
              hasUnseenActivity(channel) ? (
                <span
                  aria-label="Unread"
                  className="bot-settings-unread bg-bot"
                  data-unread=""
                  role="img"
                />
              ) : null
            }
            onFollow={follow}
            sub={
              <>
                {archived ? <span data-archived="">Archived · </span> : null}
                <ConversationStateLine
                  decision={channel.decision}
                  state={channel.state}
                  when={
                    when(channel.lastMessageAt ?? channel.createdAt) || null
                  }
                />
              </>
            }
            title={sidebarTitle(channel, bot.name)}
          />
        );
      })}
      {read.hasNextPage ? (
        <ButtonRow
          chevron={false}
          disabled={read.isFetchingNextPage}
          icon={IconPlus}
          onClick={() => void read.fetchNextPage()}
          title="Show more"
        />
      ) : null}
    </section>
  );
}

/**
 * Activity's Changes: every change made to the Bot (sharing, roles, settings, exports), newest
 * first, from Bot Admin's audit log (`listBotAuditLog`, kind "changes"). Only for whoever may read
 * the log (`seesAudit`: the server's `canSeeAudit`, the organization's admins where Bot Admin is
 * on); anybody else, the Bot's owner included, gets no section at all. Who and what, never what
 * anybody wrote.
 */
export function BotChanges({ bot }: { bot: AgentProfile }) {
  if (!useSeesAudit(bot)) return null;
  return <ChangesSection bot={bot} />;
}

function ChangesSection({ bot }: { bot: AgentProfile }) {
  const viewer = useViewerId();
  const log = useInfiniteQuery(botAuditLogQueryOptions(bot.id, "changes"));
  const entries = log.data?.pages.flatMap((page) => page.entries) ?? [];
  return (
    <section
      aria-labelledby={`${bot.id}-changes`}
      className="bot-settings-group"
      data-changes=""
    >
      <h3 className="bot-settings-subhead" id={`${bot.id}-changes`}>
        Changes
      </h3>
      {log.isPending ? (
        <NotReadYet
          className="bot-settings-refused"
          loading="Loading this Bot's changes"
          read={log}
          rows={3}
          said="Couldn't load this Bot's changes. Try again in a moment."
        />
      ) : log.error && entries.length === 0 ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(log.error)}
        </p>
      ) : entries.length === 0 ? (
        <p className="bot-settings-copy" data-empty="">
          Changes to this Bot show here: sharing, roles, settings and exports.
        </p>
      ) : (
        <ol aria-label="Changes" className="bot-settings-list">
          {entries.map((entry) => (
            <li
              className="bot-settings-row"
              data-entry={entry.eventType}
              key={entry.id}
            >
              <IconHistory aria-hidden className="bot-settings-glyph" />
              <span className="bot-settings-text">
                <b>{`${actorWords(entry, viewer)} ${entryWords(entry)}`}</b>
                <em>
                  <time dateTime={entry.at}>{whenWords(entry.at)}</time>
                </em>
              </span>
            </li>
          ))}
        </ol>
      )}
      {log.hasNextPage ? (
        <ButtonRow
          chevron={false}
          disabled={log.isFetchingNextPage}
          icon={IconPlus}
          onClick={() => void log.fetchNextPage()}
          title="Show more"
        />
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------------------------------------- */
/* Memory: the Bot's facts, and Add fact                                                            */
/* ---------------------------------------------------------------------------------------------- */

/**
 * What this Bot formed about the person, then Add fact; under a rule, the facts every Bot shares.
 * A fact a person writes reaches every Bot (the server keeps no Bot-only fact), so Add fact says so.
 */
export function BotFacts({ bot, open }: { bot: AgentProfile; open: Open }) {
  const follow = useFollow();
  const memories = useQuery(memoriesQueryOptions());
  const own = botOwnFacts(memories.data ?? [], bot.id);
  return (
    <>
      <h3 className="bot-settings-subhead">{bot.name}</h3>
      {memories.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(memories.error)}
        </p>
      ) : (
        own.map((memory) => (
          <LinkRow
            icon={IconStickyNote}
            key={memory.id}
            link={{ to: "/settings/memory" }}
            onFollow={follow}
            title={memory.content}
          />
        ))
      )}
      <ButtonRow
        chevron={false}
        icon={IconPlus}
        onClick={() => open("fact")}
        title="Add fact"
      />
      <div className="bot-settings-group">
        <h3 className="bot-settings-subhead">Every Bot</h3>
        <LinkRow
          icon={IconMemory}
          link={{ to: "/settings/memory" }}
          onFollow={follow}
          title="Manage shared facts"
        />
      </div>
    </>
  );
}

/** The longest fact the page takes, as the design's form does. */
const FACT_MAX = 1500;

/**
 * Add fact, in the panel: one fact, saved for every Bot (the person's memory is shared by their
 * Bots). What is wrong is said under the field, which is marked invalid and described by it, and
 * takes the focus; typing clears it. Saved, it goes back to Memory.
 */
export function AddFactPage({ back }: { back: () => void }) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [content, setContent] = useState("");
  const [problem, setProblem] = useState("");
  const memories = useQuery(memoriesQueryOptions());
  const remember = useMutation(createMemoryMutationOptions(queryClient));
  const said = problem || (remember.error ? failureSaid(remember.error) : "");

  const fail = (words: string) => {
    setProblem(words);
    field.current?.focus();
    field.current?.scrollIntoView({ block: "nearest" });
  };

  return (
    <form
      className="bot-settings-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const fact = content.trim();
        if (!fact) return fail("Write a fact to remember.");
        if (
          memories.data?.some(
            (memory) =>
              memory.content.trim().toLowerCase() === fact.toLowerCase(),
          )
        )
          return fail("This fact is already saved.");
        remember.reset();
        remember.mutate(fact, { onSuccess: back });
      }}
    >
      <label className="bot-settings-label" htmlFor={`${id}-fact`}>
        What should your Bots remember?
      </label>
      <Textarea
        aria-describedby={said ? `${id}-problem` : `${id}-scope`}
        aria-invalid={said ? true : undefined}
        id={`${id}-fact`}
        maxLength={FACT_MAX}
        onChange={(event) => {
          setContent(event.target.value);
          setProblem("");
          remember.reset();
        }}
        ref={field}
        rows={4}
        value={content}
      />
      {said ? (
        <p id={`${id}-problem`} role="alert">
          {said}
        </p>
      ) : (
        <p className="bot-settings-copy" id={`${id}-scope`}>
          Every one of your Bots will remember it.
        </p>
      )}
      <div className="bot-settings-actions">
        <Button onClick={back} size="sm" type="button" variant="outline">
          Cancel
        </Button>
        <Button disabled={remember.isPending} size="sm" type="submit">
          Add fact
        </Button>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------------------------------------- */
/* Artifacts: the Bot's library                                                                     */
/* ---------------------------------------------------------------------------------------------- */

/**
 * The artifacts made in the person's conversations with this Bot, each opening in the panel with Back
 * to here, then All artifacts: the artifacts panel's own list (artifacts-panel.tsx).
 */
export function BotLibrary({ bot }: { bot: AgentProfile }) {
  return <ArtifactsList botId={bot.id} botName={bot.name} />;
}
