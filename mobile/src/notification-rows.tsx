/**
 * Notifications in the new design, as rows: drawn by its screens (app/notification-settings.tsx,
 * app/notification-kind.tsx, app/morning-brief.tsx) from the server's settings, and by the development gallery from
 * samples. Proactivity, the morning brief and the checks across Bots first; then each kind of update with where it
 * goes, each opening a page of its switches.
 */
import { Row, Rows, Section, Text, Toggle } from "./components";

/** Proactivity's switch, the Morning brief row and the Checks across Bots row, as the design's first group. */
export function NotificationsFirstRows({
  proactivity,
  brief,
  checks,
}: {
  proactivity: {
    on: boolean;
    /** False when an admin turned it off for everyone. */
    allowed: boolean;
    disabled: boolean;
    onChange: (on: boolean) => void;
  };
  /** "Weekdays · 8:00 AM", or undefined where this OpenBot has no morning brief (no row). */
  brief?: { summary: string; onPress: () => void };
  /** Where this OpenBot has checks across Bots: their row. */
  checks?: { onPress: () => void };
}) {
  return (
    <Rows iconless>
      <Row
        title="Proactivity"
        description={
          proactivity.allowed
            ? "Let your Bots look for work that needs your input."
            : "Turned off by your admin."
        }
        chevron={false}
        trailing={
          <Toggle
            label="Proactivity"
            value={proactivity.allowed && proactivity.on}
            disabled={!proactivity.allowed || proactivity.disabled}
            onValueChange={proactivity.onChange}
          />
        }
      />
      {brief ? (
        <Row
          title="Morning brief"
          description={brief.summary}
          onPress={brief.onPress}
        />
      ) : null}
      {checks ? (
        <Row
          title="Checks across Bots"
          description="Schedule, connections and recent checks."
          onPress={checks.onPress}
        />
      ) : null}
    </Rows>
  );
}

/** Where updates go: each kind, with where it goes, opening its switches. */
export function WhereUpdatesGo({
  kinds,
}: {
  kinds: {
    key: string;
    title: string;
    summary?: string;
    onPress: () => void;
  }[];
}) {
  return (
    <Section title="Where updates go">
      <Rows iconless>
        {kinds.map((kind) => (
          <Row
            key={kind.key}
            title={kind.title}
            description={kind.summary}
            onPress={kind.onPress}
          />
        ))}
      </Rows>
    </Section>
  );
}

/**
 * One kind's page: what the kind is, a switch for each way it can go, and that it stays in OpenBot too. With no way to
 * send by here, the sentence saying so in place of the switches.
 */
export function KindChannels({
  description,
  channels,
  name,
  disabled,
  onChange,
  none,
  stays,
}: {
  description: string;
  channels: { id: string; title: string; on: boolean }[];
  /** A switch's spoken name: what goes, and by which way. */
  name: (channel: string) => string;
  disabled: boolean;
  onChange: (channel: string, on: boolean) => void;
  /** Said where nothing can carry it. */
  none: string;
  /** Said under the switches. */
  stays: string;
}) {
  return (
    <>
      <Text tone="muted" className="px-1 text-sm leading-5">
        {description}
      </Text>
      <Section title="Where updates go">
        {channels.length === 0 ? (
          <Text tone="muted" className="px-1 text-sm leading-5">
            {none}
          </Text>
        ) : (
          <Rows iconless>
            {channels.map((channel) => (
              <Row
                key={channel.id}
                title={channel.title}
                chevron={false}
                trailing={
                  <Toggle
                    label={name(channel.title)}
                    value={channel.on}
                    disabled={disabled}
                    onValueChange={(on) => onChange(channel.id, on)}
                  />
                }
              />
            ))}
          </Rows>
        )}
      </Section>
      {channels.length ? (
        <Text tone="muted" className="px-1 text-sm leading-5">
          {stays}
        </Text>
      ) : null}
    </>
  );
}
