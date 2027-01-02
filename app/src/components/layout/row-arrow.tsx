import { Link, type LinkOptions } from "@tanstack/react-router";
import { IconChevronRight } from "@/components/icons";
import { Button } from "@/components/ui/button";

/*
 * A ROW'S ARROW, IN ONE COLUMN ON EVERY ROW. The arrow at a row's end says the row opens a page of
 * its own, and the design draws it in the same place on every row: at the row's end, its glyph the
 * last thing before the row's padding, whatever sits before it. The row that is a link draws the
 * glyph alone (`RowArrow`). A row that holds a control of its own (a switch, a button) can't be a
 * link, since a control inside a link is two controls answering one click, so its way to the page
 * is a link of its own (`RowArrowLink`).
 *
 * FOUND ON STAGING (1.5, E2E 331): on a Bot's Plugins, the arrow beside a connector's switch sat 6px
 * left of every other row's. It was an icon button, 28px, with the 16px glyph centred in it, so the
 * glyph ended 6px short of the row's end. `RowArrowLink` keeps the button's 28px to press, drawn
 * 6px past the glyph on each side, so the glyph stays in the column.
 */

const GLYPH =
  "icon-chevron-right size-4 shrink-0 text-muted-foreground" as const;

/** The arrow of a row that is itself the link. */
export function RowArrow() {
  return <IconChevronRight aria-hidden className={GLYPH} />;
}

/**
 * The arrow of a row that holds a control of its own: a link to the row's page, named for it, its
 * glyph where every other row's arrow is.
 */
export function RowArrowLink({
  label,
  link,
  onClick,
}: {
  /** What it opens, for a screen reader: "Open Notion". */
  label: string;
  link: LinkOptions;
  onClick?: () => void;
}) {
  return (
    <Button
      aria-label={label}
      // The 28px to press reaches 6px past the 16px glyph on each side; the margins take that back,
      // so the glyph ends where a bare arrow does, and sits the row's gap from the control before it.
      className="-mx-1.5"
      data-row-arrow=""
      render={<Link {...link} onClick={onClick} />}
      size="icon-sm"
      variant="ghost"
    >
      <RowArrow />
    </Button>
  );
}
