import { Redirect, router, Stack, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { useState } from "react";
import { View } from "react-native";
import { ME, ORGANIZATION_ID } from "../src/api";
import {
  createCheckIn,
  deleteCheckInPause,
  updateCheckIn,
} from "../src/api/generated/check-ins/check-ins";
import { updateChiefOfStaffCoverage } from "../src/api/generated/chief-of-staff/chief-of-staff";
import { raiseHeldBackItem } from "../src/api/generated/proactivity-activity/proactivity-activity";
import { listConversations } from "../src/api/generated/conversations/conversations";
import type { CheckIn } from "../src/api/generated/model";
import { authClient } from "../src/auth";
import { SwipeItemRow } from "../src/check-ins";
import {
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
  Toggle,
  UndoBar,
} from "../src/components";
import {
  IconBolt,
  IconCheck,
  IconEyeOff,
  IconHistory,
  IconRadar,
  IconRoute,
} from "../src/icons";
import { MenuRow } from "../src/menu-row";
import { usePersonZone } from "../src/person-clock";
import {
  checksPause,
  closedLine,
  followsChiefOfStaff,
  lookLine,
  proactiveLine,
  routeLabel,
  routeOf,
  routes,
  SCHEDULES,
  scheduleLabel,
  wakeUpLine,
  watchesLine,
} from "../src/proactivity";
import { KINDS, queries } from "../src/queries";
import { readAgain } from "../src/query-client";
import { useAction } from "../src/use-action";
import { useChecksWords } from "../src/use-checks-words";
import { useLoad } from "../src/use-load";
import { usePendingHides } from "../src/use-pending-hides";
import { usePull } from "../src/use-pull";

/** How often a Bot with no check yet looks once turned on: the server's own default, once a day. */
const FIRST_INTERVAL = 1440;

/**
 * One Bot's Proactivity, the web app's Proactivity tab at a phone's size, its sections in the same order, stacked:
 *
 * - Status: the one switch, said in the present tense, with the pause and Turn back on when nothing it raised got an
 *   answer.
 * - Reports to: the person's Chief of Staff, or the person directly.
 * - What it watches: each thing it looks at.
 * - When it looks: its schedule (the Chief of Staff's, or its own), and the app events that wake it.
 * - What it raised: what still waits, each a card with a Work on it button that swipes left to hide it, with Useful
 *   and Not useful; then what the Chief of Staff raised or held back of it.
 * - What it has learned: the note it reads on every look, on a screen of its own.
 * - Recent looks: when it looked, what woke it, what came of it and what it cost.
 *
 * A section whose part this OpenBot doesn't have is left off: the events where `deployment.eventWakeUps` isn't true,
 * the looks where the server has no activity log, and Reports to where there is no Chief of Staff.
 */
export default function BotProactivityScreen() {
  const { botId = "" } = useLocalSearchParams<{ botId: string }>();
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session && botId);
  const bot = useLoad(queries.bot(botId), signedIn);
  const pause = useLoad(queries.checkInPause(botId), signedIn);
  const items = useLoad(queries.botCheckIns(botId), signedIn);
  const note = useLoad(queries.checkInNote(botId), signedIn);
  const closed = useLoad(queries.closedItems(botId), signedIn);
  const checks = useLoad(queries.proactiveChecks(), signedIn);
  const chiefOfStaff = useLoad(queries.chiefOfStaff(), signedIn);
  const words = useChecksWords(Boolean(session));
  const coverage = useLoad(
    queries.chiefOfStaffCoverage(),
    signedIn && Boolean(chiefOfStaff.data?.chiefOfStaff),
  );
  const deployment = useLoad(queries.deployment(), signedIn);
  // What it closed, on the person's own kept clock, named when the phone keeps another.
  const zone = usePersonZone();
  const pull = usePull(
    bot.refresh,
    pause.refresh,
    items.refresh,
    note.refresh,
    closed.refresh,
    checks.refresh,
    chiefOfStaff.refresh,
    coverage.refresh,
  );
  const action = useAction();
  const [problem, setProblem] = useState("");
  const { hides, waiting, hidden } = usePendingHides(
    items.data?.map((item) => item.id),
    setProblem,
  );
  // A switch follows the press while it saves.
  const [pressed, setPressed] = useState<boolean>();
  if (!session && !isPending) return <Redirect href="/" />;

  const name = bot.data?.bot.name ?? "";
  const own = (checks.data ?? []).filter((check) => check.botId === botId);
  // Paused by its 14 days unanswered: the Bot's own read, else what its checks carry.
  const paused = pause.data ?? checksPause(checks.data ?? [], botId);
  const on = pressed ?? own.some((check) => check.enabled);
  const follows = followsChiefOfStaff(checks.data ?? [], botId);
  const interval = own[0]?.intervalMinutes;
  const isChiefOfStaff = chiefOfStaff.data?.chiefOfStaff?.botId === botId;
  const covered = coverage.data?.find((one) => one.botId === botId);
  const showEvents = deployment.data?.eventWakeUps === true;
  const open = (items.data ?? []).filter((item) => !hidden.has(item.id));

  const changed = async () => {
    await checks.refresh();
    readAgain(KINDS.needsYou);
  };
  /** On: every check it has, or a first one in the person's newest chat with it. Off: every check, paused. */
  const setOn = (next: boolean) =>
    void action.run("status", async () => {
      setPressed(next);
      try {
        if (own.length > 0)
          for (const check of own)
            await updateCheckIn(ORGANIZATION_ID, check.id, { enabled: next });
        else if (next) {
          const newest = await listConversations(ORGANIZATION_ID, {
            botId,
            limit: 1,
          });
          const conversation = newest.conversations[0];
          if (!conversation)
            throw new Error(
              `Start a chat with ${name || "this Bot"} first, then turn it on.`,
            );
          await createCheckIn(ORGANIZATION_ID, {
            botId,
            conversationId: conversation.id,
            subject: "",
            focus: "",
            intervalMinutes: FIRST_INTERVAL,
          });
        }
        await changed();
      } finally {
        setPressed(undefined);
      }
    });
  const setSchedule = (intervalMinutes: number) =>
    void action.run("schedule", async () => {
      for (const check of own)
        await updateCheckIn(ORGANIZATION_ID, check.id, { intervalMinutes });
      await changed();
    });
  const setRoute = (route: "reports" | "direct") =>
    void action.run("route", async () => {
      await updateChiefOfStaffCoverage(ORGANIZATION_ID, ME, {
        bots: [
          route === "reports"
            ? { botId, enabled: true, route }
            : { botId, route },
        ],
      });
      await Promise.all([coverage.refresh(), checks.refresh()]);
      readAgain(KINDS.needsYou);
    });
  const turnBackOn = () =>
    void action.run("resume", async () => {
      await deleteCheckInPause(ORGANIZATION_ID, botId);
      readAgain(KINDS.needsYou);
    });
  /**
   * Raise anyway: what the checks across Bots held back comes to the person, in Inbox under For review,
   * and opens there, as the web app's Raise anyway opens Inbox.
   */
  const raiseAnyway = (itemId: string) =>
    void action.run(`raise:${itemId}`, async () => {
      const raised = await raiseHeldBackItem(ORGANIZATION_ID, ME, itemId);
      await closed.refresh();
      readAgain(KINDS.needsYou);
      router.push({
        pathname: "/check-in-item",
        params: { itemId: raised.itemId },
      });
    });

  return (
    <View className="flex-1">
      <ScrollScreen
        refreshing={pull.refreshing}
        onRefresh={pull.onRefresh}
        className="gap-6 pb-24"
      >
        <Stack.Screen options={{ title: "Proactivity" }} />
        <Notice
          message={
            bot.error ||
            pause.error ||
            items.error ||
            checks.error ||
            action.error ||
            problem ||
            undefined
          }
        />
        <Section title="Status">
          <Rows iconless>
            <Row
              title="Proactive"
              description={proactiveLine(
                on,
                follows,
                words,
                interval,
                paused !== null,
              )}
              trailing={
                <Toggle
                  label="Proactive"
                  value={on}
                  disabled={Boolean(action.busy) || !checks.data}
                  onValueChange={setOn}
                />
              }
            />
          </Rows>
          {paused ? (
            <Notice
              tone="warning"
              message={`Proactivity is paused. ${paused.why}`}
              action={
                <Button
                  size="sm"
                  variant="secondary"
                  className="self-start"
                  isDisabled={Boolean(action.busy)}
                  onPress={turnBackOn}
                >
                  {action.busy === "resume" ? "Turning on…" : "Turn back on"}
                </Button>
              }
            />
          ) : null}
        </Section>
        {covered && !isChiefOfStaff ? (
          <Section title="Reports to">
            <Rows>
              <MenuRow
                icon={IconRoute}
                title={
                  covered.enabled
                    ? routeLabel(covered.route, words)
                    : "Reaches me directly"
                }
                description={`Where what ${name || "it"} raises goes`}
                menuTitle={`Where ${name || "it"} reports`}
                disabled={Boolean(action.busy)}
                groups={[
                  {
                    choices: routes(words).map((route) => ({
                      id: route.value,
                      title: route.label,
                      on: covered.enabled
                        ? route.value === routeOf(covered.route)
                        : route.value === "direct",
                    })),
                  },
                ]}
                onPick={(id) => {
                  if (id === "reports" || id === "direct") setRoute(id);
                }}
              />
            </Rows>
          </Section>
        ) : null}
        {own.length > 0 ? (
          <Section title="What it watches">
            <Rows>
              {own.map((check) => {
                const said = watchesLine(check);
                return (
                  <Row
                    key={check.id}
                    icon={IconRadar}
                    title={said.title}
                    description={said.description}
                  />
                );
              })}
            </Rows>
          </Section>
        ) : null}
        <Section title="When it looks">
          <Rows iconless>
            {follows ? (
              /*
               * It reports to the person's Chief of Staff, so it looks when that runs, on its schedule: said plainly,
               * with the one place to change it.
               */
              <Row
                title={words.onSchedule}
                trailing={
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => router.push("/chief-of-staff")}
                  >
                    Change
                  </Button>
                }
              />
            ) : interval !== undefined ? (
              <MenuRow
                title="How often it looks"
                description={scheduleLabel(interval)}
                menuTitle="How often it looks"
                disabled={Boolean(action.busy)}
                groups={[
                  {
                    choices: SCHEDULES.map((schedule) => ({
                      id: String(schedule.minutes),
                      title: schedule.label,
                      on: schedule.minutes === interval,
                    })),
                  },
                ]}
                onPick={(id) => {
                  const picked = Number(id);
                  if (Number.isFinite(picked) && picked !== interval)
                    setSchedule(picked);
                }}
              />
            ) : (
              <Row
                title="Not looking yet"
                description="Turn it on above, and it looks once a day."
              />
            )}
          </Rows>
          {showEvents
            ? own.map((check) => <WakesWhen key={check.id} check={check} />)
            : null}
        </Section>
        <Section title={`What it raised · ${open.length}`}>
          {open.length ? (
            <Rows iconless>
              {open.map((item) => (
                <SwipeItemRow
                  key={item.id}
                  item={item}
                  botName={name}
                  className="px-3"
                  onHide={() => hides.hide({ id: item.id, title: item.title })}
                />
              ))}
            </Rows>
          ) : (
            <Text tone="muted" className="px-1 text-sm">
              Nothing waits on you from {name || "this Bot"}.
            </Text>
          )}
          {closed.data?.length ? (
            <Rows>
              {closed.data.map((closedItem) => {
                const line = `${words.closedBy} · ${closedLine(closedItem, new Date(), zone)}`;
                // Held back and not raised since: why, and Raise anyway, as the web app's tab has.
                const held =
                  closedItem.outcome === "held" && !closedItem.raisedAsItemId;
                return (
                  <Row
                    key={closedItem.item.id}
                    icon={
                      closedItem.outcome === "raised" ? IconCheck : IconEyeOff
                    }
                    title={closedItem.item.title}
                    description={
                      held
                        ? `${line}\n${closedItem.why?.trim() || "No reason given"}`
                        : line
                    }
                    wholeDescription={held}
                    trailing={
                      held ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          isDisabled={Boolean(action.busy)}
                          onPress={() => raiseAnyway(closedItem.item.id)}
                        >
                          {action.busy === `raise:${closedItem.item.id}`
                            ? "Raising…"
                            : "Raise anyway"}
                        </Button>
                      ) : undefined
                    }
                    onPress={
                      closedItem.raisedAsItemId
                        ? () =>
                            router.push({
                              pathname: "/check-in-item",
                              params: {
                                itemId: closedItem.raisedAsItemId ?? "",
                              },
                            })
                        : undefined
                    }
                  />
                );
              })}
            </Rows>
          ) : null}
        </Section>
        {note.data !== null ? (
          <Section title="What it has learned">
            <Rows>
              <Row
                icon={IconRadar}
                title="What it has learned"
                description={
                  note.error ??
                  (note.data?.content.trim()
                    ? note.data.content.trim().split("\n")[0]
                    : "Nothing yet. Useful and Not useful teach it.")
                }
                onPress={() =>
                  router.push({ pathname: "/learned-note", params: { botId } })
                }
              />
            </Rows>
          </Section>
        ) : null}
        {signedIn ? <RecentLooks botId={botId} /> : null}
      </ScrollScreen>
      {waiting ? (
        <UndoBar
          message={`Hidden: ${waiting.title}`}
          onUndo={() => hides.undo()}
        />
      ) : null}
    </View>
  );
}

