import { plusOffersHandBack } from "@openbot/shared/hand-back-words";
import type { ReactNode } from "react";
import { IconFile, IconPlus } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** A row under "Attach a file" in the message box's + menu: Hand back to a Bot, in a subthread. */
export type ComposerMenuRow = {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  /**
   * The + says it offers this row (Hand back), in its tooltip: the design's "Attach a file or hand
   * back to {Bot}", so the person who took a thread over can see where Hand back is.
   */
  named?: boolean;
};

/** What the + says it opens: the row it names (`named`, Hand back), else "Message options". */
export function messageOptionsTitle(
  rows: readonly ComposerMenuRow[],
  attachments: boolean,
): string {
  const named = rows.find((row) => row.named);
  return named
    ? plusOffersHandBack(named.label, attachments)
    : "Message options";
}

/**
 * The + at the foot of the message box. With nothing but files behind it, it opens the file picker
 * ("Attach a file"). With rows besides (`menuRows`), it is "Message options": a menu with Attach a file
 * first and the rows under it, as the design's message box draws it.
 */
export function MessageOptions({
  rows,
  disabled,
  attachments,
  noFilesReason,
  onAttach,
  className,
  iconClassName,
  size,
}: {
  rows: readonly ComposerMenuRow[];
  disabled: boolean;
  /** Files can be attached here. */
  attachments: boolean;
  /**
   * Where files can't be attached, why, said in the menu where Attach a file would be: a choice
   * taken away without a word reads as broken (a shared conversation on a server that takes no
   * files in one yet).
   */
  noFilesReason?: string;
  onAttach: () => void;
  className?: string;
  iconClassName: string;
  size?: "icon";
}) {
  if (rows.length === 0)
    return attachments ? (
      <Button
        aria-label="Attach a file"
        {...(className ? { className } : {})}
        data-slot="composer-attach"
        // The button stays, and stays labelled: a conversation that cannot take another message has
        // not lost the ability to attach, it has lost the message.
        disabled={disabled}
        onClick={onAttach}
        {...(size ? { size } : {})}
        type="button"
        variant="ghost"
      >
        <IconPlus className={iconClassName} />
      </Button>
    ) : null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="Message options"
            {...(className ? { className } : {})}
            data-slot="composer-attach"
            disabled={disabled}
            {...(size ? { size } : {})}
            title={messageOptionsTitle(rows, attachments)}
            type="button"
            variant="ghost"
          />
        }
      >
        <IconPlus className={iconClassName} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-max">
        {attachments ? (
          <DropdownMenuItem onClick={onAttach}>
            <IconFile />
            Attach a file
          </DropdownMenuItem>
        ) : noFilesReason ? (
          <p
            className="max-w-64 px-2 py-1.5 text-muted-foreground text-xs"
            data-slot="composer-no-files"
            role="note"
          >
            {noFilesReason}
          </p>
        ) : null}
        {rows.map((row) => (
          <DropdownMenuItem key={row.id} onClick={row.onSelect}>
            {row.icon}
            {row.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
