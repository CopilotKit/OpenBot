import type * as React from "react";
import { useLayoutEffect, useRef } from "react";
import { keepsPlace } from "@/lib/list-place";
import { cn } from "@/lib/utils";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../ui/collapsible";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";

/**
 * `prose` is the default because configuration is mostly reading, and every screen uses it so none is
 * wider than another. It is `max-w-3xl`, 768px: room for a row's label
 * and its control side by side. Page and section descriptions use the column's full width, so they line
 * up with the rows under them.
 *
 * `full` exists for one page. An audit log is a table you scan, and forcing it into the prose column
 * would wrap every row. The page is exactly the window's height and does not scroll: the title sits
 * at the pane's left edge, lined up with the table's first column rather than centred above a table
 * that is not, and the children fill what is left, so the table can be the one thing that scrolls.
 * It is not a licence for anything else to be wide. It is no column, so `PageShell` draws it itself.
 *
 * `wide` is `max-w-4xl`, 896px, for a gallery of cards that a person picks out by how they look
 * (Artifacts). In the prose column such a gallery holds two cards a row with empty space beside
 * them; this column holds three on a desktop window. It is for a grid of cards, not for rows or
 * forms, which keep `prose`. `PageShell` widens the column with its class (`WIDE_COLUMN`).
 */
export type ShellWidth = "prose" | "wide" | "full";

/** The `wide` column's measure, over the column's own `max-w-3xl`. */
export const WIDE_COLUMN = "max-w-4xl";

/**
 * The scroller and the centred `prose` column every configuration screen sits in, without the bar. The
 * bar needs the router, so `PageShell` draws it and passes `bar` to say whether it did; this file
 * imports nothing from the router so the extension can render the same column.
 */
export function PageColumn({
  bar,
  children,
  className,
  page,
  stableGutter,
}: {
  bar: boolean;
  children: React.ReactNode;
  className?: string;
  /**
   * Which page this is, by its address. Another one opens at its top, as a browser opens a new
   * page: two Bots, two teams or two routines are one route with other params, so React keeps this
   * scroller between them, and once the next page is drawn at once from what is already known (a
   * duplicated Bot, a page preloaded on hover) it kept the last page's place, half way down a page
   * the person had never seen. A change of search alone (a sheet opening over the page) keeps it.
   */
  page?: string;
  /** Keep the column centred when its content starts or stops overflowing. */
  stableGutter?: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (page === undefined) return;
    const element = scroller.current;
    if (element && element.scrollTop !== 0) element.scrollTop = 0;
  }, [page]);
  return (
    <>
      {/*
       * The scroller. Every shell — app, admin, settings — is exactly the window's height and holds
       * the page in an inset panel that never grows past it, so a page taller than the window
       * scrolls here, inside the panel, and the panel's rounded corners stay on screen.
       *
       * `min-h-0` is the load-bearing half of `min-h-0 flex-1`: a flex item's default `min-height:
       * auto` refuses to shrink below its content, so `flex-1` alone would grow this past the panel
       * and the overflow would be clipped instead of scrolled.
       *
       * Separate from the centred column below so the scrollbar rides the pane's edge instead of
       * appearing inside the measure with content either side of it.
       */}
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto",
          stableGutter && "[scrollbar-gutter:stable_both-edges]",
        )}
        ref={scroller}
        {...keepsPlace("page")}
      >
        <div
          className={cn(
            /*
             * The page's rhythm lives here, so a screen gets it by being a child rather than by
             * choosing a margin. The title block sits 32px above whatever comes first, tighter than
             * the 48px between sections, so the heading reads as part of the page it introduces
             * rather than as one more block at the same distance as all the others. Tabs are the
             * exception: they belong to the title, so they sit 24px under it and the content 32px
             * under them. These outrank the child's own `mt-*`, which is the point: a first section
             * or notice keeps its usual margin everywhere else and loses it only here.
             */
            "mx-auto flex w-full flex-col px-4 pb-16",
            "[&>header+*]:mt-8 [&>header+nav]:mt-6 [&>header+nav+*]:mt-8",
            // Without a bar above it the heading keeps the full original space.
            bar ? "pt-8" : "pt-12",
            "max-w-3xl",
            className,
          )}
        >
          {children}
        </div>
      </div>
    </>
  );
}

/**
 * One short sentence under a title, and the longer explanation behind "Learn more".
 *
 * A page or a section says what it is for in one sentence. Anything longer (how the rules combine,
 * what happens in each case) is there for the person who asks for it, so it opens below the sentence
 * on demand rather than standing between the title and the rows every time. While closed it is
 * hidden until found: find-in-page still reaches it and opens it.
 */