/**
 * The app events one check wakes on (listEventWakeUps), a row each: "A new email arrives in Gmail", and the person's
 * condition under it.
 */
function WakesWhen({ check }: { check: CheckIn }) {
  const wakeUps = useLoad(queries.eventWakeUps(check.id));
  if (wakeUps.error) return <Notice message={wakeUps.error} />;
  const list = wakeUps.data ?? [];
  if (!list.length) return null;
  return (
    <Rows>
      {list.map((wakeUp) => {
        const said = wakeUpLine(wakeUp);
        return (
          <Row
            key={wakeUp.id}
            icon={IconBolt}
            title={said.title}
            description={said.description}
          />
        );
      })}
    </Rows>
  );
}

/**
 * Its recent looks (listProactivityActivity), newest first: when, what woke it, and what came of it with what it cost.
 * Left off on an OpenBot from before the activity log, which answers null, and until the first answer.
 */
function RecentLooks({ botId }: { botId: string }) {
  const looks = useLoad(queries.looks(botId));
  const zone = usePersonZone();
  if (looks.data === null || (looks.data === undefined && !looks.error))
    return null;
  return (
    <Section title="Recent looks">
      <Notice message={looks.error} />
      {looks.data?.length ? (
        <Rows>
          {looks.data.map((look) => {
            const said = lookLine(look, zone);
            return (
              <Row
                key={look.id}
                icon={IconHistory}
                title={said.title}
                description={said.description}
              />
            );
          })}
        </Rows>
      ) : looks.data ? (
        <Text tone="muted" className="px-1 text-sm">
          It hasn't looked yet.
        </Text>
      ) : null}
    </Section>
  );
}
