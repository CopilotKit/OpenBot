import { Redirect, router, Stack, useLocalSearchParams } from "expo-router";
import { type ReactNode, useState } from "react";
import { View } from "react-native";
import { ME, ORGANIZATION_ID } from "../src/api";
import {
  setUpChiefOfStaff,
  updateChiefOfStaffApps,
  updateChiefOfStaffCoverage,
  updateChiefOfStaffSchedule,
} from "../src/api/generated/chief-of-staff/chief-of-staff";
import type {
  ChiefOfStaff,
  ChiefOfStaffCoverageChange,
  ChiefOfStaffCoveredBot,
} from "../src/api/generated/model";
import { updateMorningBriefSettings } from "../src/api/generated/tasks/tasks";
import { authClient } from "../src/auth";
import {
  CHECKS_PART_TITLES,
  CHECKS_PARTS,
  type ChecksPart,
  checksPart,
} from "../src/checks-words";
import {
  CoverageRows,
  ProactivityOffNotice,
  BriefPausedNotice,
  ScheduleRow,
  TimeZoneNotice,
  useBriefPause,
} from "../src/chief-of-staff";
import {
  EmptyState,
  Notice,
  PrimaryButton,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
  Toggle,
} from "../src/components";
import {
  IconCheck,
  IconClock,
  IconEyeOff,
  IconFileText,
  IconInbox,
  IconLayoutGrid,
  IconPlug,
  IconRadar,
  IconRefresh,
  IconSunrise,
  IconUsersGroup,
} from "../src/icons";
import { usePersonZone } from "../src/person-clock";
import {
  briefLine,
  closedLine,
  DEFAULT_SCHEDULE_MINUTES,
  firstLine,
  instructionsTitle,
  lastRunLine,
  NEW_BOTS_JOIN,
  nextLookLine,
  scheduleToSend,
} from "../src/proactivity";
import { KINDS, queries } from "../src/queries";
import { readAgain } from "../src/query-client";
import { useAction } from "../src/use-action";
import { useChecksWords } from "../src/use-checks-words";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";
import { useRedesign } from "../src/use-redesign";

/**
 * The Chief of Staff, as the web app's page: setting it up while there is none, and its page once there is. Opened
 * from Notifications in Settings and from its own Bot's page.
 */
export default function ChiefOfStaffScreen() {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);
  const state = useLoad(queries.chiefOfStaff(), signedIn);
  const coverage = useLoad(queries.chiefOfStaffCoverage(), signedIn);
  const pull = usePull(state.refresh, coverage.refresh);
  // In the new design it is Checks across Bots, whatever its Bot is called (Settings → Notifications → Checks across
  // Bots); today's app names it after its Bot.
  const redesign = useRedesign(signedIn).on;
  const words = useChecksWords(signedIn);
  // In the new design each summary row opens its part on a screen of its own (`?part=`), as the design draws them.
  const asked = useLocalSearchParams<{ part?: string }>().part;
  const part = redesign ? checksPart(asked) : null;
  if (!session && !isPending) return <Redirect href="/" />;
  const set = state.data?.chiefOfStaff;
  const off = state.data?.off ?? null;
  return (
    <ScrollScreen
      refreshing={pull.refreshing}
      onRefresh={pull.onRefresh}
      className="gap-6"
    >
      <Stack.Screen
        options={{
          title: part
            ? CHECKS_PART_TITLES[part]
            : (!redesign && set?.name) || words.title,
        }}
      />
      <Notice message={state.error} />
      {state.data === undefined ? null : set ? (
        <Overview
          chiefOfStaff={set}
          off={off}
          coverage={coverage}
          refresh={state.refresh}
          part={part}
        />
      ) : (
        <SetUp off={off} coverage={coverage} />
      )}
    </ScrollScreen>
  );
}

type CoverageLoad = {
  data?: ChiefOfStaffCoveredBot[];
  error?: string;
  refresh: () => Promise<void>;
};

/** What it is, said under the title before setup and after. */
function WhatItIs() {
  const words = useChecksWords();
  return (
    <View className="gap-2 px-1">
      <Text className="text-[15px] leading-[21px]">{words.whatItIs}</Text>
      <Text tone="muted" className="text-sm leading-5">
        {words.whatItDoes}
      </Text>
    </View>
  );
}

