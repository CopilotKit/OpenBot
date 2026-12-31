import * as React from "react";
import { IconChevronDown } from "@/components/icons";
import { PageRows } from "@/components/layout/page-shell";
import { BeforeAfter } from "@/components/settings-tools/admin-card-parts";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { ToolPermissionsReviewLevel } from "@/lib/api/generated/model";
import { toolInWords } from "@/lib/plugins/tool-words";
import {
  changedRows,
  type ToolPermissionReview,
  type ToolPermissionReviewRow,
} from "@/lib/tool-permissions/queries";

/**
 * The parts of a review of many action permissions at once, as the connector's Read only screen
 * draws it: the counts in sentences, then "Review N changes", which opens every changed action in
 * place, grouped by which way it moves, each with its setting before and after.
 */

/** Plural words for a count: "1 action", "26 actions". */
export const countOf = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** What applies to an action, as the connector page names each level. */
const EFFECTIVE_WORDS: Record<string, string> = {
  always_allow: "Always allow",
  needs_approval: "Needs approval",
  members_choose: "Members choose",
  always_ask: "Always ask",
  blocked: "Blocked",
};

/** One side of a row's change: Read only names itself, so a block by it reads apart from a stored one. */
export function levelWords(level: ToolPermissionsReviewLevel): string {
  if (level.blockedByReadOnly) return "Blocked by Read only";
  return EFFECTIVE_WORDS[level.effective] ?? "Set another way";
}

/** The sentences a review leads with, from its totals and rows. Read only on, or turning it off. */
export function readOnlySentences(
  review: ToolPermissionReview,
  appName: string,
): string[] {
  const { totals } = review;
  const turningOn = review.readOnly?.after !== false;
  if (turningOn) {
    const blocked =
      totals.willChange === 0
        ? "Every action that can change something is already blocked."
        : `${countOf(totals.willChange, "more action")} will be blocked.${
            totals.alreadyBlocked > 0
              ? ` ${totals.alreadyBlocked.toLocaleString()} ${totals.alreadyBlocked === 1 ? "is" : "are"} already blocked.`
              : ""
          }`;
    return [
      blocked,
      `${countOf(totals.reads, "read permission")} ${totals.reads === 1 ? "stays" : "stay"} as ${totals.reads === 1 ? "it is" : "they are"}.`,
      "New and unknown actions are blocked unless confirmed read-only.",
    ];
  }
  // Turning it off: which actions open up, which ask first, and which stay blocked by their own setting.
  const { loosens } = changedRows(review);
  const askFirst = loosens.filter(
    (row) => row.after.effective === "always_ask",
  ).length;
  const available = loosens.length - askFirst;
  const stayBlocked = review.rows.filter(
    (row) => row.before.blockedByReadOnly && row.after.effective === "blocked",
  ).length;
  const lines: string[] = [];
  if (available > 0)
    lines.push(
      `${countOf(available, "action")} will follow ${available === 1 ? "its" : "their"} own setting again.`,
    );
  if (askFirst > 0)
    lines.push(`${countOf(askFirst, "action")} will ask first every time.`);
  if (stayBlocked > 0)
    lines.push(
      `${countOf(stayBlocked, "action")} ${stayBlocked === 1 ? "stays" : "stay"} blocked by ${stayBlocked === 1 ? "its" : "their"} own setting.`,
    );
  if (lines.length === 0)
    lines.push(
      `Every action of ${appName} that can change something stays blocked by its own setting.`,
    );
  lines.push("New actions will follow the usual defaults.");
  return lines;
}

function ReviewRow({
  appId,
  row,
}: {
  appId: string;
  row: ToolPermissionReviewRow;
}) {
  const { label } = toolInWords(appId, {
    name: row.toolName,
    title: row.title,
    description: row.description,
  });
  return (
    <Item data-review-row={row.toolName} size="sm">
      <ItemContent className="min-w-0 gap-1">
        <ItemTitle className="line-clamp-2 w-auto wrap-anywhere">
          {label}
        </ItemTitle>
        <ItemDescription className="line-clamp-none text-xs">
          <BeforeAfter
            line={{
              label,
              before: levelWords(row.before),
              after: levelWords(row.after),
            }}
          />
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}

function RowGroup({
  appId,
  label,
  rows,
}: {
  appId: string;
  label: string;
  rows: readonly ToolPermissionReviewRow[];
}) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={label} className="mt-4 first:mt-0">
      <p className="font-medium text-muted-foreground text-xs">{`${label} · ${rows.length.toLocaleString()}`}</p>
      <PageRows>
        {rows.map((row, index) => (
          <React.Fragment key={row.ref}>
            <ReviewRow appId={appId} row={row} />
            {index !== rows.length - 1 ? <Separator /> : null}
          </React.Fragment>
        ))}
      </PageRows>
    </section>
  );
}

/**
 * "Review N changes": closed at first, so the sentences above are what is read, and opened in place
 * to every action that changes, stricter ones first. A loosening is always its own group, so it is
 * never lost among the others.
 */
export function ReviewChanges({
  appId,
  review,
}: {
  appId: string;
  review: ToolPermissionReview;
}) {
  const { tightens, loosens } = changedRows(review);
  const count = tightens.length + loosens.length;
  if (count === 0) return null;
  return (
    <Collapsible className="mt-4">
      <CollapsibleTrigger
        render={<Button className="-ml-2" size="sm" variant="ghost" />}
      >
        {`Review ${countOf(count, "change")}`}
        <IconChevronDown
          className="transition-transform in-data-[panel-open]:rotate-180"
          data-icon="inline-end"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2">
          <RowGroup appId={appId} label="Stricter" rows={tightens} />
          <RowGroup appId={appId} label="Less strict" rows={loosens} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
