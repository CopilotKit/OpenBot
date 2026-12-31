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
};

/**
 * The + at the foot of the message box. With nothing but files behind it, it opens the file picker
 * ("Attach a file"). With rows besides (`menuRows`), it is "Message options": a menu with Attach a file
 * first and the rows under it, as the handoff's message box draws it.
 */
export function MessageOptions({
  rows,
  disabled,
  attachments,
  onAttach,
  className,
  iconClassName,
  size,
}: {
  rows: readonly ComposerMenuRow[];
  disabled: boolean;
  /** Files can be attached here. */
  attachments: boolean;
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
            title="Message options"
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