/**
 * Setting it up: every Bot the person uses, each switched on and reporting to it, for them to change before they press
 * Set up, which sends only what differs. Then its conversation opens, where its first look runs live and ends with
 * what it can take care of.
 */
function SetUp({
  off,
  coverage,
}: {
  off: string | null;
  coverage: CoverageLoad;
}) {
  const action = useAction();
  const redesign = useRedesign().on;
  const words = useChecksWords();
  const [changes, setChanges] = useState<
    ReadonlyMap<string, ChiefOfStaffCoverageChange>
  >(new Map());
  // What the person picked, or null while they leave it on the server's default (DEFAULT_SCHEDULE_MINUTES).
  const [picked, setPicked] = useState<number | null>(null);
  const locked = off !== null || Boolean(action.busy);
  const bots = coverage.data ?? [];

  const pick = (bot: ChiefOfStaffCoveredBot) => {
    const change = changes.get(bot.botId);
    return {
      enabled: change?.enabled ?? bot.enabled,
      route: change?.route ?? bot.route,
    };
  };
  const change = (
    bot: ChiefOfStaffCoveredBot,
    next: Partial<ChiefOfStaffCoverageChange>,
  ) =>
    setChanges((current) => {
      const merged = { ...current.get(bot.botId), ...next, botId: bot.botId };
      // Back to how it was offered is no change at all.
      const same =
        (merged.enabled ?? bot.enabled) === bot.enabled &&
        (merged.route ?? bot.route) === bot.route;
      const out = new Map(current);
      if (same) out.delete(bot.botId);
      else out.set(bot.botId, merged);
      return out;
    });
  const submit = () =>
    void action.run("setUp", async () => {
      const state = await setUpChiefOfStaff(ORGANIZATION_ID, ME, {
        coverage: [...changes.values()],
      });
      const made = state.chiefOfStaff;
      /*
       * The phone talks to OpenBots of many versions, and one from before schedules refuses a set-up that names one.
       * So the schedule is set on its own, once the answer shows the server has one (`intervalMinutes`), and only
       * when the person picked one other than what set-up gave (`scheduleToSend`).
       */
      const intervalMinutes = scheduleToSend(picked, made?.intervalMinutes);
      if (intervalMinutes !== undefined)
        await updateChiefOfStaffSchedule(ORGANIZATION_ID, ME, {
          intervalMinutes,
        });
      readAgain(KINDS.needsYou);
      // In the new design the checks are no Bot to talk to: the page stays, now set up, and what they find lands in the
      // Inbox. Today's design opens its conversation, where its first look runs live.
      if (made && !redesign)
        router.replace({
          pathname: "/conversation",
          params: { channelId: made.conversationId, agentId: made.botId },
        });
    });
  const on = bots.filter((bot) => pick(bot).enabled).length;

  return (
    <>
      <WhatItIs />
      <ProactivityOffNotice off={off} />
      <Section title="Schedule">
        <Rows iconless>
          <ScheduleRow
            minutes={picked ?? DEFAULT_SCHEDULE_MINUTES}
            disabled={locked}
            onPick={setPicked}
            {...(redesign ? { title: CHECKS_PARTS.frequency } : {})}
          />
        </Rows>
      </Section>
      <Section
        title={
          redesign
            ? `${CHECKS_PARTS.bots}${coverage.data ? ` · ${on}` : ""}`
            : coverage.data
              ? `Bots it covers · ${on}`
              : "Bots it covers"
        }
      >
        <Text tone="muted" className="px-1 text-sm">
          {NEW_BOTS_JOIN}
        </Text>
        <Notice message={coverage.error} />
        {coverage.data && bots.length === 0 ? (
          <EmptyState
            icon={IconUsersGroup}
            title="No Bots yet"
            description="Bots you start using join here, switched on."
          />
        ) : (
          <CoverageRows
            bots={bots}
            disabled={locked}
            pick={pick}
            onEnabled={(bot, enabled) => change(bot, { enabled })}
            onRoute={(bot, route) => change(bot, { route })}
          />
        )}
      </Section>
      <Notice message={action.error} />
      <PrimaryButton disabled={locked || !coverage.data} onPress={submit}>
        {action.busy ? "Setting up…" : redesign ? words.setUp : "Set up"}
      </PrimaryButton>
    </>
  );
}

