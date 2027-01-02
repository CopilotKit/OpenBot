import {
  ASK_BEFORE_TITLE,
  AUTO_REVIEW_TITLE,
  HOST_COMMANDS_TITLE,
  MODE_TITLE,
} from "@openbot/shared/approval-settings-words";
import { useEffect } from "react";
import {
  type Icon,
  IconBell,
  IconDownload,
  IconListCheck,
  IconSettings,
} from "@/components/icons";
import {
  keyInWords,
  UPDATE_KIND_TITLES,
} from "@/lib/bot-lifecycle/update-words";
import { useNamedBotList } from "@/lib/chief-of-staff/coordinator";
import { importReminderQueryOptions } from "@/lib/imports/queries";
import { queryClient } from "@/query-client";
import type { SettingsToolCardProps } from "./registry";
import { ScreenLinks, type SettingsScreenLink } from "./screen-link";
import { SettingsChangeCard, settingsChangeOf } from "./settings-change-card";

/**
 * `update_my_settings`, drawn: the person asked a Bot to change their own settings, and this is each
 * setting that moved, before and after, in the words of the screen it lives on.
 *
 * The rows are the server's (`changes` in the tool's output, from `personal-settings.ts`), the same
 * rows the approval card showed while it waited, so what the person allowed and what landed read
 * alike. The card opens the screen that holds what changed. Live and after a reload it is drawn from
 * the same output.
 */

type Snapshot = {
  name?: unknown;
  instructions?: unknown;
  preferences?: Record<string, unknown>;
  notifications?: {
    routing?: unknown;
    bots?: unknown;
    /** Phones removed from Your devices. */
    devices?: unknown;
    /** Slack, Teams or text disconnected from Reaching you. */
    destinations?: unknown;
    removeDevices?: unknown;
    disconnectDestinations?: unknown;
  };
  approvals?: unknown;
  /** Settings, Import's Reminder: Remind me to import again, and how often. */
  importReminder?: unknown;
};

/** The screen the change lives on, with its title and icon, from what the call named. */
export function settingsScreenOf(after: unknown): {
  title: string;
  icon: Icon;
  link: SettingsScreenLink;
} {
  const named = (after && typeof after === "object" ? after : {}) as Snapshot;
  const general =
    named.name !== undefined ||
    named.instructions !== undefined ||
    named.preferences?.skin !== undefined ||
    named.preferences?.messageListEmphasis !== undefined;
  const onlyApprovals =
    !general &&
    named.approvals !== undefined &&
    named.notifications === undefined &&
    named.preferences === undefined;
  // Where updates go, a phone removed or a Bot stopped reaching you: all the person's notifications.
  const notifications = named.notifications;
  const onlyNotifications =
    !general &&
    (notifications?.routing !== undefined ||
      notifications?.devices !== undefined ||
      notifications?.destinations !== undefined ||
      notifications?.removeDevices !== undefined ||
      notifications?.disconnectDestinations !== undefined) &&
    named.approvals === undefined &&
    named.preferences === undefined;
  const onlyImportReminder =
    named.importReminder !== undefined &&
    !general &&
    named.approvals === undefined &&
    named.notifications === undefined &&
    named.preferences === undefined;
  if (onlyImportReminder)
    return {
      title: "Your import reminder",
      icon: IconDownload,
      link: { to: "/settings/import", label: "Open Import" },
    };
  if (onlyApprovals)
    return {
      title: "Your approvals",
      icon: IconListCheck,
      link: { to: "/settings/approvals", label: "Open Approvals" },
    };
  if (onlyNotifications)
    return {
      title: "Your notifications",
      icon: IconBell,
      link: { to: "/settings/notifications", label: "Open Notifications" },
    };
  return {
    title: "Your settings",
    icon: IconSettings,
    link: { to: "/settings", label: "Open Settings" },
  };
}

const KIND_TITLE = UPDATE_KIND_TITLES;

const PREFERENCE_TITLE: Record<string, string> = {
  skin: "Skin",
  messageListEmphasis: "Message list emphasis",
  proactive: "Proactivity from all your Bots",
  narration: "Narration",
};

/** Settings → Approvals' own row titles (shared/approval-settings-words.ts). */
const APPROVAL_TITLE: Record<string, string> = {
  enabled: ASK_BEFORE_TITLE,
  autoReview: AUTO_REVIEW_TITLE,
  hostCommands: HOST_COMMANDS_TITLE,
  mode: MODE_TITLE,
};

