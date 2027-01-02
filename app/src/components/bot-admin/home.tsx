import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { BotAdminAppRequests } from "@/components/bot-connectors/bot-admin-app-requests";
import { IconChevronRight, IconRobot } from "@/components/icons";
import {
  PageCard,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Card } from "@/components/ui/card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type AgentProfile, botsByIdQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { administers } from "@/lib/bot-admin/access";
import {
  type BotAdminBotSummary,
  type BotAdminSummary,
  botAdminSummaryQueryOptions,
} from "@/lib/bot-admin/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { organizationBotUsageQueryOptions } from "@/lib/bot-usage/queries";
import { conversationsWords, spendWords } from "@/lib/bot-usage/words";
import { useRedesign } from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";
import { useCurrentOrganizationInWords } from "@/lib/organizations/queries";
import { BotAdminSidebar, useBotAdminNavigation } from "./bot-admin-sidebar";
import { BotStatus, botStatusWord } from "./bot-status";
import { BotAdminHomeStats } from "./home-stats";
import { Participants } from "./participants";

/** The window Bot Admin home counts over, as the prototype and the leaders' usage pages open at. */
const DAYS = 30;

/**
 * Bot Admin home: every Bot the person looks after, how much each was used over the last 30 days
 * against the 30 before, who each is shared with, and whether it is in use. One table to scan, as
 * Claude Enterprise lists its projects and ChatGPT Enterprise its GPTs, each opening the Bot.
 *
 * WIDER THAN PROSE, ON PURPOSE (the layout skill's table deviation): five columns and a row of
 * figures wrap at 768px, and the full pane stretches a list of a dozen Bots across a wide window.
 * The wide column (896px) holds both.
 *
 * SPEND IS THE ORGANIZATION'S ADMINS'. The prototype has a Spend figure and column. Only an
 * organization admin is answered the organization's Bot usage (`organizationBotUsageQueryOptions`),
 * so for them the figures are its tiles (`BotAdminHomeStats`, with estimated spend) and the table has
 * a Spend column from the same read; anybody else who looks after Bots sees the figures they may see.
 *
 * Then the app requests waiting on the Bots the reader looks after (`BotAdminAppRequests`), before
 * the table: what needs them comes first.
 */
export function BotAdminHome() {
  const organization = useCurrentOrganizationInWords();
  const { onPickBot, onNewBot } = useBotAdminNavigation();
  const summary = useQuery(botAdminSummaryQueryOptions(DAYS));
  const admin = isOrganizationAdmin(
    useQuery(currentUserQueryOptions()).data?.role,
  );
  const redesign = useRedesign();
  const tree = <BotAdminSidebar onNewBot={onNewBot} onPickBot={onPickBot} />;
  return (
    <PageShell
      // In the new design an admin opened it from Admin settings' Bots row, and goes back there.
      backButton={
        redesign && admin
          ? { label: "Admin settings", linkProps: { to: "/admin" } }
          : undefined
      }
      description={`Every Bot in ${organization ?? "your organization"}. Pick a Bot to manage it, or open a folder to organize your Bots.`}
      title="Bot admin"
      // Today's table needs the wide column; the new design's rows keep Admin settings' measure.
      width={redesign ? undefined : "wide"}
    >
      {summary.isPending ? null : summary.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(summary.error, "Couldn't load your Bots' figures.")}
        </p>
      ) : (
        <>
          {admin ? (
            <PageSection title="Usage">
              <div className="mt-2">
                <BotAdminHomeStats days={DAYS} />
              </div>
            </PageSection>
          ) : (
            <Figures summary={summary.data} />
          )}
          <BotAdminAppRequests />
          <BotsTable admin={admin} summary={summary.data} />
        </>
      )}
      {redesign ? (
        /*
         * The new design's rows, no card. Anybody else has the tree in the frame's second column,
         * which a phone doesn't draw: there it is here, as an admin's is.
         */
        <PageSection
          className={admin ? undefined : "hidden phone:block"}
          id="folders"
          title="Folders"
        >
          {tree}
        </PageSection>
      ) : admin ? (
        <PageSection title="Folders">
          <PageCard className="p-0">{tree}</PageCard>
        </PageSection>
      ) : null}
    </PageShell>
  );
}