/**
 * The morning brief (getMorningBriefSettings) and the person's apps the Chief of Staff reads (listChiefOfStaffApps),
 * each where the server has it: the brief's switch with its time and days, and a switch for each app, read-only to it
 * whatever is switched. An OpenBot from before either answers null for it, and its section is left off.
 */
function BriefAndApps({ off }: { off: string | null }) {
  return (
    <>
      <MorningBrief off={off} section="Morning brief" />
      <Connectors off={off} title="Connectors it reads from" />
    </>
  );
}

/** A switch that saves as it changes: it follows the press while it saves, and what the server saved after. */
function useSwitchSave() {
  const action = useAction();
  const [pressed, setPressed] = useState<Record<string, boolean>>({});
  const save = (
    key: string,
    on: boolean,
    work: () => Promise<unknown>,
    reread: () => Promise<void>,
  ) =>
    void action.run(key, async () => {
      setPressed((all) => ({ ...all, [key]: on }));
      try {
        await work();
        await reread();
        readAgain(KINDS.needsYou);
      } finally {
        setPressed(({ [key]: _, ...rest }) => rest);
      }
    });
  return { action, pressed, save };
}

/**
 * The morning brief's switch, its time and days, and the notice of another zone, where the server has one: in a
 * section of its own (`section`, today's design), or inside the one it sits in (the new design's Schedule).
 */
function MorningBrief({
  off,
  section,
  lead,
}: {
  off: string | null;
  section?: string;
  /** A row drawn first in the brief's group: the new design's Check frequency, one group with it. */
  lead?: ReactNode;
}) {
  const { action, pressed, save } = useSwitchSave();
  const briefLoad = useLoad(queries.morningBrief());
  const brief = briefLoad.data;
  const locked = off === "admin" || Boolean(action.busy);
  const enabled = pressed.brief ?? brief?.enabled ?? false;
  // Its Chief of Staff paused itself: the brief is on, but none comes until it is turned back on.
  const paused = useBriefPause() !== null && enabled;
  const parts = (
    <>
      <Notice message={briefLoad.error} />
      {brief ? null : lead ? <Rows>{lead}</Rows> : null}
      {brief ? (
        <>
          <Rows>
            {lead}
            <Row
              icon={IconSunrise}
              title="Morning brief"
              description={
                paused
                  ? `${briefLine(brief)}. Paused.`
                  : `${briefLine(brief)}, in its chat, with a notification.`
              }
              trailing={
                <Toggle
                  label="Morning brief"
                  value={enabled}
                  disabled={locked}
                  onValueChange={(on) =>
                    save(
                      "brief",
                      on,
                      () =>
                        updateMorningBriefSettings(ORGANIZATION_ID, ME, {
                          enabled: on,
                        }),
                      briefLoad.refresh,
                    )
                  }
                />
              }
            />
          </Rows>
          <BriefPausedNotice enabled={enabled} />
          <TimeZoneNotice
            kept={brief.timeZone}
            disabled={locked}
            onUpdate={(timeZone) =>
              void action.run("timeZone", async () => {
                await updateMorningBriefSettings(ORGANIZATION_ID, ME, {
                  timeZone,
                });
                await briefLoad.refresh();
                readAgain(KINDS.needsYou);
              })
            }
          />
        </>
      ) : null}
      <Notice message={action.error} />
    </>
  );
  if (!section) return parts;
  return brief || briefLoad.error ? (
    <Section title={section}>{parts}</Section>
  ) : null;
}

