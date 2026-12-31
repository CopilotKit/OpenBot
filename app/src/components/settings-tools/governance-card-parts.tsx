import { dateTimeFormat } from "@openbot/shared/time-text";
import { type ComponentType, Fragment, type ReactNode } from "react";
import { useUnfold } from "@/components/gallery/fold";
import {
  type Icon,
  IconAlertTriangle,
  IconChevronDown,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import {
  type AdminCardState,
  AdminChangeCard,
  CardLabel,
  CardRows,
  ChangeRows,
} from "./admin-card-parts";
import {
  type GovernanceChange,
  type GovernanceScreen,
  withoutProtectionSentence,
} from "./governance-tool-results";
import { ProtectionNotice } from "./protection-badge";
import type { SettingsToolCallState } from "./registry";
import { openScreen, ScreenLinks } from "./screen-link";
import { SettingsReadCard } from "./settings-read-card";

/**
 * The two frames every governance card is drawn in, so a read and a change look like the settings
 * cards beside them: a read in the read card's frame (`settings-read-card.tsx`), a change in the
 * admin cards' frame (`admin-card-parts.tsx`), whose badge says Changing, Changed or Not changed.
 *
 * A change leads with which way it moves protection, then its before and after, then what only this
 * tool shows, then the screens it lives on. Stacked: the chat column is narrow.
 */

/** Links to the screens a result shows on, in the words every settings card uses. */
export function GovernanceScreenLinks({
  screens,
}: {
  screens: readonly GovernanceScreen[];
}) {
  return (
    <ScreenLinks
      links={screens.map((screen) => ({
        to: screen.path,
        label: openScreen(screen.label),
      }))}
    />
  );
}

/** A read: its title, a line under it, what it found, and the screens to open. */
export function GovernanceReadCard({
  title,
  caption,
  icon,
  state,
  reason,
  screens,
  wrapTitle,
  children,
}: {
  title: string;
  caption?: string;
  icon: Icon;
  state: SettingsToolCallState;
  reason?: string;
  screens?: readonly GovernanceScreen[];
  wrapTitle?: boolean;
  children?: ReactNode;
}) {
  return (
    <SettingsReadCard
      caption={caption}
      icon={icon}
      reason={reason}
      state={state}
      title={title}
      wrapTitle={wrapTitle}
    >
      {children}
      {screens && screens.length > 0 ? (
        <GovernanceScreenLinks screens={screens} />
      ) : null}
    </SettingsReadCard>
  );
}

/** More rows than this and a change's rows start closed, behind "Review N changes". */
export const ROWS_SHOWN_OPEN = 10;

/** Which way it moves protection, and the change row by row: the approval card's body and the done card's. */
export function GovernanceChangeDetails({
  change,
  icon,
  made,
  headline = false,
  collapse = false,
}: {
  change: GovernanceChange;
  icon: ComponentType<{ className?: string }>;
  /** False while it waits or once refused: the label says what it would change. */
  made: boolean;
  /** Say the change in a sentence, for the approval card, whose title names only what is asked. */
  headline?: boolean;
  /**
   * Start the rows closed behind "Review N changes", under the summary: a change to many actions at
   * once (Read only on a connector, a group of its actions) is one decision, read from its summary,
   * and its rows are there to check. A change of more than `ROWS_SHOWN_OPEN` rows always starts closed.
   */
  collapse?: boolean;
}) {
  const closed = collapse || change.changes.length > ROWS_SHOWN_OPEN;
  return (
    <div className="space-y-3" data-governance-change>
      <ProtectionNotice protection={change.protection} />
      {headline ? (
        <p className="font-medium text-sm">
          {withoutProtectionSentence(change.summary)}
        </p>
      ) : null}
      {change.changes.length === 0 ? null : closed ? (
        <ClosedChangeRows changes={change.changes} icon={icon} />
      ) : (
        <div>
          <CardLabel>
            {made ? "What changes" : "What it would change"}
          </CardLabel>
          <ChangeRows changes={change.changes} icon={icon} />
        </div>
      )}
    </div>
  );
}

/**
 * A change's rows behind one press: "Review 26 changes", opened in place. Closed at first, so the
 * summary above is what is read, and never cut: every row is there once it is open. Drawn in a card
 * folded to fit the chat (the approval card's body), opening it opens that fold too, so one press
 * shows every row rather than three of them over a second Show all.
 */
function ClosedChangeRows({
  changes,
  icon,
}: {
  changes: GovernanceChange["changes"];
  icon: ComponentType<{ className?: string }>;
}) {
  const unfold = useUnfold();
  return (
    <Collapsible
      data-change-rows="closed-at-first"
      onOpenChange={(open) => {
        if (open) unfold();
      }}
    >
      <CollapsibleTrigger
        render={<Button className="-ml-2" size="sm" variant="ghost" />}
      >
        {`Review ${counted(changes.length, "change")}`}
        <IconChevronDown
          className="transition-transform in-data-[panel-open]:rotate-180"
          data-icon="inline-end"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-1.5">
          <ChangeRows changes={changes} icon={icon} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * A change as the conversation keeps it: titled with what it does, the protection notice and rows
 * once it has them, `children` for what only this tool shows, and its screens once it is made.
 */
export function GovernanceChangeCard({
  title,
  caption,
  icon,
  rowIcon,
  state,
  message,
  change,
  screens,
  children,
  summaryInBody = false,
  collapse = false,
}: {
  /** What was asked, said before there is a result to name it. */
  title: string;
  caption: string;
  icon: ComponentType<{ className?: string }>;
  rowIcon?: ComponentType<{ className?: string }>;
  state: AdminCardState;
  message?: string;
  change: GovernanceChange | null;
  screens?: readonly GovernanceScreen[];
  children?: ReactNode;
  /**
   * Keep `title` as the card's title and say the summary as the first line of its body: a summary of
   * several sentences (what a change to many actions does) is read, not scanned as a title.
   */
  summaryInBody?: boolean;
  /** Start the change's rows closed (`GovernanceChangeDetails`). */
  collapse?: boolean;
}) {
  const done = state === "done";
  const links = done && screens && screens.length > 0;
  const body = change || children || links;
  return (
    <AdminChangeCard
      caption={caption}
      footer={
        body ? (
          <div className="space-y-3">
            {change ? (
              <GovernanceChangeDetails
                change={change}
                collapse={collapse}
                headline={summaryInBody}
                icon={rowIcon ?? icon}
                made={done}
              />
            ) : null}
            {children}
            {links ? <GovernanceScreenLinks screens={screens} /> : null}
          </div>
        ) : null
      }
      icon={icon}
      message={message}
      state={state}
      title={
        change && !summaryInBody
          ? withoutProtectionSentence(change.summary)
          : title
      }
    />
  );
}

/** One row of a list, keyed: what `RowList` draws. */
export type KeyedRow = { key: string; row: ReactNode };

/** Rows in the admin cards' bordered group, divided as `PageRows` divides them. */
export function RowList({ rows }: { rows: readonly KeyedRow[] }) {
  return (
    <CardRows>
      {rows.map(({ key, row }, index) => (
        <Fragment key={key}>
          {index > 0 ? <Separator /> : null}
          {row}
        </Fragment>
      ))}
    </CardRows>
  );
}

/** A labelled group of rows: the small heading the admin cards use, then the rows. */
export function RowGroup({
  label,
  rows,
  after,
}: {
  label: string;
  rows: readonly KeyedRow[];
  /** A line under the rows: how many more there are. */
  after?: ReactNode;
}) {
  return (
    <section data-section={label}>
      <CardLabel>{label}</CardLabel>
      <RowList rows={rows} />
      {after ? (
        <p className="mt-1.5 text-muted-foreground text-xs">{after}</p>
      ) : null}
    </section>
  );
}

/** Something that may not go as the person expects, as the screens say a warning. */
export function WarningLine({ children }: { children: ReactNode }) {
  return (
    <p className="flex gap-1.5 text-sm text-warning" data-warning>
      <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

/** What stops a draft being saved, as the screens say a problem. */
export function ProblemLine({ children }: { children: ReactNode }) {
  return (
    <p className="text-destructive text-sm" data-problem>
      {children}
    </p>
  );
}

/** The sentence a draft was written from, quoted as the person said it. */
export function FromWords({ words }: { words: string }) {
  if (!words.trim()) return null;
  return (
    <div>
      <CardLabel>From your words</CardLabel>
      <p className="break-words text-sm">“{words.trim()}”</p>
    </div>
  );
}

/** Plural words for a count: "1 action", "3 actions". */
export const counted = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

const WHEN = dateTimeFormat({
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** A moment as Activity's rows say it, in the reader's own time: "Dec 6, 14:02". */
export function whenWords(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : WHEN.format(at);
}
