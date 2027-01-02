import {
  keepPreviousData,
  type UseQueryResult,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { ForATeam, useEditionRead } from "@/components/edition/for-a-team";
import { IconChevronRight, IconRadar } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { BotRows } from "@/components/manage/bot-switch-rows";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useBotListScope } from "@/lib/agents/list-scope";
import { type OwnedBot, whoseSentence } from "@/lib/agents/owners";
import { type AgentProfile, botsByIdQueryOptions } from "@/lib/agents/queries";
import {
  setCapabilityMutationOptions,
  setEnterpriseSettingMutationOptions,
} from "@/lib/enterprise/mutations";
import {
  type BotCheckInMetrics,
  type CheckInMetrics,
  type CheckInSkipReason,
  checkInMetricsQueryOptions,
  type EnterpriseOverview,
  enterpriseOverviewQueryOptions,
} from "@/lib/enterprise/queries";
import { failureSaid, isHeld, loadFailure } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/proactive")({
  component: CheckInsPage,
});

type Days = CheckInMetrics["days"];

const PERIODS: Record<Days, string> = {
  7: "Last 7 days",
  30: "Last 30 days",
};

/** Why check-ins were skipped, in the order the page lists them. */
const SKIPPED_BECAUSE: Record<CheckInSkipReason, string> = {
  off_admin: "Turned off by an admin",
  off_person: "Turned off by the person",
  paused: "Bot paused",
  capped: "Over the daily limit",
  no_sources: "Nothing it could read",
  unreachable: "Conversation gone",
  busy: "Another one still running",
};

/** A count as people read it, with the thousands separated. */
const number = (count: number) => count.toLocaleString();

const plural = (count: number, one: string, many: string) =>
  `${number(count)} ${count === 1 ? one : many}`;

const percent = (share: number) => `${Math.round(share * 100)}%`;

/**
 * Whether a Bot is proactive for anybody now, last on its row, after what it did in the window:
 * "Off now" when nobody has proactivity on with it (the admin's switch off reads so for every Bot),
 * "On now" for one person's own Bot that is on, and how many people otherwise. A count of people
 * under one person's name ("Marcus Bell · 0 people") read as nonsense.
 */
function onNow(peopleOn: number, onePersons: boolean): string {
  if (peopleOn === 0) return "Off now";
  if (onePersons && peopleOn === 1) return "On now";
  return `On for ${plural(peopleOn, "person", "people")}`;
}

/** The same, as the sentence a Bot's breakdown opens with. */
function onNowSentence(peopleOn: number, onePersons: boolean): string {
  if (peopleOn === 0) return "Proactivity is off for it now.";
  if (onePersons && peopleOn === 1) return "Proactivity is on for it now.";
  return `${peopleOn === 1 ? "1 person has" : `${number(peopleOn)} people have`} proactivity on for it now.`;
}

/** One person's own Bot: not made for everyone, and somebody's by name. */
const onePersons = (bot: CheckInBot) =>
  !bot.systemOwned && bot.ownerless !== true && (bot.mine || !!bot.owner);

/** Check-ins that reached the model, whatever they found. */
const ran = (bot: BotCheckInMetrics) =>
  bot.runs.quiet + bot.runs.raised + bot.runs.failed;

const skipped = (bot: BotCheckInMetrics) =>
  Object.values(bot.runs.skipped).reduce((sum, count) => sum + count, 0);

/**
 * Admin, Proactivity (under Routines in Admin's rail): the switch and the daily limit, then how each
 * Bot's proactivity went. Routines and goals are each person's own and have nothing to set here, so
 * the page is titled for what it holds; it was titled Routines and read as a page with no routines.
 * The address stays /admin/proactive.
 *
 * The switch is the same "Check-ins" capability Permissions lists, at the organization's
 * scope; roles and groups are set there. The numbers are counts only: the server sends no titles
 * and no people, because what a check-in raised came from somebody's own apps.
 */
