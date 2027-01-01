import { Link, type LinkOptions } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { Icon } from "@/components/icons";
import { Item, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item";

/**
 * A settings list's command, as the new design draws one under the rows it adds to (Memory's Add
 * fact and Import facts, Skills' New skill): its glyph and its verb, and no chevron, since it does
 * something rather than show what something holds. A link where it opens a page of its own, a
 * button where it opens its form in place.
 */
export function CommandRow({
  children,
  disabled,
  icon: Glyph,
  link,
  onClick,
  row,
}: {
  children: ReactNode;
  disabled?: boolean;
  icon: Icon;
  link?: LinkOptions;
  onClick?: () => void;
  /** What the row is, for whatever finds it (`data-row`), not its words. */
  row: string;
}) {
  return (
    <Item
      data-row={row}
      render={
        link ? (
          <Link {...link} />
        ) : (
          <button disabled={disabled} onClick={onClick} type="button" />
        )
      }
      size="sm"
    >
      <ItemMedia variant="icon">
        <Glyph />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{children}</ItemTitle>
      </ItemContent>
    </Item>
  );
}
