import { withoutTitle } from "@openbot/shared/title-once";
import { approvalPhrase } from "@openbot/shared/tool-name";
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

/** One row of a change, as the server words it. */
export type SettingsChangeRow = {
  /** The setting's name on its screen, e.g. "Standing instructions". */
  label: string;
  /** The value before, in words. Null when it wasn't set. */
  before: string | null;
  /** The value after, in words. Null when it's cleared. */
  after: string | null;
};

/**
 * A change, as a write's output and the approval card carry it. `changes` is the change in words;
 * without it the card lists the top-level values of `before` and `after` that differ.
 */
export type SettingsChange = {
  summary: string;
  before?: unknown;
  after?: unknown;
  changes?: SettingsChangeRow[];
  affected?: string | SettingsAffected;
  /**
   * Which way a change to a security control moves protection, and why, for the tool's own approval
   * body to lead with (the governance tools). Carried as the server sent it.
   */
  protection?: unknown;
};

/** How one person is affected by a change. */
export type SettingsAffectedEffect =
  | "gains"
  | "loses"
  | "changes"
  | "joins"
  | "leaves";

/** Who a change reaches: a sentence, how many in all, and up to 12 of them by name. */
export type SettingsAffected = {
  summary: string;
  count: number;
  people: { name: string; email: string; effect?: SettingsAffectedEffect }[];
};

const EFFECT: Record<SettingsAffectedEffect, { label: string; tone: Tone }> = {
  gains: { label: "Gains", tone: "positive" },
  loses: { label: "Loses", tone: "negative" },
  changes: { label: "Changes", tone: "caution" },
  joins: { label: "Joins", tone: "positive" },
  leaves: { label: "Leaves", tone: "negative" },
};

/** Who a change reaches, as the server sent it, or undefined. */
function affectedOf(value: unknown): string | SettingsAffected | undefined {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return undefined;
  const { summary, count, people } = value as Record<string, unknown>;
  if (typeof summary !== "string") return undefined;
  const listed = Array.isArray(people)
    ? people.flatMap((person): SettingsAffected["people"] => {
        if (!person || typeof person !== "object") return [];
        const { name, email, effect } = person as Record<string, unknown>;
        if (typeof name !== "string") return [];
        return [
          {
            name,
            email: typeof email === "string" ? email : "",
            ...(typeof effect === "string" && effect in EFFECT
              ? { effect: effect as SettingsAffectedEffect }
              : {}),
          },
        ];
      })
    : [];
  return {
    summary,
    count: typeof count === "number" ? count : listed.length,
    people: listed,
  };
}

/** Where a change is, as the badge says it. */
export type SettingsChangeState =
  | "running"
  | "waiting"
  | "done"
  | "unchanged"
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
  // Already as asked: nothing went wrong, so never drawn as a refusal or an error.
  unchanged: { label: "Nothing to change", tone: "neutral" },
  refused: { label: "Not changed", tone: "negative" },
  failed: { label: "Didn't work", tone: "negative" },
  stopped: { label: "Stopped", tone: "neutral" },
};

/** A change as the server sent it, or null when it isn't one. */
export function settingsChangeOf(value: unknown): SettingsChange | null {
  if (!value || typeof value !== "object") return null;
  const change = value as Record<string, unknown>;
  if (typeof change.summary !== "string") return null;
  const rows = Array.isArray(change.changes)
    ? change.changes.flatMap((row): SettingsChangeRow[] => {
        if (!row || typeof row !== "object") return [];
        const { label, before, after } = row as Record<string, unknown>;
        if (typeof label !== "string") return [];
        return [
          {
            label,
            before: typeof before === "string" ? before : null,
            after: typeof after === "string" ? after : null,
          },
        ];
      })
    : undefined;
  const affected = affectedOf(change.affected);
  return {
    summary: change.summary,
    before: change.before,
    after: change.after,
    ...(rows ? { changes: rows } : {}),
    ...(affected ? { affected } : {}),
    ...(change.protection !== undefined
      ? { protection: change.protection }
      : {}),
  };
}

/**
 * The change an approval would make, as every approval body draws it (the conversation's card, the
 * decision dock, Inbox): its summary never opens by saying the card's title again
 * (shared/title-once.ts). The stop-all card read "Stop 2 jobs in this conversation" over "Stop 2 jobs
 * in this conversation. What each finished stays done". Null when the approval makes no change.
 */
export function approvalChangeOf(action: {
  toolRef: string;
  scope: string;
  args?: unknown;
  target?: unknown;
}): SettingsChange | null {
  const change = settingsChangeOf(
    action.target && typeof action.target === "object"
      ? (action.target as { change?: unknown }).change
      : undefined,
  );
  if (!change) return null;
  return {
    ...change,
    summary: withoutTitle(approvalPhrase(action), change.summary),
  };
}

/** A key as a label: `standingInstructions` reads "Standing instructions". */
function labelOf(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A value in words. */
function inWords(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (Array.isArray(value))
    return value.length === 0 ? null : value.map(inWords).join(", ");
  return JSON.stringify(value);
}

/** The rows to draw: the server's words, or the top-level values that differ. */
export function changeRows(change: SettingsChange): SettingsChangeRow[] {
  if (change.changes && change.changes.length > 0) return change.changes;
  const before =
    change.before && typeof change.before === "object"
      ? (change.before as Record<string, unknown>)
      : {};
  const after =
    change.after && typeof change.after === "object"
      ? (change.after as Record<string, unknown>)
      : {};
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => inWords(before[key]) !== inWords(after[key]))
    .map((key) => ({
      label: labelOf(key),
      before: inWords(before[key]),
      after: inWords(after[key]),
    }));
}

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
