import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { connectorNames } from "@/components/bot-profile/access";
import { BotFindings } from "@/components/bot-profile/bot-findings";
import { useBotPlugins } from "@/components/bot-profile/use-bot-reads";
import { HeldWhy } from "@/components/chief-of-staff/held-why";
import {
  RaiseAnywayAction,
  useRaiseAnyway,
} from "@/components/chief-of-staff/raise-anyway";
import {
  IconBulb,
  IconChevronRight,
  IconInfoCircle,
  IconPlus,
  IconRadar,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
import {
  lastCheckInLine,
  lastCheckInState,
  lastCheckInTone,
  type ProactivityOff,
  useProactivityOff,
} from "@/components/suggestions/proactive-panel";
import { PausedNotice } from "@/components/suggestions/proactivity-page";
import { SuggestionRow } from "@/components/suggestions/suggestion-row";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { countLabel } from "@/lib/agents/bot-summaries";
import type { AgentProfile } from "@/lib/agents/queries";
import { botAppsQueryOptions } from "@/lib/app-access/queries";
import { type BotLooking, lookingLine } from "@/lib/bot-proactivity/looking";
import { setProactiveMutationOptions } from "@/lib/bot-proactivity/mutations";
import {
  botChecks,
  isProactive,
  learnedLines,
  scheduleLine,
} from "@/lib/bot-proactivity/queries";
import {
  type ClosedItem,
  chiefOfStaffClosedQueryOptions,
  chiefOfStaffCoverageQueryOptions,
  chiefOfStaffQueryOptions,
} from "@/lib/chief-of-staff/queries";
import { useEventWakeUps, useRedesign } from "@/lib/deployment/queries";
import { useCoordinatorWords } from "@/lib/inbox/design-words";
import { stopIfReadOnly } from "@/lib/licence/read-only";
import { failureSaid } from "@/lib/load-failure";
import {
  type ProactiveSetting,
  proactiveSettingsQueryOptions,
  proactiveSuggestionsQueryOptions,
  proactivityNoteQueryOptions,
  watchedSubject,
} from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  NotReadYet,
  type SettingRead,
  ValueUnknownLine,
  valueUnknown,
} from "@/lib/value-unknown";
import { queryClient } from "@/query-client";
import { useOpensPage } from "./in-panel";
import { RecentLooks } from "./recent-looks";
import { useBotLookingRead } from "./use-bot-looking";
import { WakesWhenRows } from "./wakes-when";

const REPORTS_UNREAD =
  "Couldn't load who this Bot reports to. Try again in a moment.";
const RAISED_UNREAD = "Couldn't load what it raised. Try again in a moment.";

/**
 * A Bot's Proactivity tab: everything about how this Bot watches and tells you, on one screen.
 * Proactivity is what tells you; Routines is what does work (`docs/proactivity.md`).
 *
 * Status, then who it reports to, what it watches, when it looks, what it raised, what it has
 * learned and its recent looks. Each setting is here or on a screen this tab opens, and nowhere
 * else (`tests/bot-proactivity-tab.test.tsx`). Laid out as Duet lays out an agent: what
 * it watches and when it wakes beside what it found, with Grok Bot's event wake-ups and a plain-words
 * condition under When it looks.
 */
export function ProactivityTab({ agent }: { agent: AgentProfile }) {
  const settings = useQuery(proactiveSettingsQueryOptions());
  const off = useProactivityOff();
  const { looking, pause, asks: asksPause } = useBotLookingRead(agent.id);
  const checks = botChecks(settings.data, agent.id);
  const on = isProactive(checks);
  // The new design lists what it raised as its Findings, each with where it stands.
  const redesign = useRedesign();
  return (
    // Inside the Bot page's frame, which its other tabs share: the rows say all they hold here.
    <div className={cn("contents", WHOLE_ROWS)}>
      {/*
       * The notice and the Status row read the one answer (`useBotLooking`), so they never disagree.
       * Off for all the person's Bots says so first and alone: a pause for this Bot means nothing
       * until proactivity is back on, and Turn back on couldn't turn it on.
       */}
      {looking?.state === "paused" ? <PausedNotice agentId={agent.id} /> : null}
      <OffNotice off={off} />
      <StatusSection
        agent={agent}
        checks={checks}
        looking={looking}
        pause={asksPause ? pause : undefined}
        read={settings}
      />
      {settings.isSuccess && !on ? null : settings.isSuccess ? (
        <>
          <ReportsToSection agent={agent} />
          <WatchesSection agent={agent} checks={checks} />
          <WhenItLooksSection agent={agent} checks={checks} />
          {redesign ? <BotFindings botId={agent.id} /> : null}
          <RaisedSection agent={agent} checks={checks} openRows={!redesign} />
        </>
      ) : null}
      <LearnedSection agentId={agent.id} />
      {settings.isSuccess && checks.length > 0 ? (
        <RecentLooks agent={agent} checks={checks} />
      ) : null}
    </div>
  );
}

