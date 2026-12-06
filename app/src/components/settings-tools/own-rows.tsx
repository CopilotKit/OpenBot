import type { ReactNode } from "react";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";

/**
 * The rows the person's-own cards (`manage_my_connections`, `manage_my_membership`) list things in:
 * the app's own row (`Item`, as Apps, API keys, the Vault and Computer draw theirs), under the
 * section name each screen uses, in a bordered box at the chat card's density, so a list in the
 * conversation reads as the screen it came from.
 */

/** One screen's list, under the name the screen gives it. Empty, it says what the screen says. */
export function OwnSection({
  title,
  empty,
  children,
}: {
  title: string;
  /** What the screen says when there is nothing: "No API keys yet." */
  empty: string;
  children: ReactNode[];
}) {
  return (
    <section className="flex flex-col gap-1.5" data-section={title}>
      <h3 className="font-medium text-muted-foreground text-xs">{title}</h3>
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
        {children.length > 0 ? (
          children
        ) : (
          <p className="px-3 py-2.5 text-muted-foreground text-sm">{empty}</p>
        )}
      </div>
    </section>
  );
}

/** One of the person's things: its mark, its name, a line about it, and a tag where it has one. */
export function OwnRow({
  media,
  tile,
  title,
  description,
  tag,
  id,
}: {
  /** A glyph or a logo, drawn on the row's tile. */
  media?: ReactNode;
  /** A tile the screen draws itself (AI providers' `ProviderTile`), drawn as it is. */
  tile?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** A word beside the row, as the screen tags it: "Default", "This conversation". */
  tag?: ReactNode;
  /** What the row is, for a test to find it by. */
  id: string;
}) {
  return (
    <Item className="gap-3 px-3 py-2.5" data-own={id} size="sm">
      {tile ?? (media ? <ItemMedia variant="icon">{media}</ItemMedia> : null)}
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none [overflow-wrap:anywhere]">
          {title}
        </ItemTitle>
        {description ? (
          <ItemDescription className="line-clamp-none text-xs">
            {description}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {tag ? <ItemActions className="shrink-0">{tag}</ItemActions> : null}
    </Item>
  );
}