export function PageIntro({
  children,
  className,
  learnMore,
}: {
  children: React.ReactNode;
  className?: string;
  /** The longer explanation. Shown under the sentence after "Learn more" is pressed. */
  learnMore?: React.ReactNode;
}) {
  const text = "text-pretty text-muted-foreground text-sm leading-relaxed";
  if (!learnMore)
    return (
      <p className={cn(text, className)} data-slot="page-intro">
        {children}
      </p>
    );
  return (
    <Collapsible className={className} data-slot="page-intro">
      <p className={text}>
        {children}{" "}
        <CollapsibleTrigger className="cursor-pointer whitespace-nowrap rounded-md text-foreground underline underline-offset-4 outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50">
          Learn more
        </CollapsibleTrigger>
      </p>
      <CollapsibleContent className={cn(text, "mt-2")} hiddenUntilFound>
        {learnMore}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The page's title, its one primary action and its description. */
export function PageHeader({
  action,
  description,
  learnMore,
  media,
  title,
}: {
  action?: React.ReactNode;
  description?: React.ReactNode;
  learnMore?: React.ReactNode;
  /** A mark before the title, such as an app's logo tile. */
  media?: React.ReactNode;
  title: string;
}) {
  /*
   * A title is often a name somebody chose (a Bot's, a team's, an app's). It wraps, and a name with
   * nowhere to break (one 80-character word) breaks where it reaches the edge, never past it. Its
   * longest word is the least it takes beside the action (`basis-[min-content]`): where that doesn't
   * fit, on a phone, the action goes under the title, and no word is split to make room for it.
   */
  const heading = (
    <h1
      className="min-w-0 grow basis-[min-content] text-balance font-semibold text-2xl tracking-tight wrap-break-word"
      data-slot="page-title"
    >
      {title}
    </h1>
  );
  return (
    <header className="flex flex-col gap-2" data-slot="page-header">
      <div className="flex flex-row flex-wrap items-center justify-between gap-x-4 gap-y-3">
        {/* A title with no spaces in it, a site's address on Sign in to…, wraps where it must
            instead of pushing the page sideways on a phone. */}
        {media ? (
          <div className="flex min-w-0 grow basis-[min-content] items-center gap-3">
            {media}
            {heading}
          </div>
        ) : (
          heading
        )}
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {description ? (
        <PageIntro learnMore={learnMore}>{description}</PageIntro>
      ) : null}
    </header>
  );
}

/**
 * A titled group of rows.
 *
 * The gap above a section is deliberately large. These pages are lists of unrelated decisions, and
 * the space is what stops the eye running two of them together — it is doing the work a divider
 * would otherwise do, without drawing a line.
 *
 * The title is a small label above the group, as Claude and Grok draw theirs: the rows are what a
 * person reads, and a bold heading over every group made each page a stack of titles. It keeps the
 * text color, so it reads as a title over the grey description. A count of what the section lists
 * goes in `count`, after the title. The description is one sentence. A longer explanation goes in
 * `learnMore`.
 */
export function PageSection({
  action,
  children,
  className,
  count,
  description,
  id,
  learnMore,
  title,
}: {
  action?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  /** How many things the section lists, drawn after the title ("Skills 22"). The one way to show a count. */
  count?: number;
  /** One sentence. */
  description?: React.ReactNode;
  /** For an address that opens the page at this section, as its hash. */
  id?: string;
  /** The longer explanation, behind "Learn more" after the description. */
  learnMore?: React.ReactNode;
  title?: string;
}) {
  return (
    <section
      className={cn("mt-12", className)}
      data-slot="page-section"
      id={id}
    >
      {title ? (
        <div
          className={cn(
            "flex flex-row items-center justify-between gap-4",
            // Tall enough for the action's button; a label on its own sits close to its rows.
            action ? "min-h-8" : null,
          )}
        >
          <h2
            className="text-balance font-medium text-foreground text-sm"
            data-slot="page-section-title"
          >
            {title}
            {count === undefined ? null : (
              <span
                className="ml-2 font-normal text-muted-foreground tabular-nums"
                data-slot="page-section-count"
              >
                {count}
              </span>
            )}
          </h2>
          {action}
        </div>
      ) : null}
      {description ? (
        <PageIntro learnMore={learnMore}>{description}</PageIntro>
      ) : null}
      {children}
    </section>
  );
}

/**
 * ROWS THAT SAY ALL THEY HOLD, for a screen whose rows are settings: each row's title and
 * description wrap, however narrow the window, instead of stopping at a line or two with "…", and a
 * row with a description keeps its switch, picker or chevron at the top, beside the title. Put it on
 * the screen's frame (`PageShell`'s `className`), so every row on the screen keeps it, whichever file
 * draws the row.
 *
 * FOUND AT 390PX (Proactivity 2): the Chief of Staff's settings cut "Which Bot is your Chief of
 * Staff" and "Proactivity from all your Bots" mid-sentence, and the titles of what it closed. A
 * description is the row's meaning; on a settings screen it is never cut.
 */
export const WHOLE_ROWS = cn(
  "[&_[data-slot=item-description]]:line-clamp-none",
  "[&_[data-slot=item-title]]:[-webkit-line-clamp:unset] [&_[data-slot=item-title]]:overflow-visible",
  "[&_[data-slot=item-title]_.truncate]:whitespace-normal [&_[data-slot=item-title]_.truncate]:overflow-visible",
  "[&_[data-slot=item]:has([data-slot=item-description])]:items-start",
);

/**
 * The page's one card, for a list of rows (`PageRows`) and a form (`PageCard`): a hairline border
 * with a lit top edge, as `Card` draws one, on `card`.
 */
const PAGE_CARD = "rounded-lg border border-border border-t-border-lit bg-card";

/**
 * The rows of a list, in a card, split by hairline dividers.
 *
 * Rows are `<Item size="sm">` with a `<Separator />` between them. The card is drawn as Linear draws
 * its settings: a hairline border with a lit top edge on `card`, each row padded 16px in and 12px
 * up and down, and the dividers stopping 16px short of either side, where the text starts. A row that
 * is a link fills edge to edge on hover. Rendering nothing when there is nothing is deliberate: an
 * empty list reads as nothing to see yet.
 *
 * A row gives itself a leading icon (`ItemMedia variant="icon"`) only where the icon tells rows
 * apart: an app's mark, a file's kind. A glyph beside every row repeats what its title says.
 */
export function PageRows({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        /*
         * The card clips its rows, so a hover fill keeps to its rounded corners, and a row's focus
         * ring is drawn inside the row where the clip can't cut it. The dividers stop at the text at
         * any depth: a screen may wrap each row and its divider, as Admin does to stagger them in.
         *
         * A title over a description comes to about 60px, a lone line is held up to 60px too so a
         * list of short rows keeps an even rhythm, and a description that wraps grows the row.
         * `Item` itself keeps its sizes for rows outside a list.
         */
        "mt-2 overflow-hidden",
        PAGE_CARD,
        "[&_[data-slot=item]]:rounded-none [&_[data-slot=item]]:px-4 [&_[data-slot=item]]:py-3 [&_[data-slot=item]]:min-h-15 [&_[data-slot=item]:focus-visible]:ring-inset",
        // A row's words keep at least 128px, so on a phone the actions wrap onto a line of their own.
        "[&_[data-slot=item-content]]:min-w-32",
        "[&_[data-slot=separator][data-orientation=horizontal]]:mx-4 [&_[data-slot=separator][data-orientation=horizontal]]:w-auto",
        // A list right under another reads as one card, with a divider where the two meet.
        "[&:has(+[data-slot=page-rows])]:rounded-b-none [&:has(+[data-slot=page-rows])]:border-b-0",
        "[[data-slot=page-rows]+&]:mt-0 [[data-slot=page-rows]+&]:rounded-t-none [[data-slot=page-rows]+&]:border-t-0 [[data-slot=page-rows]+&]:before:mx-4 [[data-slot=page-rows]+&]:before:block [[data-slot=page-rows]+&]:before:h-(--hairline) [[data-slot=page-rows]+&]:before:bg-border",
        className,
      )}
      data-slot="page-rows"
    >
      {children}
    </div>
  );
}

