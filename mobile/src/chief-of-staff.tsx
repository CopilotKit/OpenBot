import { router } from "expo-router";
import { Button } from "heroui-native/button";
import { useState } from "react";
import { View } from "react-native";
import { ORGANIZATION_ID } from "./api";
import { deleteCheckInPause } from "./api/generated/check-ins/check-ins";
import type { ChiefOfStaffCoveredBot } from "./api/generated/model";
import { BotOrb, Notice, Row, Rows, Section, Text, Toggle } from "./components";
import { statusFill } from "./components/status-tint";
import { IconHierarchy2, IconRoute, type TablerIcon } from "./icons";
import { MenuRow } from "./menu-row";
import {
  briefPause,
  coversLine,
  offLine,
  routeLabel,
  routeOf,
  routes,
  SCHEDULE_REACHES,
  SCHEDULES,
  scheduleLabel,
  usedLine,
} from "./proactivity";
import { KINDS, queries } from "./queries";
import { readAgain } from "./query-client";
import { useAction } from "./use-action";
import {
  deviceTimeZone,
  deviceZoneDiffers,
  scheduleChoiceLabel,
  zoneName,
} from "./shared-copy/tool-name";
import { useChecksWords } from "./use-checks-words";
import { useLoad } from "./use-load";
import { useRedesign } from "./use-redesign";

/**
 * What the Chief of Staff's screens share: the row that opens it, the notice that says proactivity is off, and the
 * Bots it covers, as the web app draws each.
 */

/**
 * The Chief of Staff in Notifications, where the person already chooses how their Bots reach them, as on the web app:
 * whether it is set up and how many Bots it covers, opening its page (or setting it up). Left off on an OpenBot from
 * before Chief of Staff.
 */
export function ChiefOfStaffSection() {
  const { data: state, error } = useLoad(queries.chiefOfStaff());
  // In the new design it is Checks across Bots, a row of Notifications' own (as the web app's): no heading of its own,
  // and its name whatever its Bot is called.
  const redesign = useRedesign().on;
  const words = useChecksWords();
  if (!state && !error) return null;
  const set = state?.chiefOfStaff;
  const covered = set?.covered ?? 0;
  return (
    <Section title={redesign ? undefined : words.title}>
      <Rows>
        <Row
          icon={IconHierarchy2}
          // The new design's row is the setting's name, set up or not: setup is offered only on its page, never here.
          title={
            redesign ? words.title : set ? set.name || words.title : words.setUp
          }
          description={
            error
              ? error
              : set
                ? coversLine(covered, set.intervalMinutes)
                : words.whatItIs
          }
          onPress={() => router.push("/chief-of-staff")}
        />
      </Rows>
    </Section>
  );
}

/**
 * How often the Chief of Staff looks, picked from the platform's own menu as where a Bot reports is: the row says the
 * current schedule, and pressing it opens the four choices.
 */
export function ScheduleRow({
  minutes,
  disabled,
  onPick,
  title = "How often it looks",
  icon,
}: {
  minutes: number;
  disabled?: boolean;
  onPick: (minutes: number) => void;
  /** The row's name: today's "How often it looks", or the new design's Check frequency. */
  title?: string;
  /** The new design's clock, as its other rows carry one. */
  icon?: TablerIcon;
}) {
  return (
    <MenuRow
      {...(icon ? { icon } : {})}
      title={title}
      description={`${scheduleLabel(minutes)}. ${SCHEDULE_REACHES}`}
      menuTitle={title}
      disabled={disabled}
      groups={[
        {
          // The menu marks the default ("Every 4 hours (default)"), as the web app's list does.
          choices: SCHEDULES.map((schedule) => ({
            id: String(schedule.minutes),
            title: scheduleChoiceLabel(schedule.minutes),
            on: schedule.minutes === minutes,
          })),
        },
      ]}
      onPick={(id) => {
        const picked = Number(id);
        if (Number.isFinite(picked) && picked !== minutes) onPick(picked);
      }}
    />
  );
}

/**
 * Who turned proactivity off, when it is: the Chief of Staff doesn't run, and can't be set up, until it is back on.
 * The person's own choice has the way back beside it.
 */
export function ProactivityOffNotice({ off }: { off: string | null }) {
  const words = useChecksWords();
  if (off === null) return null;
  const said = offLine(off, words);
  return (
    <View
      accessibilityRole="alert"
      className={`gap-2 rounded-lg border border-warning/30 px-3 py-2.5 ${statusFill.warning}`}
    >
      <Text variant="label" className="text-sm">
        {said.title}
      </Text>
      <Text tone="muted" className="text-sm leading-5">
        {said.detail}
      </Text>
      {said.mine ? (
        <Button
          size="sm"
          variant="secondary"
          className="self-start"
          onPress={() => router.push("/notification-settings")}
        >
          Notifications
        </Button>
      ) : null}
    </View>
  );
}

/**
 * The Chief of Staff's own pause, when nothing it raised got an answer for 14 days (`briefPause`), or null: while it
 * is paused no morning brief comes, whatever the brief's own switch says. Read from its check-in among the person's
 * checks, as the web app's brief rows read it.
 */
export function useBriefPause() {
  const state = useLoad(queries.chiefOfStaff());
  const checks = useLoad(queries.proactiveChecks());
  return briefPause(state.data, checks.data);
}

/**
 * The morning brief, paused with its Chief of Staff: why, in the server's sentence, and Turn back on, the same write as
 * a Bot's Proactivity screen. Nothing while it isn't paused, or while the brief is off.
 */
