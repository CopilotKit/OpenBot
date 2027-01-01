import { Link } from "@tanstack/react-router";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconChevronRight } from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { TaskListBot } from "@/lib/api/generated/model";
import { useRedesign } from "@/lib/deployment/queries";

/**
 * Where the Tasks list lives: the Chief of Staff page's Tasks tab (Proactivity 2, slice S1). Its
 * route is S1's; until the slices are fused this branch has no such route, so the path is cast. At
 * the fuse the cast goes and the router checks it like every other link.
 */
export const TASKS_TAB = "/chief-of-staff/tasks";

/**
 * Open Tasks, as a button: the strip's action and the brief's and a look's footer. In the new design the
 * list is the Inbox, so it says Open Inbox and goes there.
 */
export function OpenTasksButton({
  size = "sm",
  variant = "outline",
}: {
  size?: "sm" | "default";
  variant?: "outline" | "ghost";
}) {
  const redesign = useRedesign();
  return (
    <Button
      render={(props) => (
        <Link to={(redesign ? "/inbox" : TASKS_TAB) as never} {...props} />
      )}
      size={size}
      variant={variant}
    >
      {redesign ? "Open Inbox" : "Open Tasks"}
      <IconChevronRight aria-hidden />
    </Button>
  );
}

/**
 * The Bots an entry belongs to, as orbs and names: the Bot that holds it first, then any it came
 * from ("Chief of Staff, from Sales and Support").
 */
export function EntryBots({ bots }: { bots: TaskListBot[] }) {
  if (bots.length === 0) return null;
  const holder = bots.find((bot) => bot.role !== "origin") ?? bots[0];
  const from = bots.filter((bot) => bot !== holder);
  const shown = [holder, ...from].slice(0, 3);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
      <span aria-hidden className="flex shrink-0 -space-x-1.5">
        {shown.map((bot) => (
          <BotOrb
            finish={bot.finish}
            key={bot.id}
            name={bot.name}
            seed={bot.avatarSeed || null}
            size={18}
          />
        ))}
      </span>
      <span className="truncate">
        {holder?.name}
        {from.length ? `, from ${names(from.map((bot) => bot.name))}` : ""}
      </span>
    </span>
  );
}

/** "Sales", "Sales and Support", "Sales, Support and Ops". */
export function names(list: string[]): string {
  if (list.length <= 1) return list[0] ?? "";
  return `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}