/** Each figure, its value large and a line under it comparing it. */
function Figures({ summary }: { summary: BotAdminSummary }) {
  const { totals, days } = summary;
  const figures = [
    {
      label: "Bots",
      value: totals.bots,
      note: `${totals.activeBots} active`,
    },
    {
      label: "Conversations",
      value: totals.conversations,
      note: changeNote(
        totals.conversations,
        totals.previousConversations,
        days,
      ),
    },
    {
      label: "People using Bots",
      value: totals.people,
      note: `of ${totals.members} in the organization`,
    },
  ];
  return (
    <PageSection title={`Last ${days} days`}>
      <dl
        className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3"
        data-bot-admin-figures=""
      >
        {figures.map((figure) => (
          <Card
            className="flex flex-col gap-1 p-4"
            data-bot-admin-figure=""
            key={figure.label}
          >
            <dt className="text-muted-foreground text-sm">{figure.label}</dt>
            <dd className="font-semibold text-2xl tabular-nums">
              {figure.value.toLocaleString()}
            </dd>
            <dd className="text-muted-foreground text-xs">{figure.note}</dd>
          </Card>
        ))}
      </dl>
    </PageSection>
  );
}

const PERCENT = new Intl.NumberFormat(undefined, {
  style: "percent",
  signDisplay: "exceptZero",
  maximumFractionDigits: 0,
});

/** How a count compares with the same window before it: "+14% vs the 30 days before". */
export function changeNote(
  current: number,
  previous: number,
  days: number,
): string {
  if (previous === 0)
    return current === 0
      ? `Same as the ${days} days before`
      : `None in the ${days} days before`;
  return `${PERCENT.format((current - previous) / previous)} vs the ${days} days before`;
}

/**
 * Every Bot, most used first. A Bot's name, orb and what it does come from the Bots list, read for
 * the ids the summary names: an admin's in the organization's scope, so somebody else's private
 * Bot is named but not opened (`administers`).
 */
function BotsTable({
  summary,
  admin,
}: {
  summary: BotAdminSummary;
  /** An organization admin: the Bots in the organization's scope, and each one's spend. */
  admin: boolean;
}) {
  const ids = summary.bots.map((bot) => bot.botId);
  const profiles = useQuery(
    botsByIdQueryOptions(ids, admin ? "organization" : "caller"),
  );
  const byId = new Map(profiles.data?.map((bot) => [bot.id, bot]));
  // The same read as the figures above (one request), for each Bot's estimated spend.
  const offered = useBotAdmin();
  const usage = useQuery({
    ...organizationBotUsageQueryOptions(DAYS),
    enabled: admin && offered,
  });
  const redesign = useRedesign();
  const spendOf = admin
    ? (botId: string): string => {
        if (!usage.data) return "";
        const row = usage.data.byBot.find((one) => one.botId === botId);
        // A Bot that ran only on models with no known price is "Not priced", never $0.00.
        return spendWords(row?.estimatedUsd ?? 0, row?.unpricedRequests);
      }
    : undefined;

  if (summary.bots.length === 0)
    return (
      <PageSection count={0} title="Bots">
        <PageEmpty icon={IconRobot} title="No Bots yet">
          The Bots you look after are listed here, with how much each is used.
        </PageEmpty>
      </PageSection>
    );

  const failed = profiles.error ? (
    <p className="mt-2 text-destructive text-sm" role="alert">
      {loadFailure(profiles.error, "Couldn't load these Bots' names.")}
    </p>
  ) : null;

  /*
   * The new design has no tables in Settings: each Bot is a row, as Admin settings' rows and the
   * Bot settings rows are (scenes "admin" and "bot-settings"). Its orb, name and what it does, then
   * who it is shared with, its state, its conversations and, for an admin, its spend, stacked under
   * the name so a narrow column keeps every one.
   */
  if (redesign)
    return (
      <PageSection count={summary.bots.length} title="Bots">
        {failed}
        <PageRows>
          {summary.bots.map((bot, index) => (
            <Fragment key={bot.botId}>
              {index > 0 ? <Separator /> : null}
              <BotItem
                bot={bot}
                profile={byId.get(bot.botId)}
                spend={spendOf?.(bot.botId)}
              />
            </Fragment>
          ))}
        </PageRows>
      </PageSection>
    );

  return (
    <PageSection count={summary.bots.length} title="Bots">
      {profiles.error ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {loadFailure(profiles.error, "Couldn't load these Bots' names.")}
        </p>
      ) : null}
      <Table containerClassName="mt-2">
        <TableHeader>
          <TableRow>
            <TableHead className="w-1/2">Bot</TableHead>
            <TableHead>Participants</TableHead>
            <TableHead className="text-right">Conversations</TableHead>
            {spendOf ? (
              <TableHead className="text-right">Spend</TableHead>
            ) : null}
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {summary.bots.map((bot) => (
            <BotRow
              bot={bot}
              key={bot.botId}
              profile={byId.get(bot.botId)}
              spend={spendOf?.(bot.botId)}
            />
          ))}
        </TableBody>
      </Table>
    </PageSection>
  );
}

