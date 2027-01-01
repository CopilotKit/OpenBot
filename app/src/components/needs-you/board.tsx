import { useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  useHeldAnswers,
  useWaitingByBot,
} from "@/components/approvals/waiting";
import { useWaitingOnYou } from "@/components/bot-profile/attention";
import { IconChevronDown } from "@/components/icons";
import { PageSection } from "@/components/layout/page-shell";
import { SuggestionRow } from "@/components/suggestions/suggestion-row";
import { TaskBoardRow } from "@/components/tasks/task-row";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { statusWash } from "@/components/ui/status-tint";
import { botsByIdQueryOptions } from "@/lib/agents/queries";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { useListWords } from "@/lib/inbox/design-words";
import { isHeld, loadFailure, unavailableSaid } from "@/lib/load-failure";
import {
  type ProactiveSetting,
  proactiveSettingsQueryOptions,
  watchedSubject,
} from "@/lib/proactive";
import type { ReadFailure } from "@/lib/read-failure";
import { relativeTime } from "@/lib/relative-time";
import { countsAsWaiting, heldByTaskOf } from "@/lib/tasks/groups";
import { cn } from "@/lib/utils";
import { useNeedsYou } from "./needs-you";
import { StalledHandoffBoardRow, useStalledHandoffs } from "./stalled-handoffs";

/**
 * How many of one Bot's rows show before the rest open in place under "Show N more", for what waits
 * on the person and for what its check-ins found alike: the fold the Needs you card already had.
 */
const ROWS_SHOWN = 3;
/**
 * How many Bots each half shows before the rest open in place under "Show N more Bots".
 *
 * A LONG BOARD STAYS SHORT. Every waiting item was drawn at once: 161 rows on one test board, with the
 * Bots themselves pages below it. Each Bot's card now opens on its first few rows and each half on
 * its first few Bots, the way grouped notifications stack by app and open in place, so the first
 * screen is the same few rows whatever the count. Nothing is dropped: every row is a click away, and
 * the counts in the header and the badges are of everything, folded or not.
 */
const BOTS_SHOWN = 3;

/**
 * Everything waiting on the person, in two halves, each grouped under the Bot it came from.
 *
 * WAITING ON YOU is what a Bot is stopped on: a question, an action to allow or deny, a task to
 * review or answer. Each is decided on its row. FROM CHECK-INS is what a Bot found on its own, which
 * the person may act on or not; it is quieter, and the Bots badge does not count it
 * (`waitingOnYou`).
 *
 * BOT FIRST. A row used to name its Bot in the faintest line at its foot, and with two Bots nobody
 * could tell who was asking. Each group now opens with the Bot's orb and name, and for finds, what
 * its check-ins watch. Given a Bot (its own page), there is one group of each.
 */