/**
 * Who turned proactivity off for all the person's Bots, when it is off: their admin, whose choice is
 * only said, or they themselves, with the way back beside it. No Bot of theirs looks meanwhile.
 */
function OffNotice({ off }: { off: ProactivityOff }) {
  if (off === null) return null;
  const byAdmin = off === "admin";
  return (
    <Alert className="mt-6" data-slot="proactivity-off" variant="warning">
      <IconInfoCircle />
      <AlertTitle>
        {byAdmin
          ? "Your admin turned off proactivity for you."
          : "You turned off proactivity for all your Bots."}
      </AlertTitle>
      <AlertDescription>
        {byAdmin
          ? "This Bot doesn't look until they turn it back on."
          : "This Bot doesn't look until you turn it back on in Notifications."}
      </AlertDescription>
      {byAdmin ? null : (
        <AlertAction>
          <Button
            render={(props) => <Link to="/settings/notifications" {...props} />}
            size="sm"
            variant="outline"
          >
            Notifications
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}

/**
 * Status: one switch, Proactive, described in the present tense. Off, the rest of the tab gives way
 * to what turning it on does. While proactivity is off for all the person's Bots, by their admin or
 * by them, the switch can't be pressed: the notice above says who and how to change it.
 */
function StatusSection({
  agent,
  checks,
  looking,
  pause,
  read,
}: {
  agent: AgentProfile;
  checks: ProactiveSetting[];
  /** Whether it looks now, and if not why: the sentence under the switch. */
  looking: BotLooking | null;
  /** Whether it is paused, where that is asked: the sentence waits for it, never guesses it. */
  pause: SettingRead | undefined;
  read: SettingRead & { isPending: boolean; error: Error | null };
}) {
  const off = useProactivityOff();
  const words = useCoordinatorWords();
  const toggle = useMutation(setProactiveMutationOptions(queryClient));
  const on = isProactive(checks);
  const turn = (next: boolean) => {
    // Turning it off is always open; on, it would start work that can't run.
    if (next && stopIfReadOnly()) return;
    toggle.mutate({ botId: agent.id, on: next, checks });
  };
  return (
    <PageSection title="Status">
      {read.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading whether this Bot is proactive"
          read={read}
          said="Couldn't load your proactivity settings. Try again in a moment."
        />
      ) : read.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(read.error)}
        </p>
      ) : (
        <>
          <PageRows>
            <Item data-proactivity-setting="proactive" size="sm">
              <ItemContent>
                <ItemTitle>Proactive</ItemTitle>
                {pause && pause.data === undefined ? (
                  <NotReadYet
                    loading="Loading whether this Bot is looking"
                    read={pause}
                    said="Couldn't load whether this Bot is paused. Try again in a moment."
                    shape="line"
                  />
                ) : (
                  <ItemDescription
                    className="line-clamp-none"
                    data-looking={looking?.state}
                  >
                    {looking ? lookingLine(looking, words) : ""}
                  </ItemDescription>
                )}
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label="Proactive"
                  checked={on}
                  disabled={toggle.isPending || off !== null}
                  onCheckedChange={turn}
                />
              </ItemActions>
            </Item>
          </PageRows>
          {toggle.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {failureSaid(toggle.error)}
            </p>
          ) : null}
          {on ? null : (
            <PageEmpty
              action={
                off === null ? (
                  <Button
                    disabled={toggle.isPending}
                    onClick={() => turn(true)}
                    size="sm"
                    variant="outline"
                  >
                    {toggle.isPending ? "Turning on…" : "Turn on"}
                  </Button>
                ) : null
              }
              icon={IconRadar}
              title="Proactivity is off for this Bot"
            >
              Turned on, it reads through the connectors it can use and tells
              you when something there needs you. It only reads.
            </PageEmpty>
          )}
        </>
      )}
    </PageSection>
  );
}

/**
 * Reports to: whether what it finds goes to the person's Chief of Staff, which decides what to bring
 * them, or straight to them. A summary and a chevron to its own screen. Not shown on the Chief of
 * Staff itself, which reports to nobody.
 */