/** A switch for each app the person connected, read-only to the checks whatever is switched, where the server has them. */
function Connectors({ off, title }: { off: string | null; title?: string }) {
  const { action, pressed, save } = useSwitchSave();
  const words = useChecksWords();
  const appsLoad = useLoad(queries.chiefOfStaffApps());
  const apps = appsLoad.data;
  const locked = off === "admin" || Boolean(action.busy);
  if (!apps) return <Notice message={appsLoad.error} />;
  return (
    <Section title={title}>
      <Text tone="muted" className="px-1 text-sm">
        It only reads them, to catch what no one Bot is watching. Anything it
        suggests asks you first.
      </Text>
      {apps.length ? (
        <Rows>
          {apps.map((app) => (
            <Row
              key={app.appId}
              icon={IconPlug}
              title={app.name}
              description={
                app.needsReconnect
                  ? "Reconnect your account under Connectors in Account."
                  : undefined
              }
              trailing={
                <Toggle
                  label={`Read ${app.name}`}
                  value={pressed[`app:${app.appId}`] ?? app.enabled}
                  disabled={locked}
                  onValueChange={(on) =>
                    save(
                      `app:${app.appId}`,
                      on,
                      () =>
                        updateChiefOfStaffApps(ORGANIZATION_ID, ME, {
                          apps: [{ appId: app.appId, enabled: on }],
                        }),
                      appsLoad.refresh,
                    )
                  }
                />
              }
            />
          ))}
        </Rows>
      ) : (
        <Text tone="muted" className="px-1 text-sm">
          {words.readsFrom}
        </Text>
      )}
      <Notice message={action.error} />
    </Section>
  );
}

/**
 * Its page once set up: its conversation, when it last looked and looks next, its instructions, the Bots it covers
 * (each change saved at once, as a switch is), what it has learned, and what it closed of what the Bots reported.
 */