export function CheckInsPage() {
  /*
   * The switch and the limit are settings the personal edition fixes (check-ins on, 24 a day), so
   * there they say they are for a team. How check-ins went is the one person's own, and shows.
   */
  const { edition, read: editionRead } = useEditionRead();
  const overview = useQuery({
    ...enterpriseOverviewQueryOptions(),
    enabled: edition === "team",
  });
  const [days, setDays] = useState<Days>(7);
  /*
   * The previous window's numbers stay up while the other loads, so switching between 7 and 30 days
   * changes the figures in place instead of emptying the section.
   */
  const metrics = useQuery({
    ...checkInMetricsQueryOptions(days),
    placeholderData: keepPreviousData,
  });

  return (
    <PageShell
      description="Bots check activity from connected accounts and say when something needs them, without acting on their own."
      title="Proactivity"
    >
      {edition === undefined ? (
        <NotReadYet
          className="mt-4"
          loading="Loading proactivity settings"
          read={editionRead}
          said="Couldn't load proactivity settings. Try again in a moment."
        />
      ) : edition === "personal" ? (
        <PageSection title="For everybody">
          <ForATeam />
        </PageSection>
      ) : overview.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading proactivity settings"
          read={overview}
          said="Couldn't load proactivity settings. Try again in a moment."
        />
      ) : overview.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            overview.error,
            "Couldn't load proactivity settings. Try again in a moment.",
          )}
        </p>
      ) : (
        <CheckInSettings data={overview.data} />
      )}
      <Activity
        days={days}
        heldAbove={
          edition !== "personal" &&
          !overview.isPending &&
          isHeld(overview.error)
        }
        metrics={metrics}
        onDays={setDays}
      />
    </PageShell>
  );
}

function CheckInSettings({ data }: { data: EnterpriseOverview }) {
  const setCapability = useMutation(setCapabilityMutationOptions(queryClient));
  const setSetting = useMutation(
    setEnterpriseSettingMutationOptions(queryClient),
  );
  const [limitOpen, setLimitOpen] = useState(false);
  const capability = data.capabilities.find(
    (row) => row.capability === "proactive",
  );
  const on = capability
    ? (capability.organization ?? capability.default)
    : true;
  const overrides = capability
    ? Object.keys(capability.roles).length +
      Object.keys(capability.groups).length
    : 0;
  const saving = setCapability.isPending || setSetting.isPending;
  const failure = setCapability.error ?? setSetting.error;

  return (
    <PageSection
      description={
        <>
          To change who gets proactivity by role or group, use{" "}
          <Link className="underline" to="/admin/permissions">
            Permissions
          </Link>
          .
        </>
      }
      title="For everybody"
    >
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Proactivity for everybody</ItemTitle>
            <ItemDescription>
              {on
                ? "Bots are proactive for everybody."
                : "Off. No Bot is proactive for anybody."}
              {overrides > 0
                ? ` ${plural(overrides, "role or group override", "role or group overrides")} change that for some people.`
                : ""}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label="Proactivity for everybody"
              checked={on}
              disabled={saving}
              onCheckedChange={(checked) =>
                setCapability.mutate({
                  scopeKind: "organization",
                  scopeId: "",
                  capability: "proactive",
                  allowed: checked,
                })
              }
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item
          render={<button onClick={() => setLimitOpen(true)} type="button" />}
          size="sm"
        >
          <ItemContent>
            <ItemTitle>Daily limit</ItemTitle>
            <ItemDescription>
              {`Up to ${plural(data.settings.proactiveDailyRuns, "look", "looks")} a day for each person. A Chief of Staff's round counts once.`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
      {failure ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(failure)}
        </p>
      ) : null}
      <DailyLimitDialog
        initial={data.settings.proactiveDailyRuns}
        onClose={() => setLimitOpen(false)}
        onSave={(value) =>
          setSetting.mutate(
            { key: "proactiveDailyRuns", value },
            { onSuccess: () => setLimitOpen(false) },
          )
        }
        open={limitOpen}
        saving={setSetting.isPending}
      />
    </PageSection>
  );
}