const keysOf = (value: unknown) =>
  value && typeof value === "object" ? Object.keys(value) : [];

/** The settings a call is changing, by their screens' titles, from its arguments. */
export function settingsAsked(
  args: Record<string, unknown>,
  botName: (botId: string) => string,
): string[] {
  const named = args as Snapshot;
  const titles: string[] = [];
  if (named.name !== undefined) titles.push("Name");
  if (named.instructions !== undefined) titles.push("Standing instructions");
  for (const key of keysOf(named.preferences))
    if (PREFERENCE_TITLE[key]) titles.push(PREFERENCE_TITLE[key]);
  for (const key of keysOf(named.notifications?.routing))
    titles.push(`Where updates go: ${KIND_TITLE[key] ?? keyInWords(key)}`);
  const bots = named.notifications?.bots;
  if (Array.isArray(bots))
    for (const bot of bots)
      if (bot && typeof bot.botId === "string")
        titles.push(`Notifications from ${botName(bot.botId)}`);
  for (const key of keysOf(named.approvals))
    if (APPROVAL_TITLE[key]) titles.push(APPROVAL_TITLE[key]);
  if (keysOf(named.importReminder).length > 0)
    titles.push("Remind me to import again");
  // What is being cut off, by the section of its screen: Your devices, Connected destinations.
  const removing = named.notifications?.removeDevices;
  if (Array.isArray(removing) && removing.length > 0)
    titles.push("Your devices");
  const disconnecting = named.notifications?.disconnectDestinations;
  if (Array.isArray(disconnecting) && disconnecting.length > 0)
    titles.push("Connected destinations");
  return titles;
}

export function UpdateMySettingsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  // Named by the one rule: never the coordinator's own name.
  const roster = useNamedBotList();
  const change = settingsChangeOf(output);
  const screen = settingsScreenOf(change?.after ?? args);
  /*
   * The reminder bar over every page reads the reminder once and keeps it: turned off from here, it
   * is read again, so the bar goes at once, as it does when Import's own switch is pressed.
   */
  const remindsAgain = state === "done" && args.importReminder !== undefined;
  useEffect(() => {
    if (remindsAgain)
      void queryClient.invalidateQueries({
        queryKey: importReminderQueryOptions().queryKey,
      });
  }, [remindsAgain]);
  const reach = reachingYouOf(change?.before, change?.after);
  const asked = settingsAsked(
    args,
    (botId) => roster.data?.find((bot) => bot.id === botId)?.name ?? "a Bot",
  );
  return (
    <SettingsChangeCard
      change={change}
      icon={screen.icon}
      state={state}
      title={screen.title}
      {...(reason ? { reason } : {})}
      {...(state === "done" && !reach ? { link: screen.link } : {})}
    >
      {state === "running" && asked.length > 0 ? (
        <AskedList titles={asked} />
      ) : null}
      {/* A destination disconnected: its Bot's Reaching you, beside the screen the rest is on. */}
      {state === "done" && reach ? (
        <ScreenLinks links={[screen.link, reach]} />
      ) : null}
    </SettingsChangeCard>
  );
}

/**
 * The Bot's Reaching you, where a change disconnected destinations of one Bot: that page is where
 * Slack, Teams or a phone is connected again. Null for any other change, for destinations of several
 * Bots, and from an older server that names no Bot.
 */
export function reachingYouOf(
  before: unknown,
  after: unknown,
): SettingsScreenLink | null {
  const destinations = (value: unknown) => {
    const listed = (value as Snapshot | undefined)?.notifications?.destinations;
    return Array.isArray(listed)
      ? (listed as { id?: unknown; botId?: unknown }[])
      : [];
  };
  const still = new Set(destinations(after).map((one) => one.id));
  const gone = destinations(before).filter((one) => !still.has(one.id));
  const bots = new Set(gone.map((one) => one.botId));
  const [botId] = [...bots];
  return gone.length > 0 && bots.size === 1 && typeof botId === "string"
    ? {
        to: `/bots/${encodeURIComponent(botId)}/reach`,
        label: "Open Reaching you",
      }
    : null;
}

/** What a call is still changing: the settings it named, before it has an answer. */
export function AskedList({ titles }: { titles: readonly string[] }) {
  return (
    <ul className="flex flex-wrap gap-1.5" data-asked>
      {titles.map((title) => (
        <li
          className="rounded-md border border-border px-2 py-0.5 text-muted-foreground text-xs"
          key={title}
        >
          {title}
        </li>
      ))}
    </ul>
  );
}