export function NeedsYouBoard({
  agentId,
  finds = true,
}: {
  agentId?: string;
  /**
   * Whether to draw the From proactivity half. A Bot's page in the new design lists what it found in
   * its own Findings list instead (bot-profile/bot-findings.tsx), each with where it stands.
   */
  finds?: boolean;
}) {
  const settings = useQuery(proactiveSettingsQueryOptions());
  const list = useNeedsYou(agentId);
  const words = useListWords();
  // Which Bot is the person's Chief of Staff, for its header: asked only once there are finds to head.
  const chiefOfStaffId = useQuery({
    ...chiefOfStaffQueryOptions(),
    enabled: list.items.length > 0,
  }).data?.chiefOfStaff?.botId;
  // A question or an action waiting in a task's own conversation is that task waiting: one row.
  const waiting = useWaitingByBot(
    agentId,
    heldByTaskOf([...list.tasks, ...list.done]),
  );

  const stalledHandoffs = useStalledHandoffs(agentId);
  // A task waiting on something in its thread is answered on its own row.
  const heldAnswer = useHeldAnswers();

  /*
   * ONE COUNT, THE BADGE'S. How many things wait on the person is the number the Bots badge shows
   * (`waitingOnYou`, the server's rule), read from the same answer, for every Bot or for this one:
   * the board counted its own rows and said "18 waiting" beside a badge of 16. The two it had over
   * were tasks under a Bot no longer shared with the person, which the server leaves out, as it
   * leaves out every Bot they can't reach: there is nothing left there for them to read, answer or
   * try again, only to mark done. Those rows are still listed, and are not counted.
   */
  const waitingOn = useWaitingOnYou();
  const waitingCount = waitingOn(agentId);
  /*
   * WHAT WAITS COMES FIRST. A Bot's card shows its first few rows (ROWS_SHOWN), so a row that waits on
   * the person (a question, an action, a task to review, answer or try again, a stalled hand-off) is
   * put before one that doesn't (a task still working): the fold never hides something to decide
   * behind something only to watch. Questions and actions already wait (`useWaitingByBot`).
   */
  const blocked = new Map<
    string,
    { rows: ReactNode[]; working: ReactNode[]; times: string[] }
  >();
  const groupOf = (botId: string) => {
    const group = blocked.get(botId) ?? { rows: [], working: [], times: [] };
    blocked.set(botId, group);
    return group;
  };
  for (const [botId, { rows, times }] of waiting.byBot) {
    const group = groupOf(botId);
    group.rows.push(...rows);
    group.times.push(...times);
  }
  for (const listed of list.tasks) {
    const group = groupOf(listed.task.agentId);
    const row = (
      <TaskBoardRow
        held={
          listed.status === "needs_input" ? heldAnswer(listed.task) : undefined
        }
        key={`task-${listed.task.id}`}
        listed={listed}
      />
    );
    // Only what waits on the person says how long it has waited.
    if (countsAsWaiting(listed)) {
      group.rows.push(row);
      group.times.push(listed.task.updatedAt);
    } else group.working.push(row);
  }
  // A hand-off that ran out of tries waits on the person too, and the badge counts it.
  for (const stalled of stalledHandoffs) {
    const group = groupOf(stalled.botId);
    group.rows.push(
      <StalledHandoffBoardRow
        key={`handoff-${stalled.item.id}`}
        stalled={stalled}
      />,
    );
    group.times.push(stalled.item.at);
  }
  // Bots with something waiting on the person before Bots with only work under way, for the same reason.
  const blockedGroups = [...blocked].sort(
    ([, a], [, b]) => Number(b.times.length > 0) - Number(a.times.length > 0),
  );
  const found = new Map<string, typeof list.items>();
  for (const item of finds ? list.items : [])
    found.set(item.botId, [...(found.get(item.botId) ?? []), item]);
  // Only the Bots on the board, by id: never every Bot the person reaches.
  const agents = useQuery(
    botsByIdQueryOptions([...blocked.keys(), ...found.keys()]),
  );

  /*
   * Each read that failed, said on its own whatever else loaded. A failed read is never "nothing
   * waiting": the rows that did load stay, and the notice says which part may be missing.
   */
  const failures = [
    {
      key: "approvals",
      what: "questions and approvals",
      failure: waiting.failure,
    },
    { key: "tasks", what: "tasks", failure: list.failures.tasks },
    {
      key: "check-ins",
      what: "what your Bots found",
      failure: finds ? list.failures.checkIns : undefined,
    },
  ].flatMap(({ failure, ...source }) =>
    failure ? [{ ...source, failure }] : [],
  );
  /*
   * OpenBot holding off holds every read at once, and its sentence is the same for each: said once,
   * with a Retry that asks each of them again. A real failure still says which part is missing.
   */
  const held = failures.filter(({ failure }) => isHeld(failure.error));
  const notices =
    held.length > 1
      ? [
          {
            ...held[0],
            failure: {
              error: held[0].failure.error,
              retry: () => {
                for (const { failure } of held) failure.retry();
              },
              retrying: held.some(({ failure }) => failure.retrying),
            },
          },
          ...failures.filter(({ failure }) => !isHeld(failure.error)),
        ]
      : failures;

  if (blocked.size === 0 && found.size === 0 && failures.length === 0)
    return null;

  const bot = (id: string) => agents.data?.find((agent) => agent.id === id);
  const settingOf = (id: string | null | undefined) =>
    id ? settings.data?.find((setting) => setting.id === id) : undefined;
  const foundCount = found.size ? list.items.length : 0;

  return (
    <PageSection
      action={
        <span className="text-muted-foreground text-xs">
          {[
            waitingCount ? `${waitingCount} waiting` : null,
            foundCount ? `${foundCount} found` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      }
      title={words.review}
    >
      <div className="flex flex-col gap-5">
        {notices.length ? (
          <div className="flex flex-col gap-2">
            {notices.map(({ key, what, failure }) => (
              <ReadFailureNotice failure={failure} key={key} what={what} />
            ))}
          </div>
        ) : null}
        {blocked.size ? (
          <Half title={waitingCount ? "Waiting on you" : "Your tasks"}>
            {blockedGroups.map(([botId, group]) => (
              <BotGroup
                bot={bot(botId)}
                botId={botId}
                key={botId}
                /*
                 * Only rows that wait on the person, and that the badge counts, say how long they
                 * have waited. Anything else gets no note: never "nothing waiting on you" above rows,
                 * which read as broken while the badge's count was still loading.
                 */
                note={
                  group.times.length && waitingOn(botId)
                    ? `waiting since ${relativeTime(
                        group.times.reduce((first, at) =>
                          Date.parse(at) < Date.parse(first) ? at : first,
                        ),
                      )}`
                    : undefined
                }
              >
                {[...group.rows, ...group.working]}
              </BotGroup>
            ))}
          </Half>
        ) : null}
        {found.size ? (
          <Half title="From proactivity">
            {[...found].map(([botId, items]) => {
              /*
               * What its check-ins watch, never the Bot's own name again: the Chief of Staff's
               * check-in once had its name as its subject, and the header read "Chief of Staff ·
               * watching Chief of Staff". The Chief of Staff watches no one thing; it looks across
               * the person's Bots, and says so.
               */
              const watched = [
                ...new Set(
                  items
                    .map((item) =>
                      watchedSubject(
                        settingOf(item.checkInId)?.subject,
                        bot(botId)?.name,
                      ),
                    )
                    .filter(Boolean),
                ),
              ];
              return (
                <FoundGroup
                  bot={bot(botId)}
                  botId={botId}
                  items={items}
                  key={botId}
                  note={
                    botId === chiefOfStaffId
                      ? "looking across your Bots"
                      : watched.length
                        ? `watching ${watched.join(", ")}`
                        : "from its proactivity"
                  }
                  settingOf={settingOf}
                />
              );
            })}
          </Half>
        ) : null}
      </div>
    </PageSection>
  );
}

/** One source that didn't load: what may be missing, and Retry for that read alone. */
function ReadFailureNotice({
  what,
  failure,
}: {
  what: string;
  failure: ReadFailure;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5",
        // OpenBot holding off for now is not a failure, and isn't drawn as one (lib/load-failure.tsx).
        unavailableSaid(failure.error)
          ? "border-border bg-muted/40"
          : cn("border-destructive/30", statusWash.destructive),
      )}
      data-needs-you-failure={what}
      role="alert"
    >
      <p className="text-sm">
        {loadFailure(
          failure.error,
          `Couldn't load ${what}. Some may be missing here.`,
        )}
      </p>
      <Button
        disabled={failure.retrying}
        onClick={failure.retry}
        size="sm"
        variant="outline"
      >
        {failure.retrying ? "Retrying…" : "Retry"}
      </Button>
    </div>
  );
}

