import { IconTrash } from "@/components/icons";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";

/**
 * Delete a goal, a schedule or a check-in, after a confirmation the page opens. A row in a card of
 * its own, in the last section of the page: away from the everyday controls, so it is never pressed
 * on the way to Run now, and still a row, never a button left on its own under the page.
 */
export function DeleteRow({
  title,
  description,
  label,
  onClick,
}: {
  title: string;
  /** What deleting takes with it, said before the confirmation asks. */
  description: string;
  /** The accessible name, where the title alone doesn't say which one. */
  label?: string;
  onClick: () => void;
}) {
  return (
    <Item
      render={<button aria-label={label} onClick={onClick} type="button" />}
      size="sm"
    >
      <ItemMedia variant="icon">
        <IconTrash />
      </ItemMedia>
      <ItemContent>
        <ItemTitle className="text-destructive">{title}</ItemTitle>
        <ItemDescription>{description}</ItemDescription>
      </ItemContent>
    </Item>
  );
}
