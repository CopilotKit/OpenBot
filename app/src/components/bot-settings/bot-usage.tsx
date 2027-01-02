import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  UsageFailure,
  UsageFootnote,
  useModelName,
} from "@/components/bot-admin/usage-parts";
import {
  IconCalendarRepeat,
  IconChartBar,
  IconDownload,
  IconHistory,
  IconPlus,
} from "@/components/icons";
import { DayBars } from "@/components/org-pages/day-bars";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { Segmented } from "@/components/ui/segmented";
import type { AgentProfile } from "@/lib/agents/queries";
import type { BotAuditEntry } from "@/lib/api/generated/model";
import { seesActivity, useSeesAudit } from "@/lib/bot-admin/access";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import { rowWords } from "@/lib/bot-admin/viewer-words";
import {
  type BotAuditKind,
  botAuditLogQueryOptions,
  downloadBotCompliance,
} from "@/lib/bot-audit/queries";
import {
  actorWords,
  entryWords,
  retentionWords,
  whenWords,
} from "@/lib/bot-audit/words";
import {
  botUsageQueryOptions,
  DEFAULT_USAGE_DAYS,
  USAGE_DAYS,
  type UsageDays,
} from "@/lib/bot-usage/queries";
import {
  type BotNumbers,
  botTiles,
  conversationsWords,
  count,
  dayName,
  dayTick,
  periodLabel,
  type Tile,
} from "@/lib/bot-usage/words";
import { loadFailure, loadFailureText } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import type { BotPageScreen } from "./bot-pages";
import { openRunTrace } from "./bot-run-trace";
import { ButtonRow } from "./rows";

/*
 * USAGE, ON A BOT'S ACTIVITY PAGE: Bot Admin's Activity tab, in Bot settings. Under the Bot's
 * conversations, Changes is the Bot's audit log (today's Audit log: changes first, or its
 * conversations, or all of it; a conversation's run opens its Agent trace as a page of the panel;
 * the compliance file), for whoever may read the log (`seesAudit`). Then Usage, a row that opens the
 * Usage page: the last 7, 30 or 90 days, each number beside the days before, conversations a day,
 * and who used it most.
 *
 * Who sees it is today's rule, asked where today asks it: Usage for the Bot's owner, its Bot admins
 * and the organization's admins (`seesActivity`), Changes for the organization's admins
 * (`seesAudit`), both only where Bot Admin is offered (`useBotAdmin`, which the server never answers
 * yes in the personal edition or a single-person OpenBot). The reads are today's (`getBotUsage`,
 * `listBotAuditLog`), so a refusal says the server's own sentence (`UsageFailure`).
 *
 * The leaders put an agent's usage on the agent's own page with a range of 7, 30 or 90 days and each
 * number against the period before (Copilot Studio's agent Analytics,
 * learn.microsoft.com/microsoft-copilot-studio/analytics-overview, read 31 Dec 2026), and keep the
 * audit trail to admins, as an export (ChatGPT Enterprise's Compliance Logs,
 * openai.com/index/new-tools-for-chatgpt-enterprise). Never a word anybody wrote.
 */

type Open = (screen: BotPageScreen) => void;

/** Activity's Changes and Usage, in place of the Changes list alone. */
export function BotUsageGroup({
  bot,
  open,
}: {
  bot: AgentProfile;
  open: Open;
}) {
  const offered = useBotAdmin();
  const audit = useSeesAudit(bot);
  return (
    <>
      {audit ? <AuditChanges bot={bot} /> : null}
      {offered && seesActivity(bot) ? (
        <div className="bot-settings-group" data-usage-group="">
          <ButtonRow
            icon={IconChartBar}
            onClick={() => open("usage")}
            sub="Conversations, people, runs and spend"
            title="Usage"
          />
        </div>
      ) : null}
    </>
  );
}

/* ---------------------------------------------------------------------------------------------- */
/* Changes: the audit log                                                                          */
/* ---------------------------------------------------------------------------------------------- */