function Activity({
  days,
  heldAbove,
  metrics,
  onDays,
}: {
  days: Days;
  /**
   * The section above already says OpenBot is holding off (a move, a brief outage). The same
   * sentence is said once on a page, so this section doesn't say it again (lib/load-failure.tsx).
   */
  heldAbove: boolean;
  metrics: UseQueryResult<CheckInMetrics>;
  onDays: (days: Days) => void;
}) {
  const [openBot, setOpenBot] = useState<string | undefined>();
  const bot = metrics.data?.bots.find((row) => row.botId === openBot);
  /*
   * Whose each counted Bot is: those Bots alone, read by id with their owners, hidden ones too. It
   * read every Bot in the organization for this, which under Admin is tens of thousands.
   */
  const scope = useBotListScope();
  const counted = useQuery({
    ...botsByIdQueryOptions(
      (metrics.data?.bots ?? []).map((row) => row.botId),
      scope,
    ),
    enabled: (metrics.data?.bots.length ?? 0) > 0,
  });
  const roster = { isPending: counted.isPending, data: counted.data };

  return (
    <PageSection
      action={
        <Select
          onValueChange={(value) => onDays(Number(value) === 30 ? 30 : 7)}
          value={String(days)}
        >
          <SelectTrigger aria-label="Period" size="sm">
            <SelectValue>{PERIODS[days]}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            <SelectGroup>
              <SelectItem value="7">{PERIODS[7]}</SelectItem>
              <SelectItem value="30">{PERIODS[30]}</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      }
      description="Acceptance is how many items people started or said were useful, out of all they answered."
      title="How proactivity went"
    >
      {metrics.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading how proactivity went"
          read={metrics}
          rows={2}
          said="Couldn't load how proactivity went. Try again in a moment."
        />
      ) : metrics.error ? (
        heldAbove && isHeld(metrics.error) ? null : (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              metrics.error,
              "Couldn't load how proactivity went. Try again in a moment.",
            )}
          </p>
        )
      ) : (
        <>
          <PageRows>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Pings sent</ItemTitle>
                <ItemDescription>
                  {metrics.data.pings.itemsPerPing === null
                    ? "Each one folds a person's waiting items from every Bot into one message."
                    : `${metrics.data.pings.itemsPerPing.toFixed(1)} items in each, on average`}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-sm tabular-nums">
                  {number(metrics.data.pings.sent)}
                </span>
              </ItemActions>
            </Item>
          </PageRows>
          {metrics.data.bots.length === 0 ? (
            <PageEmpty icon={IconRadar} title="No proactive checks yet">
              A Bot starts checking once somebody talks to it.
            </PageEmpty>
          ) : roster.isPending ? null : roster.data ? (
            /*
             * A row per Bot saying whose it is, each person's copy of one Bot gathered under one
             * row (`BotRows`): check-ins are counted per Bot, so each person's own General Assistant
             * is a row of its own, and by name alone they all read "General Assistant".
             */
            <BotRows
              bots={withOwners(metrics.data.bots, roster.data)}
              copies={(group) => {
                const items = group.reduce(
                  (sum, one) => sum + one.metrics.items.raised,
                  0,
                );
                const checkIns = group.reduce(
                  (sum, one) => sum + ran(one.metrics),
                  0,
                );
                return `${plural(checkIns, "check", "checks")}, ${plural(items, "item", "items")}.`;
              }}
              row={(one) => ({
                note: [
                  plural(ran(one.metrics), "check", "checks"),
                  plural(one.metrics.items.raised, "item", "items"),
                  onNow(one.metrics.peopleOn, onePersons(one)),
                ].join(" · "),
                render: (
                  <button onClick={() => setOpenBot(one.id)} type="button" />
                ),
                action: <Acceptance bot={one.metrics} />,
              })}
            />
          ) : (
            // Whose each Bot is couldn't be read: by name, as the counts are kept.
            <PageRows>
              {metrics.data.bots.map((row, index) => (
                <Fragment key={row.botId}>
                  {index > 0 ? <Separator /> : null}
                  <BotRow bot={row} onOpen={() => setOpenBot(row.botId)} />
                </Fragment>
              ))}
            </PageRows>
          )}
        </>
      )}
      {bot ? (
        <BotDialog
          bot={bot}
          days={days}
          onClose={() => setOpenBot(undefined)}
          owned={
            roster.data
              ? (withOwners([bot], roster.data)[0] as CheckInBot)
              : null
          }
        />
      ) : null}
    </PageSection>
  );
}