/**
 * The card a page-sized form sits in: the fields, then its buttons on the right.
 *
 * For a screen that exists to fill something in, reached from a list by its Add button, with
 * `PageShell`'s back button returning to it. A form has a card as a list does: its fields need an edge
 * to sit in.
 */
export function PageCard({
  children,
  className,
  footer,
}: {
  children: React.ReactNode;
  className?: string;
  /** The form's buttons, Cancel then the primary action. */
  footer?: React.ReactNode;
}) {
  return (
    <div className={cn(PAGE_CARD, "p-4", className)} data-slot="page-card">
      {children}
      {footer ? (
        <div
          className="mt-6 flex flex-wrap justify-end gap-2"
          data-slot="page-card-footer"
        >
          {footer}
        </div>
      ) : null}
    </div>
  );
}

/**
 * What a section says when it has nothing to list, drawn as shadcn's empty state.
 *
 * The dashed outline marks the space where rows will appear. The icon says what kind of
 * thing would be here, the title says that there is none, the description says how one arrives, and
 * `action` is the button that adds the first one when the page has one to offer.
 *
 * Only the description is required. A section that is empty for a reason rather than because
 * nothing was added yet (a feature turned off, a search with no match) can say just that.
 */
export function PageEmpty({
  action,
  children,
  icon: Icon,
  title,
}: {
  action?: React.ReactNode;
  children?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  title?: string;
}) {
  return (
    // `isolate` gives the pattern its own stacking context, so it sits behind the text, not on it.
    <Empty className="relative isolate mt-2 overflow-hidden rounded-lg border border-border">
      {/* The pattern is decoration: see `.empty-pattern` in styles.css and its tokens in theme.css. */}
      <div aria-hidden className="empty-pattern" />
      <EmptyHeader className={title || Icon ? undefined : "max-w-prose"}>
        {Icon ? (
          <EmptyMedia variant="icon">
            <Icon />
          </EmptyMedia>
        ) : null}
        {title ? <EmptyTitle>{title}</EmptyTitle> : null}
        {children ? <EmptyDescription>{children}</EmptyDescription> : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}