/**
 * A Bot in the new design's list: a row that opens the Bot where the reader looks after it, and
 * only says it where they don't (somebody else's private Bot is named, never opened).
 */
function BotItem({
  bot,
  profile,
  spend,
}: {
  bot: BotAdminBotSummary;
  profile: AgentProfile | undefined;
  spend: string | undefined;
}) {
  const name = profile?.name ?? "";
  const opens = profile !== undefined && administers(profile);
  const body = (
    <>
      <ItemMedia>
        <AbstractAvatar
          finish={profile?.finish}
          name={name || bot.botId}
          seed={profile?.avatarSeed ?? null}
          size={28}
        />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full">
          <span className="min-w-0 truncate">{name}</span>
        </ItemTitle>
        <ItemDescription className="line-clamp-2">
          {profile?.withheld
            ? "Private to its owner"
            : (profile?.roleDescription ?? "")}
        </ItemDescription>
        <span className="bot-admin-row-meta" data-slot="bot-meta">
          <Participants participants={bot.participants} />
          <span className="bot-admin-row-facts">
            <span data-cell="status">{botStatusWord(bot.status)}</span>
            <span data-cell="conversations">
              {conversationsWords(bot.conversations)}
            </span>
            {spend ? <span data-cell="spend">{spend}</span> : null}
          </span>
        </span>
      </ItemContent>
      {opens ? <IconChevronRight className="icon-chevron-right" /> : null}
    </>
  );
  return opens ? (
    <Item
      data-bot={bot.botId}
      render={<Link params={{ botId: bot.botId }} to="/bot-admin/$botId" />}
      size="sm"
    >
      {body}
    </Item>
  ) : (
    <Item data-bot={bot.botId} size="sm">
      {body}
    </Item>
  );
}

function BotRow({
  bot,
  profile,
  spend,
}: {
  bot: BotAdminBotSummary;
  profile: AgentProfile | undefined;
  /** Its estimated spend in the days counted, for an organization admin; no cell for anyone else. */
  spend: string | undefined;
}) {
  const name = profile?.name ?? "";
  const identity = (
    <>
      <AbstractAvatar
        finish={profile?.finish}
        name={name || bot.botId}
        seed={profile?.avatarSeed ?? null}
        size={28}
      />
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-medium">{name}</span>
        <span className="truncate text-muted-foreground text-xs">
          {profile?.withheld
            ? "Private to its owner"
            : (profile?.roleDescription ?? "")}
        </span>
      </span>
    </>
  );
  return (
    <TableRow>
      <TableCell className="max-w-0 align-middle">
        {profile && administers(profile) ? (
          <Link
            className="flex min-w-0 items-center gap-3 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            params={{ botId: bot.botId }}
            to="/bot-admin/$botId"
          >
            {identity}
          </Link>
        ) : (
          <span className="flex min-w-0 items-center gap-3">{identity}</span>
        )}
      </TableCell>
      <TableCell className="align-middle">
        <Participants participants={bot.participants} />
      </TableCell>
      <TableCell className="text-right align-middle tabular-nums">
        {bot.conversations.toLocaleString()}
      </TableCell>
      {spend === undefined ? null : (
        <TableCell
          className="text-right align-middle tabular-nums"
          data-cell="spend"
        >
          {spend}
        </TableCell>
      )}
      <TableCell className="align-middle">
        <BotStatus status={bot.status} />
      </TableCell>
    </TableRow>
  );
}