function BotRow({
  bot,
  onOpen,
}: {
  bot: BotCheckInMetrics;
  onOpen: () => void;
}) {
  return (
    <Item render={<button onClick={onOpen} type="button" />} size="sm">
      <ItemMedia>
        <AbstractAvatar
          finish={bot.finish}
          name={bot.name}
          seed={bot.avatarSeed}
          size={28}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{bot.name}</ItemTitle>
        <ItemDescription>
          {[
            plural(ran(bot), "check", "checks"),
            plural(bot.items.raised, "item", "items"),
            onNow(bot.peopleOn, false),
          ].join(" · ")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Acceptance bot={bot} />
      </ItemActions>
    </Item>
  );
}

/**
 * How many answered items were taken up (started, or said to be useful), and the chevron that opens
 * the Bot's breakdown.
 */
function Acceptance({ bot }: { bot: BotCheckInMetrics }) {
  return (
    <>
      {bot.acceptance === null ? (
        <span className="text-muted-foreground text-sm">No answers yet</span>
      ) : (
        <span className="text-sm tabular-nums">
          {percent(bot.acceptance)} accepted
        </span>
      )}
      <IconChevronRight className="size-4 text-muted-foreground" />
    </>
  );
}

/** A Bot's check-ins, with whose the Bot is as the list of every Bot says it. */
type CheckInBot = OwnedBot & { metrics: BotCheckInMetrics };

/**
 * Each Bot's check-ins with its owner, from the list of every Bot in the organization. A Bot that
 * list doesn't have (deleted since) keeps its own name and says nothing of whose it was.
 */
function withOwners(
  bots: readonly BotCheckInMetrics[],
  roster: readonly AgentProfile[],
): CheckInBot[] {
  const byId = new Map(roster.map((bot) => [bot.id, bot]));
  return bots.map((metrics) => {
    const known = byId.get(metrics.botId);
    return {
      id: metrics.botId,
      name: metrics.name,
      mine: known?.mine ?? false,
      systemOwned: known?.systemOwned ?? false,
      owner: known?.owner,
      ownerless: known?.ownerless,
      metrics,
    };
  });
}

/** One Bot's whole breakdown for the window. */
function BotDialog({
  bot,
  days,
  onClose,
  owned,
}: {
  bot: BotCheckInMetrics;
  days: Days;
  onClose: () => void;
  /**
   * The Bot with whose it is, since each person's copy has the same name ("General Assistant is Sam
   * Lee's"), or null when that couldn't be read.
   */
  owned: CheckInBot | null;
}) {
  const whose = owned ? whoseSentence(owned) : null;
  const reasons = (Object.keys(SKIPPED_BECAUSE) as CheckInSkipReason[]).filter(
    (reason) => bot.runs.skipped[reason] > 0,
  );
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <div className="flex items-center gap-3">
            <AbstractAvatar
              finish={bot.finish}
              name={bot.name}
              seed={bot.avatarSeed}
              size={32}
            />
            <div className="flex min-w-0 flex-col gap-0.5">
              <DialogTitle>{bot.name}</DialogTitle>
              <DialogDescription>
                {`${whose ? `${whose} ` : ""}${PERIODS[days]}. ${onNowSentence(bot.peopleOn, owned ? onePersons(owned) : false)}`}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogBody className="mt-4 gap-6 overflow-y-auto">
          <div className="grid grid-cols-3 gap-4">
            <Stat
              label="Acceptance"
              value={
                bot.acceptance === null ? "None yet" : percent(bot.acceptance)
              }
            />
            <Stat label="Items raised" value={number(bot.items.raised)} />
            <Stat label="Sent in a ping" value={number(bot.pinged)} />
          </div>
          <Breakdown
            rows={[
              ["Found nothing", bot.runs.quiet],
              ["Raised something", bot.runs.raised],
              ["Couldn't finish", bot.runs.failed],
              ["Skipped before looking", skipped(bot)],
              ...reasons.map(
                (reason) =>
                  [SKIPPED_BECAUSE[reason], bot.runs.skipped[reason], true] as [
                    string,
                    number,
                    boolean,
                  ],
              ),
            ]}
            title="Checks"
          />
          <Breakdown
            rows={[
              ["Started", bot.items.started],
              ["Hidden", bot.items.hidden],
              ["Cleared by the Bot", bot.items.cleared],
              ["Still open", bot.items.open],
            ]}
            title="Items"
          />
          <Breakdown
            rows={[
              ["Useful", bot.items.useful ?? 0],
              ["Not useful", bot.items.notUseful ?? 0],
            ]}
            title="What people said"
          />
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button">
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-pretty text-muted-foreground text-xs">{label}</p>
      <p className="mt-0.5 font-semibold text-xl tabular-nums">{value}</p>
    </div>
  );
}

/** A heading over label and count pairs. A third `true` indents a row under the one before it. */
function Breakdown({
  rows,
  title,
}: {
  rows: (readonly [string, number] | readonly [string, number, boolean])[];
  title: string;
}) {
  return (
    <section>
      <h3 className="font-medium text-sm">{title}</h3>
      <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([label, count, nested]) => (
          <Fragment key={label}>
            <dt
              className={
                nested
                  ? "truncate pl-4 text-muted-foreground"
                  : "truncate text-muted-foreground"
              }
            >
              {label}
            </dt>
            <dd className="text-right tabular-nums">{number(count)}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

function DailyLimitDialog({
  initial,
  onClose,
  onSave,
  open,
  saving,
}: {
  initial: number;
  onClose: () => void;
  onSave: (value: number) => void;
  open: boolean;
  saving: boolean;
}) {
  const [value, setValue] = useState(String(initial));
  const parsed = Number(value);
  const valid =
    value.trim() !== "" &&
    Number.isInteger(parsed) &&
    parsed >= 1 &&
    parsed <= 1440;
  return (
    <Dialog
      onOpenChange={(next) => (next ? setValue(String(initial)) : onClose())}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Daily limit</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 gap-2">
          <Label htmlFor="check-in-daily-limit">Looks per person per day</Label>
          <Input
            id="check-in-daily-limit"
            inputMode="numeric"
            onChange={(event) => setValue(event.target.value)}
            value={value}
          />
          <p className="text-muted-foreground text-xs">
            24 is once an hour. A Chief of Staff's round counts once, with every
            Bot that looks in it. Run now has the same number again. Skipped
            looks don't count.
          </p>
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={!valid || saving}
            onClick={() => onSave(parsed)}
            size="sm"
            type="button"
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
