import { Link, type LinkOptions } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { type Icon, IconChevronRight } from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";

/**
 * A settings row that opens a page of its own: an optional glyph, the title and a line under it, then
 * what it holds now (a count, a mode) and a chevron, as the new design draws Every Bot, Account
 * access and Notifications. The whole row is the link.
 */
export function SettingsLinkRow({
  description,
  icon: Glyph,
  link,
  media,
  opensSetting,
  row,
  title,
  value,
}: {
  description?: ReactNode;
  icon?: Icon;
  link: LinkOptions;
  /** In place of a glyph: a Bot's orb, a connector's tile. */
  media?: ReactNode;
  /**
   * The proactivity setting this row only opens, never changes
   * (`proactivity-settings-one-screen.test.ts`).
   */
  opensSetting?: string;
  /** What the row is, for whatever finds it (`data-row`), not its words. */
  row?: string;
  title: ReactNode;
  value?: ReactNode;
}) {
  return (
    <Item
      data-opens-setting={opensSetting}
      data-row={row}
      render={<Link {...link} />}
      size="sm"
    >
      {media ? (
        <ItemMedia>{media}</ItemMedia>
      ) : Glyph ? (
        <ItemMedia variant="icon">
          <Glyph />
        </ItemMedia>
      ) : null}
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        {description ? <ItemDescription>{description}</ItemDescription> : null}
      </ItemContent>
      <ItemActions>
        {value === undefined || value === null ? null : (
          <span data-slot="item-value">{value}</span>
        )}
        <IconChevronRight className="icon-chevron-right size-4 shrink-0 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/** "1 fact", "3 facts": a count with its noun, as the rows' values read. */
export function counted(count: number, noun: string, plural = `${noun}s`) {
  return `${count} ${count === 1 ? noun : plural}`;
}