function ReportsToSection({ agent }: { agent: AgentProfile }) {
  const state = useQuery(chiefOfStaffQueryOptions());
  const chiefOfStaff = state.data?.chiefOfStaff;
  const coverage = useQuery({
    ...chiefOfStaffCoverageQueryOptions(),
    enabled: Boolean(chiefOfStaff),
  });
  const words = useCoordinatorWords();
  const opens = useOpensPage();
  /*
   * Not drawn on the Chief of Staff itself, which isn't known until this is read: nothing while it
   * is on its way, and the section's line once it can't be read (offline, asked again, failed).
   */
  if (state.data === undefined)
    return valueUnknown(state) ? (
      <PageSection title="Reports to">
        <ValueUnknownLine className="mt-4" read={state} said={REPORTS_UNREAD} />
      </PageSection>
    ) : null;
  if (chiefOfStaff?.botId === agent.id) return null;
  // Which way it reports is its place in the coverage list: never the default before that answers.
  const coverageUnread = Boolean(chiefOfStaff) && coverage.data === undefined;
  const covered = coverage.data?.find((bot) => bot.botId === agent.id);
  // A Bot the list doesn't hold yet joins switched on and reporting, as the server does.
  const reports =
    Boolean(chiefOfStaff) &&
    (covered === undefined || (covered.enabled && covered.route === "reports"));
  return (
    <PageSection title="Reports to">
      <PageRows>
        <Item
          data-opens-setting="reports-to"
          render={opens(
            "reportsTo",
            <Link
              params={{ agentId: agent.id }}
              to="/bots/$agentId/proactivity/reports-to"
            />,
          )}
          size="sm"
        >
          <ItemContent>
            {coverageUnread ? (
              <NotReadYet
                loading="Loading who this Bot reports to"
                read={coverage}
                said={REPORTS_UNREAD}
                shape="line"
              />
            ) : (
              <>
                <ItemTitle>
                  {reports ? words.reportsTitle : "Reaches you directly"}
                </ItemTitle>
                <ItemDescription>
                  {reports
                    ? words.reportsLine
                    : chiefOfStaff
                      ? "It tells you itself."
                      : words.directNoneLine}
                </ItemDescription>
              </>
            )}
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}

/**
 * What it watches: its focuses, each a proactive check on one thing with what to look for there,
 * opening that check's own page; Add focus; and the apps it can read, which is what it looks with.
 * A Bot connected at an AG-UI address looks with its own agent even with no app OpenBot can see.
 */
function WatchesSection({
  agent,
  checks,
}: {
  agent: AgentProfile;
  checks: ProactiveSetting[];
}) {
  const plugins = useBotPlugins(agent.id);
  // Each app by the name its Apps page gives it; the grants alone carry only its key.
  const named = useQuery(botAppsQueryOptions(agent.id));
  // Named as its Apps page names them once that answers; a failed names read leaves their keys.
  const namesRead = named.data !== undefined || named.isError;
  const apps =
    plugins.data && namesRead ? connectorNames(plugins.data, named.data) : null;
  const opens = useOpensPage();
  const addFocus = (
    <Button
      render={opens(
        "addFocus",
        <Link
          params={{ agentId: agent.id }}
          to="/bots/$agentId/proactivity/focuses/new"
        />,
      )}
      size="sm"
      variant="ghost"
    >
      <IconPlus />
      Add focus
    </Button>
  );
  const focuses = checks.filter((check) =>
    watchedSubject(check.subject, agent.name),
  );
  return (
    <PageSection action={addFocus} title="What it watches">
      <PageRows>
        {checks.map((check, index) => (
          <Fragment key={check.id}>
            {index > 0 ? <Separator /> : null}
            <FocusRow agent={agent} check={check} />
          </Fragment>
        ))}
        <Separator />
        <Item
          render={
            <Link params={{ agentId: agent.id }} to="/bots/$agentId/apps" />
          }
          size="sm"
        >
          <ItemContent>
            <ItemTitle>Connectors</ItemTitle>
            {apps === null ? (
              <NotReadYet
                loading="Loading its connectors"
                read={plugins.data === undefined ? plugins : named}
                said="Couldn't load its connectors. Try again in a moment."
                shape="line"
              />
            ) : (
              <ItemDescription>
                {apps.length > 0
                  ? apps.join(", ")
                  : agent.endpoint
                    ? "None OpenBot can see. It looks with its own agent's data."
                    : "No connectors yet. It has nothing to read."}
              </ItemDescription>
            )}
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
      {focuses.length === 0 ? (
        <PageEmpty icon={IconBulb} title="Tell it what to watch">
          It looks at everything it can read. Add a focus, like an inbox or a
          document, and what to look for there.
        </PageEmpty>
      ) : null}
    </PageSection>
  );
}

/**
 * One focus: what it watches and what it looks for there, opening its own page.
 *
 * A last look that was skipped, couldn't finish, or that OpenBot stopped says so on a line of its own,
 * with the server's why (`lastCheckInLine`), as the check's own page does: a stop is something to act
 * on, never only "failed". `data-last-check` carries where it stands ("stopped" for a stop).
 */
function FocusRow({
  agent,
  check,
}: {
  agent: AgentProfile;
  check: ProactiveSetting;
}) {
  const subject = watchedSubject(check.subject, agent.name);
  const last = check.lastRun;
  const lastLine =
    last?.outcome === "failed" || last?.outcome === "skipped"
      ? lastCheckInLine(last)
      : null;
  const opens = useOpensPage();
  return (
    <Item
      data-opens-setting="focus"
      render={opens(
        "focus",
        <Link
          params={{ checkInId: check.id }}
          search={{ agentId: agent.id }}
          to="/routines/check-ins/$checkInId"
        />,
        check.id,
      )}
      size="sm"
    >
      <ItemContent>
        <ItemTitle>{subject || "Everything it can read"}</ItemTitle>
        <ItemDescription>
          {[
            check.focus ? `Looks for: ${check.focus}` : null,
            check.enabled ? null : "Off",
          ]
            .filter(Boolean)
            .join(" · ") || "Anything that needs you"}
        </ItemDescription>
        {lastLine ? (
          <ItemDescription
            className={lastCheckInTone(last)}
            data-last-check={lastCheckInState(last)}
          >
            {lastLine}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/**
 * When it looks: its schedule (the Chief of Staff's, or its own), and Wakes when, the app events that
 * wake it between looks, each with its plain-words condition, and Add event.
 */
function WhenItLooksSection({
  agent,
  checks,
}: {
  agent: AgentProfile;
  checks: ProactiveSetting[];
}) {
  const events = useEventWakeUps();
  const words = useCoordinatorWords();
  const opens = useOpensPage();
  return (
    <PageSection
      action={
        events ? (
          <Button
            render={opens(
              "addEvent",
              <Link
                params={{ agentId: agent.id }}
                to="/bots/$agentId/proactivity/events/new"
              />,
            )}
            size="sm"
            variant="ghost"
          >
            <IconPlus />
            Add event
          </Button>
        ) : null
      }
      title="When it looks"
    >
      <PageRows>
        <Item
          data-opens-setting="schedule"
          render={opens(
            "schedule",
            <Link
              params={{ agentId: agent.id }}
              to="/bots/$agentId/proactivity/schedule"
            />,
          )}
          size="sm"
        >
          <ItemContent>
            <ItemTitle>Schedule</ItemTitle>
            <ItemDescription>{scheduleLine(checks, words)}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
        <WakesWhenRows agent={agent} checks={checks} />
      </PageRows>
    </PageSection>
  );
}

/**
 * What it raised, each with its fate: its open items, with Work on it, Useful, Not useful and
 * dismiss, as on the Bots page; then, for a Bot that reports to the Chief of Staff, everything the
 * Chief of Staff closed of what it raised in the last 30 days, newest first: raised to the person
 * (opening Tasks, where it is) or held back, with why. Every outcome, as What it closed lists it.
 */
function RaisedSection({
  agent,
  checks,
  openRows = true,
}: {
  agent: AgentProfile;
  checks: ProactiveSetting[];
  /**
   * Whether to list its open items here. In the new design they are in its Findings list
   * (bot-profile/bot-findings.tsx), so this keeps only what the Chief of Staff closed of them.
   */
  openRows?: boolean;
}) {
  const suggestions = useQuery({
    ...proactiveSuggestionsQueryOptions(),
    enabled: openRows,
  });
  const state = useQuery(chiefOfStaffQueryOptions());
  const closed = useQuery({
    ...chiefOfStaffClosedQueryOptions(agent.id),
    enabled: Boolean(state.data?.chiefOfStaff),
  });
  const open = openRows
    ? (suggestions.data ?? []).filter(
        (suggestion) => suggestion.botId === agent.id,
      )
    : [];
  /*
   * What the Chief of Staff closed is known once it is read, or once there is no Chief of Staff:
   * before that, "Nothing it raised is waiting on you" would be a guess.
   */
  const closedRead =
    state.data === undefined
      ? state
      : state.data.chiefOfStaff && closed.data === undefined
        ? closed
        : null;
  const weighed = closed.data ?? [];
  const words = useCoordinatorWords();
  if (!openRows && closedRead)
    return valueUnknown(closedRead) ? (
      <PageSection title="What it raised">
        <ValueUnknownLine
          className="mt-4"
          read={closedRead}
          said={RAISED_UNREAD}
        />
      </PageSection>
    ) : null;
  if (!openRows && weighed.length === 0) return null;
  return (
    <PageSection
      count={open.length + weighed.length || undefined}
      title="What it raised"
    >
      {openRows && suggestions.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading what it raised"
          read={suggestions}
          rows={2}
          said={RAISED_UNREAD}
        />
      ) : openRows && suggestions.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(suggestions.error)}
        </p>
      ) : closedRead ? (
        <NotReadYet
          className="mt-4"
          loading="Loading what it raised"
          read={closedRead}
          rows={2}
          said={RAISED_UNREAD}
        />
      ) : open.length === 0 && weighed.length === 0 ? (
        <p className="mt-2 text-muted-foreground text-sm">
          Nothing it raised is waiting on you.
        </p>
      ) : (
        <PageRows>
          {open.map((suggestion, index) => (
            <Fragment key={suggestion.id}>
              {index > 0 ? <Separator /> : null}
              <SuggestionRow
                botName={agent.name}
                inGroup
                setting={checks.find(
                  (check) => check.id === suggestion.checkInId,
                )}
                suggestion={suggestion}
              />
            </Fragment>
          ))}
          {weighed.map((one, index) => (
            <Fragment key={one.item.id}>
              {open.length > 0 || index > 0 ? <Separator /> : null}
              {one.outcome === "raised" ? (
                <Item
                  data-row="raised-to-you"
                  render={<Link to="/chief-of-staff/tasks" />}
                  size="sm"
                >
                  <ItemContent>
                    <ItemTitle>{one.item.title}</ItemTitle>
                    <ItemDescription>
                      {words.raisedBy} · {relativeTime(one.closedAt)}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <IconChevronRight className="size-4 text-muted-foreground" />
                  </ItemActions>
                </Item>
              ) : (
                <HeldRow entry={one} heldBy={words.heldBy} />
              )}
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/**
 * Something it raised that the checks across Bots held back: the finding's own title, who held it and
 * when, why beneath, and Raise anyway, as Activity lists it (`HeldBackRow`). Raised once the person
 * raised it anyway.
 */
function HeldRow({ entry, heldBy }: { entry: ClosedItem; heldBy: string }) {
  const raise = useRaiseAnyway();
  return (
    <Item data-row="held-back" size="sm">
      <ItemContent>
        <ItemTitle>{entry.item.title}</ItemTitle>
        <ItemDescription>
          {heldBy} · {relativeTime(entry.closedAt)}
          {raise.error ? (
            <span className="block text-destructive" role="alert">
              {failureSaid(raise.error)}
            </span>
          ) : null}
        </ItemDescription>
        <HeldWhy why={entry.why} />
      </ItemContent>
      <ItemActions>
        <RaiseAnywayAction
          itemId={entry.item.id}
          raise={raise}
          raised={entry.raisedAsItemId !== null}
        />
      </ItemActions>
    </Item>
  );
}

/**
 * What it has learned: how many points, and a chevron to the note on a screen of its own, where the
 * person reads and rewrites it (a free-text field gets its own screen).
 */
function LearnedSection({ agentId }: { agentId: string }) {
  const note = useQuery(proactivityNoteQueryOptions(agentId));
  const opens = useOpensPage();
  return (
    <PageSection title="What it has learned">
      <PageRows>
        <Item
          data-opens-setting="learned"
          render={opens(
            "learned",
            <Link
              params={{ agentId }}
              to="/bots/$agentId/proactivity/learned"
            />,
          )}
          size="sm"
        >
          <ItemContent>
            <ItemTitle>
              {note.data
                ? countLabel(
                    learnedLines(note.data.content).length,
                    "thing learned",
                    "things learned",
                    "Nothing learned yet",
                  )
                : "What it has learned"}
            </ItemTitle>
            <ItemDescription>
              What is and isn't worth raising for you. It reads this every time
              it looks.
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