export function BriefPausedNotice({ enabled }: { enabled: boolean }) {
  const paused = useBriefPause();
  const action = useAction();
  if (!enabled || !paused) return null;
  const turnBackOn = () =>
    void action.run("resume", async () => {
      await deleteCheckInPause(ORGANIZATION_ID, paused.botId);
      readAgain(KINDS.needsYou);
    });
  return (
    <>
      <Notice
        tone="warning"
        message={`Morning brief is paused. ${paused.pause.why}`}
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
      <Notice message={action.error} />
    </>
  );
}

/**
 * A phone on another zone asks; it never moves the person's zone. The server keeps the first device's zone and
 * changes it only when the person does (as the web app's Morning brief row asks, and as Google Calendar and Outlook
 * ask before changing an account's zone). Keep hides it while this screen is open.
 */
export function TimeZoneNotice({
  kept,
  disabled,
  onUpdate,
}: {
  kept: string;
  disabled: boolean;
  onUpdate: (zone: string) => void;
}) {
  const [hidden, setHidden] = useState(false);
  const device = deviceTimeZone();
  if (!device || hidden || !deviceZoneDiffers(kept, device)) return null;
  const here = zoneName(device);
  return (
    <View
      accessibilityRole="alert"
      className="gap-2 rounded-lg border border-border bg-card px-3 py-2.5"
    >
      <Text variant="label" className="text-sm">
        {`This device is on ${here}.`}
      </Text>
      <Text tone="muted" className="text-sm leading-5">
        {`Your morning brief and your Bots use ${zoneName(kept)}. Update them to ${here}?`}
      </Text>
      <View className="flex-row gap-2">
        <Button
          size="sm"
          variant="secondary"
          isDisabled={disabled}
          onPress={() => onUpdate(device)}
        >
          Update
        </Button>
        <Button
          size="sm"
          variant="ghost"
          isDisabled={disabled}
          onPress={() => setHidden(true)}
        >
          Keep
        </Button>
      </View>
    </View>
  );
}

/**
 * One Bot the Chief of Staff can cover: its orb and name, whose it is and when the person last used it, and a switch.
 * Stacked for the phone: where what it raises goes is a row of its own under it, asked only while it is covered, since
 * a Bot switched off reports nowhere.
 *
 * ONE ROW, ONE SETTING. The row once showed the Bot's own "Proactivity off" beside its name, from its own Proactivity
 * screen. Beside this switch it read as what the switch did, and no press changed it (dogfooding, 16 Dec 2026).
 */
function CoverageRow({
  bot,
  enabled,
  seed,
  finish,
  disabled,
  onEnabled,
}: {
  bot: ChiefOfStaffCoveredBot;
  enabled: boolean;
  seed: string | null;
  finish: string | null | undefined;
  disabled: boolean;
  onEnabled: (enabled: boolean) => void;
}) {
  return (
    <View className="min-h-14 flex-row items-center gap-3 px-3 py-2.5">
      <View className="size-8 items-center justify-center">
        <BotOrb seed={seed} finish={finish} name={bot.name} size={28} />
      </View>
      <View className="flex-1 gap-1">
        <Text variant="label" numberOfLines={1} className="shrink">
          {bot.name}
        </Text>
        <Text variant="caption" tone="muted" numberOfLines={1}>
          {usedLine(bot)}
        </Text>
      </View>
      <Toggle
        label={`Cover ${bot.name}`}
        value={enabled}
        disabled={disabled}
        onValueChange={onEnabled}
      />
    </View>
  );
}

/** The Bots, one row each, with where each covered one reports under it. */
export function CoverageRows({
  bots,
  disabled,
  pick,
  onEnabled,
  onRoute,
}: {
  bots: readonly ChiefOfStaffCoveredBot[];
  disabled: boolean;
  /** The Bot as the row shows it: as saved, or with the person's change on top. */
  pick: (bot: ChiefOfStaffCoveredBot) => { enabled: boolean; route: string };
  onEnabled: (bot: ChiefOfStaffCoveredBot, enabled: boolean) => void;
  onRoute: (bot: ChiefOfStaffCoveredBot, route: "reports" | "direct") => void;
}) {
  const seeds = useLoad(queries.bots()).data;
  const words = useChecksWords();
  return (
    <Rows>
      {bots.flatMap((bot) => {
        const shown = pick(bot);
        const seed =
          seeds?.find((one) => one.id === bot.botId)?.avatarSeed ?? null;
        return [
          <View key={bot.botId}>
            <CoverageRow
              bot={bot}
              enabled={shown.enabled}
              seed={seed}
              finish={seeds?.find((one) => one.id === bot.botId)?.finish}
              disabled={disabled}
              onEnabled={(next) => onEnabled(bot, next)}
            />
          </View>,
          ...(shown.enabled
            ? [
                <MenuRow
                  key={`${bot.botId}:route`}
                  icon={IconRoute}
                  title={routeLabel(shown.route, words)}
                  description={`Where what ${bot.name} raises goes`}
                  menuTitle={`Where ${bot.name} reports`}
                  disabled={disabled}
                  groups={[
                    {
                      choices: routes(words).map((route) => ({
                        id: route.value,
                        title: route.label,
                        on: route.value === routeOf(shown.route),
                      })),
                    },
                  ]}
                  onPick={(id) => {
                    if (id === "reports" || id === "direct") onRoute(bot, id);
                  }}
                />,
              ]
            : []),
        ];
      })}
    </Rows>
  );
}
