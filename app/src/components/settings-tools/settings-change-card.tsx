import {
  AFFECTED_EFFECTS,
  changeRows,
  type SettingsAffected,
  type SettingsAffectedEffect,
  type SettingsChange,
} from "@openbot/shared/approval-body";
import type { ReactNode } from "react";
import { Badge, type Tone } from "@/components/gallery/frame";
import {
  type Icon,
  IconArrowDown,
  IconSettings,
  IconUsers,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import { type CardBot, CardMark } from "./card-bot";
import { ScreenLink, type SettingsScreenLink } from "./screen-link";

/**
 * The shared card for a change to OpenBot's settings: what it was, what it is now, in the words the
 * settings screens use, and who else it reaches.
 *
 * Drawn twice for one change: on the approval card while it waits for the person (`SettingsChangeRows`
 * inside the decision card), and as the call's own card once it ran or was refused. Built for the
 * chat column: before sits over after, never beside it, so a long value wraps instead of squeezing.
 */

/*
 * A change and the rows it draws are read by the one rule every app's approval reads (shared/approval-body.ts), so
 * OpenBot Mobile shows the same before, after and who it reaches.
 */
export type {
  SettingsAffected,
  SettingsAffectedEffect,
  SettingsChange,
  SettingsChangeRow,
} from "@openbot/shared/approval-body";
export {
  approvalChangeOf,
  changeRows,
  settingsChangeOf,
} from "@openbot/shared/approval-body";

/** The tone of each effect's badge, beside the word every app says for it. */
const EFFECT: Record<SettingsAffectedEffect, { label: string; tone: Tone }> = {
  gains: { label: AFFECTED_EFFECTS.gains, tone: "positive" },
  loses: { label: AFFECTED_EFFECTS.loses, tone: "negative" },
  changes: { label: AFFECTED_EFFECTS.changes, tone: "caution" },
  joins: { label: AFFECTED_EFFECTS.joins, tone: "positive" },
  leaves: { label: AFFECTED_EFFECTS.leaves, tone: "negative" },
};

/** Where a change is, as the badge says it. */
export type SettingsChangeState =
  | "running"
  | "waiting"
  | "done"
  | "refused"
  | "failed"
  | "stopped";

/**
 * The badge for each state, in the words every settings card uses: the one table, read by each frame
 * a card is drawn in (this card, `AdminChangeCard`, `BotCardFrame`, `SettingsReadCard`), so a state
 * added later is worded everywhere at once.
 */
export const STATE_BADGES: Record<
  SettingsChangeState,
  { label: string; tone: Tone }
> = {
  running: { label: "Changing", tone: "neutral" },
  waiting: { label: "Waiting for you", tone: "caution" },
  done: { label: "Changed", tone: "positive" },
  refused: { label: "Not changed", tone: "negative" },
  failed: { label: "Didn't work", tone: "negative" },
  stopped: { label: "Stopped", tone: "neutral" },
};

/**
 * The before and after, row by row, and who it reaches. For the approval card and the result card.
 */
export function SettingsChangeRows({
  change,
  state = "done",
}: {
  change: SettingsChange;
  state?: SettingsChangeState;
}) {
  const rows = changeRows(change);
  // Not made: the after is what would have been, so it is drawn as a proposal, never as a fact.
  const proposed = state !== "done";
  return (
    <div className="flex flex-col gap-3" data-slot="settings-change-rows">
      {rows.length > 0 ? (
        <dl className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
          {rows.map((row) => (
            <div
              className="flex flex-col gap-1.5 px-3 py-2.5"
              data-setting={row.label}
              key={row.label}
            >
              <dt className="text-muted-foreground text-xs">{row.label}</dt>
              <dd className="flex flex-col gap-1 text-sm">
                <span
                  className={cn(
                    "whitespace-pre-line break-words text-muted-foreground",
                    row.before !== null && "line-through decoration-1",
                  )}
                  data-value="before"
                >
                  {row.before ?? "Not set"}
                </span>
                <IconArrowDown
                  aria-hidden
                  className="size-3.5 text-muted-foreground"
                />
                <span
                  className={cn(
                    "whitespace-pre-line break-words font-medium",
                    proposed && "text-foreground/80",
                  )}
                  data-value="after"
                >
                  {row.after ?? "Not set"}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {change.affected ? <Affected affected={change.affected} /> : null}
    </div>
  );
}

/** Who a change reaches: the sentence, then the people by name with what happens to each. */
function Affected({ affected }: { affected: string | SettingsAffected }) {
  const summary = typeof affected === "string" ? affected : affected.summary;
  const people = typeof affected === "string" ? [] : affected.people;
  const more =
    typeof affected === "string"
      ? 0
      : Math.max(0, affected.count - people.length);
  return (
    <div className="flex flex-col gap-2" data-slot="settings-affected">
      <p className="flex items-start gap-1.5 text-muted-foreground text-xs">
        <IconUsers aria-hidden className="mt-px size-3.5 shrink-0" />
        <span>{summary}</span>
      </p>
      {people.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {people.map((person) => (
            <li
              className="flex items-center justify-between gap-3 text-sm"
              data-person={person.email || person.name}
              key={person.email || person.name}
            >
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{person.name}</span>
                {person.email ? (
                  <span className="truncate text-muted-foreground text-xs">
                    {person.email}
                  </span>
                ) : null}
              </span>
              {person.effect ? (
                <Badge tone={EFFECT[person.effect].tone}>
                  {EFFECT[person.effect].label}
                </Badge>
              ) : null}
            </li>
          ))}
          {more > 0 ? (
            <li className="text-muted-foreground text-xs">
              And {more} more {more === 1 ? "person" : "people"}.
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * The card a settings change draws in the conversation: what changed (or would have), its state,
 * and the screen it lives on.
 */
export function SettingsChangeCard({
  title,
  icon: Icon = IconSettings,
  change,
  state,
  reason,
  link,
  lead,
  children,
  stateLabels,
  bot,
}: {
  /** What was changed, as its screen is titled: "Your settings", "Organization settings". */
  title: string;
  /** The one Bot it changes, drawn as its orb in place of the icon's tile, the icon at its foot. */
  bot?: CardBot | null;
  /**
   * The badge's words where a card's change is not a change to a setting: an app added reads
   * "Added", not "Changed". Each state left out keeps the shared word.
   */
  stateLabels?: Partial<Record<SettingsChangeState, string>>;
  icon?: Icon;
  /** What the rows are about, drawn over them: the app a Bot's actions are in. */
  lead?: ReactNode;
  /** Null while it runs, or when it was refused before a change was worked out. */
  change: SettingsChange | null;
  state: SettingsChangeState;
  /** Why it was refused or didn't work, in the person's words. */
  reason?: string;
  link?: SettingsScreenLink;
  children?: ReactNode;
}) {
  const badge = {
    ...STATE_BADGES[state],
    label: stateLabels?.[state] ?? STATE_BADGES[state].label,
  };
  // Nothing under the header yet (a change still running): the header is the whole card.
  const body = Boolean(reason || change || lead || children || link);
  return (
    <figure
      aria-busy={state === "running"}
      className="my-2 w-full max-w-2xl overflow-hidden rounded-xl border border-border bg-card"
      data-settings-card
      data-state={state}
    >
      <figcaption
        className={cn(
          "flex items-start gap-3 px-4 py-3",
          body && "border-border border-b",
        )}
      >
        <CardMark bot={bot} icon={Icon} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            {/* Wraps rather than cut off: a title like "Change which Bots your Chief of Staff
                hears from" is the whole of what the card did, and a phone's chat column is narrow. */}
            <p className="min-w-0 font-medium text-sm [overflow-wrap:anywhere]">
              {title}
            </p>
            <Badge tone={badge.tone}>{badge.label}</Badge>
          </div>
          {change?.summary ? (
            <p className="text-muted-foreground text-xs">{change.summary}</p>
          ) : null}
        </div>
      </figcaption>
      {body ? (
        <div className="flex flex-col gap-3 px-4 py-3">
          {lead}
          {reason ? (
            <p
              className={cn(
                "text-sm",
                state === "failed" || state === "refused"
                  ? "text-foreground"
                  : "text-muted-foreground",
              )}
              role={state === "failed" ? "alert" : "status"}
            >
              {reason}
            </p>
          ) : null}
          {change ? <SettingsChangeRows change={change} state={state} /> : null}
          {children}
          {link ? <ScreenLink {...link} /> : null}
        </div>
      ) : null}
    </figure>
  );
}
