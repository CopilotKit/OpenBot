import type * as React from "react";
import { useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../ui/collapsible";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemListVariant,
  ItemMedia,
  ItemTitle,
} from "../ui/item";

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
      <div className="min-h-0 flex-1 overflow-y-auto" ref={scroller}>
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
  if (!learnMore) return <p className={cn(text, className)}>{children}</p>;
  return (
    <Collapsible className={className}>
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
  titleAside,
  introBesideMedia = false,
}: {
  action?: React.ReactNode;
  description?: React.ReactNode;
  learnMore?: React.ReactNode;
  /** A mark before the title, such as an app's logo tile. */
  media?: React.ReactNode;
  /**
   * The description under the title, beside the mark, at 16px: a page about one thing, as the
   * design draws a template's page. Otherwise it runs under the whole row, at the intro's 14px.
   * On a phone the header stacks, as the design draws it there: the mark, the word in `titleAside`
   * over the title, the description, then the action under them, left-aligned.
   */
  introBesideMedia?: boolean;
  title: string;
  /**
   * A word after the title, on its line, in `muted-foreground`: what kind of thing the page is about
   * (a template's category). Outside the heading, so the page's name stays the title alone. On a
   * phone it sits over the title instead, where a long name leaves it room.
   */
  titleAside?: React.ReactNode;
}) {
  /*
   * A title is often a name somebody chose (a Bot's, a team's, an app's). It wraps, and a name with
   * nowhere to break (one 80-character word) breaks where it reaches the edge, never past it.
   */
  const heading = (
    <h1
      className="min-w-0 text-balance font-semibold text-2xl tracking-tight [overflow-wrap:anywhere]"
      data-slot="page-title"
    >
      {title}
    </h1>
  );
  const named = titleAside ? (
    <div className="flex min-w-0 flex-col-reverse items-start sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-x-2">
      {heading}
      <span className="text-muted-foreground text-sm">{titleAside}</span>
    </div>
  ) : (
    heading
  );
  if (media && introBesideMedia)
    return (
      <header
        className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between"
        data-slot="page-header"
      >
        <div className="grid min-w-0 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center sm:gap-x-3">
          {/* 16px over the words on a phone, where the mark stands on its own line. */}
          <div className="max-sm:mb-2">{media}</div>
          {named}
          {description ? (
            <PageIntro
              className="text-base sm:col-start-2"
              learnMore={learnMore}
            >
              {description}
            </PageIntro>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </header>
    );
  return (
    <header className="flex flex-col gap-2" data-slot="page-header">
      <div className="flex flex-row items-center justify-between gap-4">
        {/* A title with no spaces in it, a site's address on Sign in to…, wraps where it must
            instead of pushing the page sideways on a phone. */}
        {media ? (
          <div className="flex min-w-0 items-center gap-3">
            {media}
            {named}
          </div>
        ) : (
          named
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
 * The gap above a section is what stops the eye running two groups of unrelated decisions together.
 * It is 36px, as the design spaces them: the rows are cards, and their edges already part one group
 * from the next.
 *
 * The title is the rows' own size, 16px semibold, as the design draws it: a card's title is 16px
 * semibold too, so the section reads as the head of its cards rather than a label floating over
 * them. A count of what the section lists goes in `count`, after the title. The description is one
 * sentence, 4px under the title. A longer explanation goes in `learnMore`.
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
    <section className={cn("mt-9", className)} id={id}>
      {title ? (
        <div
          className={cn(
            "flex flex-row items-center justify-between gap-4",
            // Tall enough for the action's button; a label on its own sits close to its rows.
            action ? "min-h-8" : null,
          )}
        >
          <h2
            className="text-balance font-semibold text-base text-foreground"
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
        <PageIntro className="mt-1" learnMore={learnMore}>
          {description}
        </PageIntro>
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
 * The rows of a list: each row a card of its own, 8px from the next, as the design draws a list of
 * settings.
 *
 * Rows are `<Item size="sm">` with a `<Separator />` between them, as before: every row here takes
 * `Item`'s `card` variant unless it names its own, and a divider between two rows is the 8px between
 * two cards. The cards span the column, so their edges line up with the section's title above them.
 * Rendering nothing when there is nothing is deliberate — an empty list reads as nothing to see yet.
 *
 * A setting's row carries its icon (`ItemMedia variant="icon"`, a 44px tile on a card); a row in a
 * list of things, such as skills, keys or people, has none.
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
        "mt-3",
        /*
         * A row's words keep at least 128px. On a phone its actions could just fit beside a long
         * name and leave it a sliver: with a floor on the words, the actions wrap onto a line of their
         * own instead.
         */
        "[&_[data-slot=item-content]]:min-w-32",
        /*
         * A divider between rows is the gap between two cards, at any depth: a screen may wrap each
         * row and its divider, as Admin does to stagger them in. A line inside a row stays a line.
         */
        "[&_[data-slot=separator][data-orientation=horizontal]:not([data-slot=item]_*)]:h-2 [&_[data-slot=separator][data-orientation=horizontal]:not([data-slot=item]_*)]:bg-transparent",
        // Two rows a screen puts side by side with no divider are 8px apart too.
        "[&_[data-slot=item]+[data-slot=item]]:mt-2",
        // A list right under another reads as one: its first card 8px under the last.
        "[[data-slot=page-rows]+&]:mt-2",
        className,
      )}
      data-slot="page-rows"
    >
      <ItemListVariant variant="card">{children}</ItemListVariant>
    </div>
  );
}

/**
 * The card a page-sized form sits in: the fields, then its buttons on the right.
 *
 * For a screen that exists to fill something in, reached from a list by its Add button, with
 * `PageShell`'s back button returning to it. A form keeps its card: its fields need an edge to sit
 * in, where a list of rows reads as a list without one.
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
    <div
      className={cn("rounded-lg border border-border bg-card p-4", className)}
    >
      {children}
      {footer ? (
        <div className="mt-6 flex flex-wrap justify-end gap-2">{footer}</div>
      ) : null}
    </div>
  );
}

/**
 * What a section says when it has nothing to list: the row that will be there without its card, as
 * the design draws an empty list (its Empty state, "No matches").
 *
 * It is the row's parts with the card left out: no fill, no hairline, its tile at the column's
 * edge, so it never reads as a row someone can open. The icon, on the row's 44px tile, says what
 * kind of thing would be here, the title says that there is none, the description says how one
 * arrives, and `action` is the button that adds the first one, at the row's end where a row keeps
 * its control.
 *
 * Only the description is required. A section that is empty for a reason rather than because
 * nothing was added yet (a feature turned off, a search with no match) can say just that. Its
 * words are never cut short: unlike a row's line, the description runs as long as it needs.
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
    <Item
      className={cn(
        // The card's look without the card: no fill, no hairline, no inset.
        "mt-3 border-0 bg-transparent p-0",
        /*
         * Its words keep at least 192px, so on a phone the button goes under them, at the card's
         * left, rather than leaving them a column a few words wide.
         */
        "[&>[data-slot=item-content]]:min-w-48",
      )}
      data-page-empty=""
      size="sm"
      variant="card"
    >
      {Icon ? (
        <ItemMedia variant="icon">
          <Icon />
        </ItemMedia>
      ) : null}
      <ItemContent>
        {title ? <ItemTitle>{title}</ItemTitle> : null}
        {children ? (
          <ItemDescription className="line-clamp-none text-pretty">
            {children}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {action ? <ItemActions>{action}</ItemActions> : null}
    </Item>
  );
}
