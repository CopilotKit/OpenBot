import {
  ASK_BEFORE_TITLE,
  AUTO_REVIEW_TITLE,
  askBeforeLabel,
  HOST_COMMANDS_LABELS as HOST_LABELS,
  HOST_COMMANDS_TITLE,
  MODE_LABELS,
  MODE_TITLE,
} from "@openbot/shared/approval-settings-words";
import { IconUserCircle } from "@/components/icons";
import { Badge } from "@/components/gallery/frame";
import {
  keyInWords,
  UPDATE_KIND_TITLES,
  UPDATE_TRANSPORT_TITLES,
} from "@/lib/bot-lifecycle/update-words";
import type { SettingsToolCardProps } from "./registry";
import {
  NotSet,
  SettingsReadCard,
  SettingsRow,
  SettingsSection,
} from "./settings-read-card";

/**
 * `get_my_settings`: the person's own settings, in the sections and words of their Settings screens
 * (General, Notifications, Approvals), with a link to them.
 */

type Output = {
  person?: { name?: string | null; email?: string; role?: string };
  standingInstructions?: string | null;
  preferences?: {
    checkIns?: string;
    conversationList?: string;
    skin?: string;
  } | null;
  notifications?: { kind?: string; reaches?: "everywhere" | string[] }[] | null;
  approvals?: {
    askBeforeChanges?: boolean;
    autoReview?: boolean;
    hostCommands?: string;
    /** The mode their Bots work in now. Missing from a server without approval modes. */
    mode?: string;
    /** True when the person follows the organization's default mode. */
    modeIsOrganizationDefault?: boolean;
  } | null;
};

/** Where updates go, by kind, and the ways to be reached, as the Notifications screen names them. */
const KINDS = UPDATE_KIND_TITLES;
const TRANSPORTS = UPDATE_TRANSPORT_TITLES;
const TRANSPORT_ORDER = Object.keys(TRANSPORTS);

const SKINS: Record<string, string> = {
  openbot: "OpenBot",
  openduet: "OpenDuet",
  opendots: "OpenDots",
  openfuse: "OpenFuse",
};

const ROLES: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

const onOff = (value: boolean | undefined) => (value ? "On" : "Off");

export function GetMySettingsCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const settings = (output ?? {}) as Output;
  const person = settings.person;
  return (
    <SettingsReadCard
      caption="What your Bots see when they work for you."
      icon={IconUserCircle}
      link={{ to: "/settings", label: "Open Settings" }}
      state={state}
      title="Your settings"
      {...(reason ? { reason } : {})}
    >
      <SettingsSection title="About you">
        <SettingsRow label="Name">
          {person?.name ? person.name : <NotSet />}
        </SettingsRow>
        <SettingsRow label="Email">{person?.email ?? <NotSet />}</SettingsRow>
        {person?.role ? (
          <SettingsRow label="Role">
            <Badge>{ROLES[person.role] ?? person.role}</Badge>
          </SettingsRow>
        ) : null}
        {settings.standingInstructions !== null &&
        settings.standingInstructions !== undefined ? (
          <SettingsRow label="Standing instructions" stacked>
            {settings.standingInstructions ? (
              <span className="line-clamp-6">
                {settings.standingInstructions}
              </span>
            ) : (
              <NotSet>None yet</NotSet>
            )}
          </SettingsRow>
        ) : null}
      </SettingsSection>
      {settings.preferences ? (
        <SettingsSection title="Preferences">
          <SettingsRow label="Proactivity from all your Bots">
            {settings.preferences.checkIns === "off" ? "Off" : "On"}
          </SettingsRow>
          {settings.preferences.skin ? (
            <SettingsRow label="Skin">
              {SKINS[settings.preferences.skin] ?? settings.preferences.skin}
            </SettingsRow>
          ) : null}
        </SettingsSection>
      ) : null}
      {settings.notifications && settings.notifications.length > 0 ? (
        <SettingsSection title="Where updates go">
          {settings.notifications.map((one) => (
            <SettingsRow
              key={one.kind}
              label={KINDS[one.kind ?? ""] ?? keyInWords(one.kind ?? "")}
            >
              {one.reaches === "everywhere" || one.reaches === undefined ? (
                "Every way you can be reached"
              ) : one.reaches.length === 0 ? (
                <NotSet>Only in OpenBot</NotSet>
              ) : (
                // In the Notifications screen's order: Push, Slack, Microsoft Teams, SMS.
                [...one.reaches]
                  .sort(
                    (a, b) =>
                      TRANSPORT_ORDER.indexOf(a) - TRANSPORT_ORDER.indexOf(b),
                  )
                  .map((way) => TRANSPORTS[way] ?? keyInWords(way))
                  .join(", ")
              )}
            </SettingsRow>
          ))}
        </SettingsSection>
      ) : null}
      {settings.approvals ? (
        <SettingsSection title="Before a Bot acts">
          {settings.approvals.mode ? (
            <SettingsRow label={MODE_TITLE}>
              {
                MODE_LABELS[
                  settings.approvals.mode === "auto" ? "auto" : "manual"
                ]
              }
              {settings.approvals.modeIsOrganizationDefault ? " (default)" : ""}
            </SettingsRow>
          ) : null}
          <SettingsRow label={ASK_BEFORE_TITLE}>
            {askBeforeLabel(settings.approvals.askBeforeChanges === true)}
          </SettingsRow>
          <SettingsRow label={AUTO_REVIEW_TITLE}>
            {onOff(settings.approvals.autoReview)}
          </SettingsRow>
          {settings.approvals.hostCommands ? (
            <SettingsRow label={HOST_COMMANDS_TITLE}>
              {HOST_LABELS[
                settings.approvals.hostCommands as keyof typeof HOST_LABELS
              ] ?? settings.approvals.hostCommands}
            </SettingsRow>
          ) : null}
        </SettingsSection>
      ) : null}
    </SettingsReadCard>
  );
}
