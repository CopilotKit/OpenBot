import { router } from "expo-router";
import { Button } from "heroui-native/button";
import { useState } from "react";
import { View } from "react-native";
import type { ChiefOfStaffCoveredBot } from "./api/generated/model";
import { BotOrb, Row, Rows, Section, Text, Toggle } from "./components";
import { statusFill } from "./components/status-tint";
import { Badge } from "./gallery/frame";
import { IconHierarchy2, IconRoute } from "./icons";
import { MenuRow } from "./menu-row";
import {
  coveredBotLooking,
  coversLine,
  offLine,
  ROUTES,
  routeLabel,
  SCHEDULE_REACHES,
  SCHEDULES,
  scheduleLabel,
  usedLine,
  WHAT_IT_IS,
} from "./proactivity";
import { queries } from "./queries";
import {
  deviceTimeZone,
  deviceZoneDiffers,
  scheduleChoiceLabel,
  zoneName,
} from "./shared-copy/tool-name";
import { useLoad } from "./use-load";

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
  if (!state && !error) return null;
  const set = state?.chiefOfStaff;
  const covered = set?.covered ?? 0;
  return (
    <Section title="Chief of Staff">
      <Rows>
        <Row
          icon={IconHierarchy2}
          title={set ? set.name || "Chief of Staff" : "Set up a Chief of Staff"}
          description={
            error
              ? error
              : set
                ? coversLine(covered, set.intervalMinutes)
                : WHAT_IT_IS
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
}: {
  minutes: number;
  disabled?: boolean;
  onPick: (minutes: number) => void;
}) {
  return (
    <MenuRow
      title="How often it looks"
      description={`${scheduleLabel(minutes)}. ${SCHEDULE_REACHES}`}
      menuTitle="How often it looks"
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
  if (off === null) return null;
  const said = offLine(off);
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

/** Each answer's badge tone, as the web app colours it: on is success, paused needs the person, off is muted. */
const LOOKING_TONE = {
  on: "positive",
  paused: "caution",
  off: "neutral",
} as const;

/**
 * One Bot the Chief of Staff can cover: its orb and name, whether it looks of its own (on, paused or off), whose it
 * is and when the person last used it, and a switch. Stacked for the phone: where what it raises goes is a row of its
 * own under it, asked only while it is covered, since a Bot switched off reports nowhere.
 */
function CoverageRow({
  bot,
  enabled,
  seed,
  disabled,
  off,
  onEnabled,
}: {
  bot: ChiefOfStaffCoveredBot;
  enabled: boolean;
  seed: string;
  disabled: boolean;
  off: string | null;
  onEnabled: (enabled: boolean) => void;
}) {
  const looking = coveredBotLooking(bot, off);
  return (
    <View className="min-h-14 flex-row items-center gap-3 px-3 py-2.5">
      <View className="size-8 items-center justify-center">
        <BotOrb seed={seed} name={bot.name} size={28} />
      </View>
      <View className="flex-1 gap-1">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Text variant="label" numberOfLines={1} className="shrink">
            {bot.name}
          </Text>
          {looking ? (
            <Badge tone={LOOKING_TONE[looking.tone]}>{looking.label}</Badge>
          ) : null}
        </View>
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
  off,
  pick,
  onEnabled,
  onRoute,
}: {
  bots: readonly ChiefOfStaffCoveredBot[];
  disabled: boolean;
  /** Who turned proactivity off for the person, or null while it is on (`ProactivityOffNotice`). */
  off: string | null;
  /** The Bot as the row shows it: as saved, or with the person's change on top. */
  pick: (bot: ChiefOfStaffCoveredBot) => { enabled: boolean; route: string };
  onEnabled: (bot: ChiefOfStaffCoveredBot, enabled: boolean) => void;
  onRoute: (bot: ChiefOfStaffCoveredBot, route: "reports" | "direct") => void;
}) {
  const seeds = useLoad(queries.bots()).data;
  return (
    <Rows>
      {bots.flatMap((bot) => {
        const shown = pick(bot);
        const seed =
          seeds?.find((one) => one.id === bot.botId)?.avatarSeed || bot.botId;
        return [
          <View key={bot.botId}>
            <CoverageRow
              bot={bot}
              enabled={shown.enabled}
              seed={seed}
              disabled={disabled}
              off={off}
              onEnabled={(next) => onEnabled(bot, next)}
            />
          </View>,
          ...(shown.enabled
            ? [
                <MenuRow
                  key={`${bot.botId}:route`}
                  icon={IconRoute}
                  title={routeLabel(shown.route)}
                  description={`Where what ${bot.name} raises goes`}
                  menuTitle={`Where ${bot.name} reports`}
                  disabled={disabled}
                  groups={[
                    {
                      choices: ROUTES.map((route) => ({
                        id: route.value,
                        title: route.label,
                        on: route.value === shown.route,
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