const FILTERS = [
  { value: "changes", label: "Changes" },
  { value: "conversations", label: "Conversations" },
  { value: "all", label: "All" },
] as const satisfies readonly { value: BotAuditKind; label: string }[];

function AuditChanges({ bot }: { bot: AgentProfile }) {
  const [kind, setKind] = useState<BotAuditKind>("changes");
  const log = useInfiniteQuery(botAuditLogQueryOptions(bot.id, kind));
  const first = log.data?.pages[0];
  const entries = log.data?.pages.flatMap((page) => page.entries) ?? [];
  const heading = `${bot.id}-changes`;
  return (
    <section
      aria-labelledby={heading}
      className="bot-settings-group"
      data-changes=""
    >
      {/* In the group's rule, its words start where its rows' glyphs do. */}
      <h3 className="bot-settings-subhead mx-0!" id={heading}>
        Changes
      </h3>
      <div className="pb-1.5">
        <Segmented
          label="Show in Changes"
          onValueChange={setKind}
          options={FILTERS}
          value={kind}
        />
      </div>
      {log.isPending ? (
        <NotReadYet
          className="bot-settings-refused"
          loading="Loading this Bot's audit log"
          read={log}
          rows={3}
          said="Couldn't load this Bot's audit log. Try again in a moment."
        />
      ) : log.error && !first ? (
        <div className="px-2.5 py-1">
          <UsageFailure
            error={log.error}
            own="Couldn't load this Bot's audit log. Try again in a moment."
          />
        </div>
      ) : entries.length === 0 ? (
        <p className="bot-settings-copy mx-0!" data-empty="">
          {kind === "changes"
            ? "Changes to this Bot show here: sharing, roles, settings and exports."
            : "Conversations with this Bot show here, with who started them."}
        </p>
      ) : (
        <ol aria-label="Changes" className="bot-settings-list -mx-2.5!">
          {entries.map((entry) => (
            <AuditEntry botId={bot.id} entry={entry} key={entry.id} />
          ))}
        </ol>
      )}
      {log.hasNextPage ? (
        <ButtonRow
          chevron={false}
          disabled={log.isFetchingNextPage}
          icon={IconPlus}
          onClick={() => void log.fetchNextPage()}
          title={`Show all ${count(first?.total ?? entries.length)}${first?.totalIsAtLeast ? "+" : ""}`}
        />
      ) : null}
      {log.error && first ? (
        <p className="bot-settings-refused" role="alert">
          {loadFailure(log.error, "Couldn't load more. Try again.")}
        </p>
      ) : null}
      <ComplianceExport botId={bot.id} />
      {first ? (
        <p className="bot-settings-copy mx-0!" data-slot="retention">
          {`Only visible to super admins. ${retentionWords(
            first.retention.auditDays,
            first.retention.conversationDays,
          )} What anybody wrote is never shown.`}
        </p>
      ) : null}
    </section>
  );
}

/**
 * One entry: who and what, and when. A conversation's run opens its Agent trace, as View trace does
 * in Bot Admin; anything else is read, not pressed.
 */
function AuditEntry({ botId, entry }: { botId: string; entry: BotAuditEntry }) {
  const panel = useSidePanel();
  const who = actorWords(entry, useViewerId());
  const said = `${who} ${entryWords(entry)}`;
  const Glyph =
    entry.actor.type === "routine" ? IconCalendarRepeat : IconHistory;
  const runId = entry.kind === "conversation" ? entry.runId : null;
  const when = <time dateTime={entry.at}>{whenWords(entry.at)}</time>;
  return (
    <li data-entry={entry.eventType} data-kind={entry.kind}>
      {runId ? (
        <button
          aria-label={`View trace: ${said}`}
          className="bot-settings-row"
          onClick={() => openRunTrace(panel, { botId, runId })}
          type="button"
        >
          <Glyph aria-hidden className="bot-settings-glyph" />
          <span className="bot-settings-text">
            <b>{said}</b>
            <em>{when}</em>
          </span>
          <em className="bot-settings-value">View trace</em>
        </button>
      ) : (
        <div className="bot-settings-row">
          <Glyph aria-hidden className="bot-settings-glyph" />
          <span className="bot-settings-text">
            <b>{said}</b>
            <em>{when}</em>
          </span>
        </div>
      )}
    </li>
  );
}

