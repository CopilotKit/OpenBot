import { IconChevronDown, IconUsersGroup } from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type {
  ConversationLevel,
  SharingAudienceMember,
} from "@/lib/bot-sharing/queries";
import { cn } from "@/lib/utils";
import { LEVELS } from "./words";

/**
 * Someone a Bot is shared with, as every sharing list draws them: a person as a circle (their
 * picture or initials), a team as a rounded square. Bots are orbs, drawn elsewhere.
 */
export function PrincipalAvatar({
  member,
  className,
}: {
  member: Pick<SharingAudienceMember, "principal" | "name" | "detail">;
  className?: string;
}) {
  if (member.principal.type === "team")
    return (
      <span
        aria-hidden="true"
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground",
          className,
        )}
        data-slot="team-mark"
      >
        <IconUsersGroup className="size-3.5" />
      </span>
    );
  return (
    <PersonAvatar
      className={cn("size-6", className)}
      person={{ name: member.name, email: member.detail ?? "", image: null }}
    />
  );
}

/**
 * A conversation level picked from a menu: the level's name on the button, each choice with its
 * one line under it, as the prototype's level menus are drawn.
 */
export function LevelMenu({
  label,
  levels,
  value,
  onChange,
  disabled,
}: {
  /** The button's name for a screen reader: whose level it is. */
  label: string;
  levels: readonly ConversationLevel[];
  value: ConversationLevel;
  onChange: (level: ConversationLevel) => void;
  disabled?: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={label}
            className="shrink-0"
            disabled={disabled}
            size="sm"
            variant="outline"
          />
        }
      >
        {LEVELS[value].label}
        <IconChevronDown data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuRadioGroup
          onValueChange={(next) => onChange(next as ConversationLevel)}
          value={value}
        >
          {levels.map((level) => (
            <DropdownMenuRadioItem
              className="items-start py-1.5"
              key={level}
              value={level}
            >
              <span className="flex flex-col gap-0.5">
                <span>{LEVELS[level].label}</span>
                <span className="text-muted-foreground text-xs">
                  {LEVELS[level].description}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
