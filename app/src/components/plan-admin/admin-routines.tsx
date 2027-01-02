import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";
import { TestRoutineButton } from "@/components/bot-admin/routine-controls";
import { RoutineEventPicker } from "@/components/bot-admin/routine-event-picker";
import { DraftNote } from "@/components/bot-admin/routine-test-result";
import {
  Details,
  KindIcon,
  RoutineComposer,
  TestResult,
  useSwitch,
} from "@/components/bot-admin/routines-and-triggers";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import { IconPlus, IconUsersGroup } from "@/components/icons";
import {
  AfterList,
  PlanEmpty,
  PlanLine,
  PlanRowButton,
  RowChevron,
  RowWords,
} from "@/components/planning/rows";
import {
  type SidePanel,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { administers } from "@/lib/bot-admin/access";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import {
  type BotRoutineRecord,
  botRoutineDetailQueryOptions,
  botRoutinesQueryOptions,
} from "@/lib/bot-routines/queries";
import { draftNoteOf } from "@/lib/bot-routines/test-words";
import {
  kindLabel,
  lastRunNeedsLook,
  setUpByWords,
  statusLine,
  summary,
} from "@/lib/bot-routines/words";
import { useNamedBot } from "@/lib/chief-of-staff/coordinator";
import { useRedesign } from "@/lib/deployment/queries";
import { useReadOnly } from "@/lib/licence/read-only";
import { failureSaid } from "@/lib/load-failure";

/*
 * BOT ADMIN'S ROUTINES & TRIGGERS, IN THE PLAN PANEL (the new design's home of Bot Admin's Routines &
 * triggers tab). A row after a Bot's routines, for whoever sets the Bot up, opens every routine,
 * goal, check and trigger that starts the Bot on its own, whoever set it up: each with Set up by and
 * where it stands, its switch beside it. The box at the top drafts a routine from a description,
 * paused, and More triggers makes one from a connector's event, paused too; either opens at once, so
 * its Test is right there. An item opens to its own view: its draft note, Test (which asks every
 * time whether its writes are simulated or real), its switch, what it does, Posts in and Only if with
 * Change, and its run history.
 *
 * Every part is Bot Admin's own (routines-and-triggers.tsx and the controls beside it): the same
 * reads, the same writes, the same words, drawn in the plan panel's rows. Nothing here writes
 * anything of its own.
 *
 * Who sees it: exactly who sees Bot Admin's tab. The new design is on, the server offers Bot Admin
 * here (`useBotAdmin`, never in the personal edition or a one-person OpenBot), and the person sets
 * this Bot up (`administers`).
 */

/** The panels this group opens, by name. */
export const ADMIN_ROUTINES_PANEL = "bot-admin-routines";
export const ADMIN_ROUTINE_PANEL = "bot-admin-routine";

type Bot = { id: string; name: string };
type From = { chat?: string | null };

/** Whether the person sees this Bot's Routines & triggers in the plan panel. Closed while unsure. */
export function useSeesAdminRoutines(botId: string): boolean {
  const redesign = useRedesign();
  const offered = useBotAdmin();
  const bot = useBot(botId);
  return redesign && offered && bot.data !== undefined && administers(bot.data);
}

export function openAdminRoutines(
  panel: SidePanel,
  bot: Bot,
  from: From = {},
): void {
  const chat = from.chat ?? null;
  panel.open(
    { name: ADMIN_ROUTINES_PANEL, view: null, chat, bot: bot.id },
    "Routines & triggers",
    <AdminRoutinesView bot={bot} chat={chat} key={bot.id} />,
  );
}

export function openAdminItem(
  panel: SidePanel,
  botId: string,
  item: Pick<BotRoutineRecord, "kind" | "id" | "name">,
  chat: string | null,
): void {
  panel.open(
    {
      name: ADMIN_ROUTINE_PANEL,
      view: { screen: item.kind, arg: item.id },
      chat,
      bot: botId,
    },
    item.name,
    <AdminRoutineItem
      botId={botId}
      id={item.id}
      key={`${item.kind}:${item.id}`}
      kind={item.kind}
    />,
  );
}

/**
 * The row the plan panel's Routines and Goals tabs draw after their list, for whoever sets the Bot up:
 * Routines & triggers, everyone's. Nothing for anybody else.
 */
export function AdminRoutinesRow({
  bot,
  chat,
}: {
  bot: Bot;
  chat: string | null;
}) {
  const panel = useSidePanel();
  if (!useSeesAdminRoutines(bot.id)) return null;
  return (
    <PlanRowButton
      data-plan-admin-routines=""
      id={`plan-admin-routines-${bot.id}`}
      onClick={() => openAdminRoutines(panel, bot, { chat })}
    >
      <IconUsersGroup aria-hidden className="plan-row-icon" />
      <RowWords meta="Everyone's, as Bot admin" title="Routines & triggers" />
      <RowChevron />
    </PlanRowButton>
  );
}

/** The list: the draft box and More triggers, then every item with its switch. */
export function AdminRoutinesView({
  bot: given,
  chat,
}: {
  bot: Bot;
  chat: string | null;
}) {
  // Named by the one rule: the coordinator's Bot is the checks across Bots in the new design.
  const bot = useNamedBot(given);
  const panel = useSidePanel();
  const items = useQuery(botRoutinesQueryOptions(bot.id));
  const me = useQuery(currentUserQueryOptions());
  const opened = (routineId: string) =>
    openAdminItem(
      panel,
      bot.id,
      // Its name arrives with the list read again; the view reads it itself.
      { kind: "routine", id: routineId, name: "Routine" },
      chat,
    );
  return (
    <div className="plan-page" data-plan-view="bot-admin-routines">
      <p className="plan-intro">
        Everything that starts {bot.name} on its own, whoever set it up.
      </p>
      {/* A grid, not a column: the composer's own flex basis (a row's, on today's tab) is no height. */}
      <div className="mx-2.5 mb-3 grid gap-2" data-plan-admin-draft="">
        <RoutineComposer botId={bot.id} onDrafted={opened} />
        <RoutineEventPicker botId={bot.id} onMade={opened} />
      </div>
      <PlanLine
        action={
          <Button
            className="plan-add"
            render={<Link search={{ agentId: bot.id }} to="/routines/new" />}
            size="sm"
            variant="ghost"
          >
            <IconPlus aria-hidden />
            New routine
          </Button>
        }
        label="Set up for this Bot"
      />
      {items.isPending ? null : items.error ? (
        <p className="plan-reason" role="alert">
          {failureSaid(items.error)}
        </p>
      ) : items.data.length === 0 ? (
        <PlanEmpty>
          Describe a routine or trigger above in plain words, or start one from
          a connector under More triggers.
        </PlanEmpty>
      ) : (
        items.data.map((item) => (
          <AdminItemRow
            botId={bot.id}
            chat={chat}
            item={item}
            key={`${item.kind}:${item.id}`}
            viewerId={me.data?.id}
          />
        ))
      )}
    </div>
  );
}

/**
 * One item as a row: its mark, its name over where it stands and who set it up, and its switch beside
 * it (the design's switch row with its options beside), so pausing is one press from the list.
 */
function AdminItemRow({
  botId,
  chat,
  item,
  viewerId,
}: {
  botId: string;
  chat: string | null;
  item: BotRoutineRecord;
  viewerId: string | undefined;
}) {
  const panel = useSidePanel();
  const control = useSwitch(botId, item);
  const line = statusLine(item, undefined, useReadOnly());
  const needsLook = lastRunNeedsLook(item);
  return (
    <div
      className="flex min-w-0 flex-wrap items-start gap-1"
      data-item-draft={item.draft ? "" : undefined}
      data-item-kind={item.kind}
      data-item-state={control.on ? "on" : item.state}
    >
      <PlanRowButton
        className="min-w-0 flex-1"
        data-plan-admin-item={`${item.kind}:${item.id}`}
        onClick={() => openAdminItem(panel, botId, item, chat)}
      >
        <span className="plan-row-icon [&>svg]:size-full">
          <KindIcon item={item} />
        </span>
        <RowWords
          meta={
            <span
              className={needsLook ? "text-warning" : undefined}
              data-status-line=""
            >
              {line}
            </span>
          }
          title={item.name}
        >
          <em data-set-up-by="">
            {[
              kindLabel(item),
              item.draft ? "Draft" : null,
              `Set up by ${setUpByWords(item, viewerId)}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </em>
        </RowWords>
        <RowChevron />
      </PlanRowButton>
      {control.shown ? (
        <Switch
          aria-label={`${control.on ? "Pause" : "Turn on"} ${item.name}`}
          checked={control.on}
          className="mt-3.5 mr-2.5"
          disabled={control.pending}
          onCheckedChange={control.toggle}
        />
      ) : null}
      {control.failure ? (
        <p className="plan-reason basis-full" role="alert">
          {failureSaid(control.failure)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * One item's own view: its summary, its draft note, Test, its switch, what it does and where it
 * posts (with Change), Only if, and its run history. A routine reads its whole detail, as Bot Admin's
 * tab does when it opens one.
 */
export function AdminRoutineItem({
  botId,
  kind,
  id,
}: {
  botId: string;
  kind: BotRoutineRecord["kind"];
  id: string;
}) {
  const items = useQuery(botRoutinesQueryOptions(botId));
  const me = useQuery(currentUserQueryOptions());
  const item = useMemo(
    () => items.data?.find((one) => one.kind === kind && one.id === id),
    [items.data, kind, id],
  );
  if (items.error)
    return (
      <p className="plan-empty" role="alert">
        {failureSaid(items.error)}
      </p>
    );
  if (items.isPending) return null;
  if (!item)
    return <p className="plan-empty">This routine or trigger was deleted.</p>;
  return <ItemBody botId={botId} item={item} viewerId={me.data?.id} />;
}

function ItemBody({
  botId,
  item,
  viewerId,
}: {
  botId: string;
  item: BotRoutineRecord;
  viewerId: string | undefined;
}) {
  const control = useSwitch(botId, item);
  const isRoutine = item.kind === "routine";
  const detail = useQuery({
    ...botRoutineDetailQueryOptions(botId, item.id),
    enabled: isRoutine,
  });
  const [testId, setTestId] = useState<string | null>(null);
  const shownTestId = testId ?? detail.data?.lastTest?.id ?? null;
  const isDraft = item.draft ?? (isRoutine && detail.data?.draft === true);
  const fromApp = isRoutine
    ? (detail.data?.startedBy?.appTitle ?? undefined)
    : undefined;
  const switchId = useId();
  const line = statusLine(item, undefined, useReadOnly());
  return (
    <div
      className="plan-page"
      data-item-kind={item.kind}
      data-item-state={control.on ? "on" : item.state}
      data-plan-view="bot-admin-routine"
    >
      <h2 className="plan-title">{item.name}</h2>
      <p className="plan-intro">
        {[kindLabel(item), `Set up by ${setUpByWords(item, viewerId)}`].join(
          " · ",
        )}
      </p>
      <p className="plan-instruction">{summary(item)}</p>
      {isDraft ? (
        <DraftNote
          className="mx-2.5 mb-3"
          note={draftNoteOf(item, detail.data?.startedBy)}
        />
      ) : null}
      {isRoutine ? (
        <div className="plan-buttons">
          <TestRoutineButton
            botId={botId}
            fromApp={fromApp}
            name={item.name}
            onStarted={(test) => setTestId(test.id)}
            routineId={item.id}
            tested={shownTestId !== null}
          />
        </div>
      ) : null}
      {control.shown ? (
        <div className="plan-row plan-switch">
          <span className="plan-row-words">
            <b>
              <label htmlFor={switchId}>{kindLabel(item)} on</label>
            </b>
            <em id={`${switchId}-said`}>{line}</em>
          </span>
          <Switch
            aria-describedby={`${switchId}-said`}
            aria-label={`${control.on ? "Pause" : "Turn on"} ${item.name}`}
            checked={control.on}
            disabled={control.pending}
            id={switchId}
            onCheckedChange={control.toggle}
          />
        </div>
      ) : null}
      {control.failure ? (
        <p className="plan-reason" role="alert">
          {failureSaid(control.failure)}
        </p>
      ) : null}
      {isRoutine && shownTestId ? (
        <div className="mx-2.5 mb-3">
          <TestResult botId={botId} routineId={item.id} testId={shownTestId} />
        </div>
      ) : null}
      <AfterList>
        <div className="px-2.5 text-sm">
          <Details
            botId={botId}
            detail={isRoutine ? (detail.data ?? null) : null}
            detailError={isRoutine ? detail.error : null}
            item={item}
            kind={control.kind}
            viewerId={viewerId}
          />
        </div>
      </AfterList>
    </div>
  );
}