export function Overview({
  chiefOfStaff,
  off,
  coverage,
  refresh,
  part = null,
}: {
  chiefOfStaff: ChiefOfStaff;
  off: string | null;
  coverage: CoverageLoad;
  /** Read the Chief of Staff again, as its schedule was saved. */
  refresh: () => Promise<void>;
  /** In the new design, the part a summary row opened, or null for the summary. */
  part?: ChecksPart | null;
}) {
  const action = useAction();
  const words = useChecksWords();
  const redesign = useRedesign().on;
  const instructions = useLoad(queries.chiefOfStaffInstructions());
  const closed = useLoad(queries.closedItems());
  // Its looks on the person's own kept clock, the morning brief's, named when the phone keeps another.
  const zone = usePersonZone();
  const [pending, setPending] = useState<ChiefOfStaffCoverageChange>();
  const bots = coverage.data ?? [];
  const said = instructions.data;
  const raised = (closed.data ?? []).filter(
    (one) => one.outcome === "raised",
  ).length;

  const pick = (bot: ChiefOfStaffCoveredBot) => {
    const change = pending?.botId === bot.botId ? pending : undefined;
    return {
      enabled: change?.enabled ?? bot.enabled,
      route: change?.route ?? bot.route,
    };
  };
  const update = (change: ChiefOfStaffCoverageChange) =>
    void action.run("coverage", async () => {
      setPending(change);
      try {
        await updateChiefOfStaffCoverage(ORGANIZATION_ID, ME, {
          bots: [change],
        });
        await coverage.refresh();
        readAgain(KINDS.needsYou);
      } finally {
        setPending(undefined);
      }
    });
  const nameOf = (botId: string) =>
    bots.find((bot) => bot.botId === botId)?.name ?? "A Bot";
  // The pick shows while it is saved, and what the server saved after.
  const [picked, setPicked] = useState<number>();
  const schedule = picked ?? chiefOfStaff.intervalMinutes;
  const changeSchedule = (intervalMinutes: number) =>
    void action.run("schedule", async () => {
      setPicked(intervalMinutes);
      try {
        await updateChiefOfStaffSchedule(ORGANIZATION_ID, ME, {
          intervalMinutes,
        });
        await refresh();
        // The Bots that report to it look on this schedule: what shows their check-ins is read again too.
        readAgain(KINDS.needsYou);
      } finally {
        setPicked(undefined);
      }
    });

  if (redesign) {
    const locked = off === "admin" || Boolean(action.busy);
    const covering = bots.filter((bot) => pick(bot).enabled).length;
    const held = (closed.data ?? []).filter((one) => one.outcome !== "raised");
    const closedRow = (entry: NonNullable<typeof closed.data>[number]) => (
      <Row
        key={entry.item.id}
        icon={entry.outcome === "raised" ? IconCheck : IconEyeOff}
        title={entry.item.title}
        description={`${nameOf(entry.item.botId)} · ${closedLine(entry, new Date(), zone)}`}
        onPress={
          entry.raisedAsItemId
            ? () =>
                router.push({
                  pathname: "/check-in-item",
                  params: { itemId: entry.raisedAsItemId ?? "" },
                })
            : undefined
        }
      />
    );
    /*
     * CHECKS ACROSS BOTS, the new design's (check-settings-phone): a summary row for each part, the schedule, what is
     * checked, then what the checks did, each opening its part on a screen of its own (`part`). Nothing here opens the
     * coordinator's conversation or picks which Bot runs the checks: its work lands in the Inbox, and its Bot is in no
     * list (../src/coordinator.ts).
     */
    const open = (to: ChecksPart) => () =>
      router.push({ pathname: "/chief-of-staff", params: { part: to } });
    if (part === "bots")
      return (
        <Section>
          <Text tone="muted" className="px-1 text-sm">
            {NEW_BOTS_JOIN}
          </Text>
          <Notice message={coverage.error} />
          {coverage.data && bots.length === 0 ? (
            <EmptyState
              icon={IconUsersGroup}
              title="No Bots yet"
              description="Bots you start using join here, switched on."
            />
          ) : (
            <CoverageRows
              bots={bots}
              disabled={locked}
              pick={pick}
              onEnabled={(bot, enabled) =>
                update({ botId: bot.botId, enabled })
              }
              onRoute={(bot, route) => update({ botId: bot.botId, route })}
            />
          )}
          <Notice message={action.error} />
        </Section>
      );
    if (part === "connections") return <Connectors off={off} />;
    if (part === "recent")
      return (
        <>
          <Section>
            <Rows iconless>
              <Row
                title="Last check"
                description={
                  lastRunLine(chiefOfStaff.lastRun, new Date(), zone) ??
                  "No checks yet."
                }
              />
              <Row
                title="Next check"
                description={nextLookLine(
                  chiefOfStaff.nextSweepAt,
                  new Date(),
                  zone,
                )}
              />
            </Rows>
          </Section>
          <Section title="Raised to your Inbox">
            <Notice message={closed.error} />
            {raised > 0 ? (
              <Rows>
                {(closed.data ?? [])
                  .filter((one) => one.outcome === "raised")
                  .map(closedRow)}
              </Rows>
            ) : (
              <Text tone="muted" className="px-1 text-sm">
                Nothing raised in the last 30 days.
              </Text>
            )}
          </Section>
        </>
      );
    if (part === "held")
      return (
        <Section>
          <Text tone="muted" className="px-1 text-sm">
            {held.length
              ? "What the checks kept out of your Inbox in the last 30 days."
              : "Nothing held back in the last 30 days."}
          </Text>
          <Notice message={closed.error} />
          {held.length ? <Rows>{held.map(closedRow)}</Rows> : null}
        </Section>
      );
    return (
      <>
        <Text tone="muted" className="px-1 text-sm leading-5">
          {words.whatItIs}
        </Text>
        <ProactivityOffNotice off={off} />
        <Section title={CHECKS_PARTS.schedule}>
          <MorningBrief
            off={off}
            lead={
              schedule === undefined ? null : (
                <ScheduleRow
                  icon={IconClock}
                  title={CHECKS_PARTS.frequency}
                  minutes={schedule}
                  disabled={locked}
                  onPick={changeSchedule}
                />
              )
            }
          />
        </Section>
        <Section title={CHECKS_PARTS.whatToCheck}>
          <Rows>
            <Row
              icon={IconLayoutGrid}
              title={CHECKS_PARTS.bots}
              description={
                coverage.error ??
                (coverage.data
                  ? `${covering} of ${bots.length} included`
                  : undefined)
              }
              onPress={open("bots")}
            />
            {chiefOfStaff.apps === undefined ? null : (
              <Row
                icon={IconPlug}
                title={CHECKS_PARTS.connections}
                description={`${chiefOfStaff.apps} available to read`}
                onPress={open("connections")}
              />
            )}
            <Row
              icon={IconFileText}
              title={CHECKS_PARTS.instructions}
              description={
                instructions.error ??
                (said && !said.isDefault
                  ? firstLine(said.text)
                  : CHECKS_PARTS.instructionsLine)
              }
              onPress={() => router.push("/chief-of-staff-instructions")}
            />
            <Row
              icon={IconRadar}
              title="What it has learned"
              description="What is and isn't worth raising for you"
              onPress={() =>
                router.push({
                  pathname: "/learned-note",
                  params: { botId: chiefOfStaff.botId },
                })
              }
            />
          </Rows>
        </Section>
        <Section>
          <Rows>
            <Row
              icon={IconRefresh}
              title={CHECKS_PARTS.recent}
              description={
                lastRunLine(chiefOfStaff.lastRun, new Date(), zone) ??
                "No checks yet."
              }
              onPress={open("recent")}
            />
            <Row
              icon={IconInbox}
              title={CHECKS_PARTS.heldBack}
              description={
                closed.error ??
                (held.length
                  ? `${held.length} ${held.length === 1 ? "update" : "updates"} to review`
                  : "Nothing held back")
              }
              onPress={open("held")}
            />
          </Rows>
        </Section>
        <Text tone="muted" className="px-1 text-sm leading-5">
          {words.whatItDoes}
        </Text>
      </>
    );
  }

  return (
    <>
      <WhatItIs />
      <PrimaryButton
        onPress={() =>
          router.push({
            pathname: "/conversation",
            params: {
              channelId: chiefOfStaff.conversationId,
              agentId: chiefOfStaff.botId,
            },
          })
        }
      >
        Open conversation
      </PrimaryButton>
      <ProactivityOffNotice off={off} />
      <Section title="Schedule">
        <Rows iconless>
          {/* A server from before schedules sends no `intervalMinutes`: nothing to pick there. */}
          {schedule === undefined ? null : (
            <ScheduleRow
              minutes={schedule}
              disabled={off === "admin" || Boolean(action.busy)}
              onPick={changeSchedule}
            />
          )}
          <Row
            title="Last look"
            description={
              lastRunLine(chiefOfStaff.lastRun, new Date(), zone) ??
              "Not yet. Its first look runs in its conversation."
            }
          />
          <Row
            title="Next look"
            description={nextLookLine(
              chiefOfStaff.nextSweepAt,
              new Date(),
              zone,
            )}
          />
        </Rows>
      </Section>
      <Section title="Instructions">
        <Rows>
          <Row
            icon={IconFileText}
            title={said ? instructionsTitle(said) : words.instructionsRow}
            description={
              instructions.error ?? (said ? firstLine(said.text) : undefined)
            }
            onPress={() => router.push("/chief-of-staff-instructions")}
          />
          <Row
            icon={IconRadar}
            title="What it has learned"
            description="What is and isn't worth raising for you"
            onPress={() =>
              router.push({
                pathname: "/learned-note",
                params: { botId: chiefOfStaff.botId },
              })
            }
          />
        </Rows>
      </Section>
      <BriefAndApps off={off} />
      <Section
        title={
          coverage.data
            ? `Bots it covers · ${bots.filter((bot) => pick(bot).enabled).length}`
            : "Bots it covers"
        }
      >
        <Text tone="muted" className="px-1 text-sm">
          {NEW_BOTS_JOIN}
        </Text>
        <Notice message={coverage.error} />
        {coverage.data && bots.length === 0 ? (
          <EmptyState
            icon={IconUsersGroup}
            title="No Bots yet"
            description="Bots you start using join here, switched on."
          />
        ) : (
          <CoverageRows
            bots={bots}
            disabled={off === "admin" || Boolean(action.busy)}
            pick={pick}
            onEnabled={(bot, enabled) => update({ botId: bot.botId, enabled })}
            onRoute={(bot, route) => update({ botId: bot.botId, route })}
          />
        )}
        <Notice message={action.error} />
      </Section>
      <Section title="What it closed">
        <Text tone="muted" className="px-1 text-sm">
          {closed.data?.length
            ? `Raised ${raised}, held back ${closed.data.length - raised}, in the last 30 days.`
            : "What the Bots it covers report, raised to you or held back, in the last 30 days."}
        </Text>
        <Notice message={closed.error} />
        {closed.data?.length ? (
          <Rows>
            {closed.data.map((entry) => (
              <Row
                key={entry.item.id}
                icon={entry.outcome === "raised" ? IconCheck : IconEyeOff}
                title={entry.item.title}
                description={`${nameOf(entry.item.botId)} · ${closedLine(entry, new Date(), zone)}`}
                onPress={
                  entry.raisedAsItemId
                    ? () =>
                        router.push({
                          pathname: "/check-in-item",
                          params: { itemId: entry.raisedAsItemId ?? "" },
                        })
                    : undefined
                }
              />
            ))}
          </Rows>
        ) : null}
      </Section>
    </>
  );
}
