import { IconChevronDown, IconLock } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { statusInk } from "@/components/ui/status-tint";
import { BotConnectorLevelChangeLevel } from "@/lib/api/generated/model";
import type { ActionLevel } from "@/lib/bot-connectors/queries";
import { cn } from "@/lib/utils";

/**
 * The three levels an action has on a Bot, in Atai's words, each with what it does. One table, read
 * by the Connectors tab, its chat cards and the approval card, so every place says a level the same.
 */
export const LEVELS: Record<
  ActionLevel,
  { label: string; description: string }
> = {
  allowed: { label: "Allowed", description: "Runs without asking." },
  ask: {
    label: "Ask first",
    description: "Asks the person to confirm each time.",
  },
  off: { label: "Off", description: "The Bot can't do this." },
};

const ORDER: ActionLevel[] = ["allowed", "ask", "off"];

/**
 * The level a change sends to put an action back to the one a newly added app gives it
 * (setBotConnectorLevels' `default`): Reset to default.
 */
export const RESET_LEVEL = BotConnectorLevelChangeLevel.default;

/**
 * How a level is drawn on its control: Allowed plain, Ask first in `warning` (something waits on the
 * person, the scheme's meaning for it), Off quiet. Never a color of its own.
 */
function levelLook(level: ActionLevel): string {
  if (level === "ask") return cn(statusInk.warning, "border-transparent");
  if (level === "off") return "bg-muted text-muted-foreground";
  return "";
}

/**
 * An action's level, as a button that opens a menu of the three levels, each with a check mark and
 * what it does: Atai's control. Picking one sets it at once; there is nothing to save.
 */
export function LevelMenu({
  name,
  level,
  disabled,
  onPick,
  resetTo,
}: {
  /** The action's name in words, for the control's accessible name. */
  name: string;
  level: ActionLevel;
  disabled?: boolean;
  onPick: (level: ActionLevel | typeof RESET_LEVEL) => void;
  /**
   * The level a newly added app gives this action, where it differs from the one it has now: the
   * menu then offers "Reset to default" under the three levels. Absent where it would change nothing.
   */
  resetTo?: ActionLevel;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={`${name}: ${LEVELS[level].label}`}
            className={cn("min-w-28 justify-between", levelLook(level))}
            data-level={level}
            disabled={disabled}
            size="sm"
            variant="outline"
          />
        }
      >
        {LEVELS[level].label}
        <IconChevronDown aria-hidden className="size-3.5 opacity-70" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuRadioGroup
          onValueChange={(next) => {
            if (next !== level) onPick(next as ActionLevel);
          }}
          value={level}
        >
          {ORDER.map((option) => (
            <DropdownMenuRadioItem
              className="items-start py-1.5"
              closeOnClick
              data-level={option}
              key={option}
              value={option}
            >
              <span className="flex flex-col">
                <span>{LEVELS[option].label}</span>
                <span className="text-muted-foreground text-xs">
                  {LEVELS[option].description}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {resetTo ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="items-start py-1.5"
              data-reset
              onClick={() => onPick(RESET_LEVEL)}
            >
              <span className="flex flex-col">
                <span>Reset to default</span>
                <span className="text-muted-foreground text-xs">
                  {LEVELS[resetTo].label}, as for a newly added connector.
                </span>
              </span>
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A level nobody here can change: for someone who may only read the Bot's connectors, or where the
 * organization's level holds (`locked`), with a lock.
 */
export function LevelBadge({
  level,
  locked,
}: {
  level: ActionLevel;
  locked?: boolean;
}) {
  return (
    <Badge
      data-level={level}
      data-locked={locked ? "true" : undefined}
      variant={
        level === "ask" ? "warning" : level === "off" ? "muted" : "outline"
      }
    >
      {locked ? <IconLock aria-hidden data-icon="inline-start" /> : null}
      {LEVELS[level].label}
      {locked ? <span className="sr-only">, set by your admin</span> : null}
    </Badge>
  );
}