/** Export compliance file: the audit log and what the Bot learned about each person, as a file. */
function ComplianceExport({ botId }: { botId: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await downloadBotCompliance(botId);
    } catch (error) {
      setFailed(
        loadFailureText(
          error,
          "Couldn't export the compliance file. Try again.",
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <ButtonRow
        chevron={false}
        disabled={busy}
        icon={IconDownload}
        onClick={() => void run()}
        sub="The audit log and what the Bot learned about each person. Downloading it is on the audit trail."
        title="Export compliance file"
      />
      {failed ? (
        <p className="bot-settings-refused" role="alert">
          {failed}
        </p>
      ) : null}
    </>
  );
}

/* ---------------------------------------------------------------------------------------------- */
/* The Usage page                                                                                   */
/* ---------------------------------------------------------------------------------------------- */

const DAY_CHOICES = USAGE_DAYS.map((days) => ({
  value: String(days) as `${UsageDays}`,
  label: `${days} days`,
}));

/**
 * How the Bot was used: the period's conversations over a bar a day, then each of today's numbers
 * beside the days before, then who used it most. For whoever Usage is drawn for; anybody else is
 * told who sees it, and the server would refuse them anyway.
 */
export function BotUsagePage({ bot }: { bot: AgentProfile }) {
  const offered = useBotAdmin();
  const [days, setDays] = useState<UsageDays>(DEFAULT_USAGE_DAYS);
  if (!offered || !seesActivity(bot))
    return (
      <p className="bot-settings-copy" data-empty="">
        Its owner, its Bot admins and your organization's admins see how this
        Bot is used.
      </p>
    );
  return <UsageBody botId={bot.id} days={days} onDays={setDays} />;
}

function UsageBody({
  botId,
  days,
  onDays,
}: {
  botId: string;
  days: UsageDays;
  onDays: (days: UsageDays) => void;
}) {
  const usage = useQuery(botUsageQueryOptions(botId, days));
  const data = usage.data;
  const total = data?.conversations.value;
  return (
    <div className="px-2.5 pt-1" data-slot="bot-usage">
      <div className="org-usage-top" data-slot="usage-top">
        <div>
          <strong>
            {total === undefined ? "–" : count(total)}{" "}
            <span>{total === 1 ? "conversation" : "conversations"}</span>
          </strong>
          <span>{periodLabel(days)}</span>
        </div>
        <Segmented
          label="Days"
          onValueChange={(value) => onDays(Number(value) as UsageDays)}
          options={DAY_CHOICES}
          value={String(days) as `${UsageDays}`}
        />
      </div>
      {usage.isPending ? (
        <NotReadYet
          className="pt-3 text-sm"
          loading="Loading how this Bot is used"
          read={usage}
          rows={2}
          said="Couldn't load how this Bot is used. Try again in a moment."
        />
      ) : usage.error ? (
        <div className="pt-3">
          <UsageFailure
            error={usage.error}
            own="Couldn't load how this Bot is used. Try again in a moment."
          />
        </div>
      ) : data &&
        data.conversations.value === 0 &&
        data.runs.value === 0 &&
        data.scheduledRuns.value === 0 ? (
        <p className="bot-settings-copy mx-0!" data-empty="">
          No activity yet. Numbers show here once someone talks to this Bot, or
          a routine or trigger runs it, in these days.
        </p>
      ) : data ? (
        <UsageFigures days={data.days} usage={data} version={data.to} />
      ) : null}
    </div>
  );
}

/** A Bot's numbers, as `getBotUsage` and the `get_bot_usage` tool both answer them. */
type Figures = BotNumbers & {
  perDay: readonly { date: string; conversations: number }[];
  mostActive: readonly {
    personId: string;
    name: string;
    conversations: number;
  }[];
};

/**
 * The period's conversations a bar a day, each number beside the days before, and who used the Bot
 * most: the Usage page's, and the `get_bot_usage` card's in the new design, so both read alike.
 */
export function UsageFigures({
  usage,
  days,
  version,
}: {
  usage: Figures;
  days: number;
  /** What the chart is read afresh for: the period's end. */
  version: string;
}) {
  const modelName = useModelName();
  const viewerId = useViewerId();
  const most = usage.mostActive[0]?.conversations || 1;
  const first = usage.perDay[0];
  return (
    <>
      <DayBars
        bars={usage.perDay.map((day) => ({
          key: day.date,
          label: `${dayName(day.date)} · ${conversationsWords(day.conversations)}`,
          value: day.conversations,
        }))}
        chartLabel="Daily conversations. Use the arrow keys to move between days."
        ends={[first ? dayTick(first.date) : "", "Today"]}
        key={`${days}-${version}`}
      />
      <div className="-mx-2.5" data-slot="usage-numbers">
        {botTiles(usage, days, modelName).map((tile) => (
          <NumberRow key={tile.label} tile={tile} />
        ))}
      </div>
      <h3 className="bot-settings-subhead mx-0!">Most active</h3>
      {usage.mostActive.length > 0 ? (
        <ol aria-label="Most active" data-slot="usage-rows">
          {usage.mostActive.map((person) => (
            <li
              className="org-use-row"
              data-person={person.personId}
              key={person.personId}
            >
              <span aria-hidden className="org-use-mark">
                <PersonAvatar
                  className="size-[22px]"
                  person={{ name: person.name, email: "", image: null }}
                />
              </span>
              <span>
                {rowWords({ id: person.personId, name: person.name }, viewerId)}
              </span>
              <div aria-hidden className="org-tiny-bar">
                <span
                  style={{
                    width: `${(person.conversations / most) * 100}%`,
                    background: "var(--chart-1)",
                  }}
                />
              </div>
              <b>{count(person.conversations)}</b>
              <span className="sr-only">
                {conversationsWords(person.conversations)}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="org-use-none">Nobody talked to it in these days.</p>
      )}
      <div className="pt-4 pb-2">
        <UsageFootnote unpricedRequests={usage.spend.unpricedRequests} />
      </div>
    </>
  );
}

/**
 * One of today's stat cards as a row of the panel: what it counts, what to know and the change
 * against the days before under it, the number at its end. A group named by what it counts, as the
 * card was, so a person (and a test) finds "Runs" by its name.
 */
function NumberRow({ tile }: { tile: Tile }) {
  const lines = [
    ...tile.notes.map((note) => ({
      key: note.words,
      words: note.words,
      failed: note.tone === "failed",
      trend: undefined,
    })),
    ...(tile.change
      ? [
          {
            key: "change",
            words: tile.change.words,
            failed: false,
            trend: tile.change.trend,
          },
        ]
      : []),
  ];
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row named by what it counts, as today's stat card (a Card, role group) is; a fieldset holds form controls, and this holds none.
    <div aria-label={tile.label} className="bot-settings-row" role="group">
      <span className="bot-settings-text">
        <b>{tile.label}</b>
        {lines.length > 0 ? (
          <em>
            {lines.map((line, at) => (
              <span key={line.key}>
                {at > 0 ? " · " : null}
                <span
                  className={line.failed ? "text-destructive" : undefined}
                  data-tile-note={line.trend ? undefined : ""}
                  data-trend={line.trend}
                >
                  {line.words}
                </span>
              </span>
            ))}
          </em>
        ) : null}
      </span>
      <strong
        className="bot-usage-figure flex-none font-[560] tabular-nums"
        data-tile-value=""
      >
        {tile.value}
      </strong>
    </div>
  );
}