/** One half of the board: its first few Bots' cards, the rest a click away. */
function Half({ title, children }: { title: string; children: ReactNode[] }) {
  const [expanded, setExpanded] = useState(false);
  const folded = expanded ? 0 : Math.max(0, children.length - BOTS_SHOWN);
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-semibold text-muted-foreground text-xs">{title}</h3>
      <div className="flex flex-col gap-3">
        {folded ? children.slice(0, BOTS_SHOWN) : children}
        {folded ? (
          <Button
            className="self-start text-muted-foreground"
            onClick={() => setExpanded(true)}
            size="sm"
            variant="outline"
          >
            Show {folded} more {folded === 1 ? "Bot" : "Bots"}
            <IconChevronDown />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

type GroupBot =
  | { name: string; avatarSeed: string; finish?: string | null }
  | undefined;

/**
 * One Bot's rows in a bordered card, opened by its orb, its name and a note on what they are: the
 * first few rows, the rest a click away.
 */
function BotGroup({
  bot,
  botId,
  note,
  children,
}: {
  bot: GroupBot;
  botId: string;
  note?: string;
  children: ReactNode[];
}) {
  const [expanded, setExpanded] = useState(false);
  const folded = expanded ? 0 : Math.max(0, children.length - ROWS_SHOWN);
  const rows = folded ? children.slice(0, ROWS_SHOWN) : children;
  if (folded)
    rows.push(
      <button
        className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-muted-foreground text-sm outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
        key="more"
        onClick={() => setExpanded(true)}
        type="button"
      >
        Show {folded} more
        <IconChevronDown className="size-4" />
      </button>,
    );
  const name = bot?.name ?? "Your Bot";
  return (
    <Card
      // The page's own card: white on the off-white page, as PageRows is.
      className="overflow-hidden"
      data-needs-you-bot={botId}
    >
      <div className="flex items-center gap-2.5 border-border border-b bg-muted px-3.5 py-2.5">
        <BotOrb
          finish={bot?.finish}
          name={name}
          seed={bot?.avatarSeed || null}
          size={22}
        />
        <span className="min-w-0 font-semibold text-sm [overflow-wrap:anywhere]">
          {name}
        </span>
        {note ? (
          <span className="truncate text-muted-foreground text-xs">
            · {note}
          </span>
        ) : null}
      </div>
      <div className="flex flex-col">
        {rows.map((row, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows carry their own keys inside.
          <Fragment key={index}>
            {/* Short of each edge, lined up with the rows' text, as PageRows draws them. */}
            {index > 0 ? <Separator className="mx-4 w-auto" /> : null}
            {row}
          </Fragment>
        ))}
      </div>
    </Card>
  );
}

/** One Bot's finds, newest first, the newest few with the rest a click away (`BotGroup`). */
function FoundGroup({
  bot,
  botId,
  note,
  items,
  settingOf,
}: {
  bot: GroupBot;
  botId: string;
  note: string;
  items: ReturnType<typeof useNeedsYou>["items"];
  settingOf: (id: string | null | undefined) => ProactiveSetting | undefined;
}) {
  const rows: ReactNode[] = items.map((item) => (
    <SuggestionRow
      botName={bot?.name ?? "Your Bot"}
      inGroup
      key={item.id}
      setting={settingOf(item.checkInId)}
      suggestion={item}
    />
  ));
  return (
    <BotGroup bot={bot} botId={botId} note={note}>
      {rows}
    </BotGroup>
  );
}

/**
 * What one Bot is waiting on the person for, at the top of its page: the same board, for one Bot.
 * Nothing is drawn when nothing waits.
 */
export function BotNeedsYou({
  agentId,
  finds,
}: {
  agentId: string;
  finds?: boolean;
}) {
  return <NeedsYouBoard agentId={agentId} finds={finds} />;
}
