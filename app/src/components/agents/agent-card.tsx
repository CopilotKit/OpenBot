import { IconArrowRight } from "@/components/icons";
import { Link } from "@tanstack/react-router";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { AgentProfile } from "@/lib/agents/queries";
import { useBotPageLink } from "@/lib/came-from";

export function AgentCard({
  agent,
  appearance = "compact",
}: {
  agent: AgentProfile;
  appearance?: "compact" | "row";
}) {
  const toBotPage = useBotPageLink();
  if (appearance === "row") {
    return (
      /*
       * The avatar beside the name rather than above it: a tall card left most of its height empty
       * between the two, and a row reads the name and what the Bot is for in one glance.
       */
      <Card className="flex h-16 min-w-0 items-center gap-3 px-3 transition-colors hover:bg-muted">
        <div aria-hidden="true" className="flex shrink-0">
          <AbstractAvatar name={agent.name} seed={agent.avatarSeed} size={32} />
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-sm font-medium" title={agent.name}>
            {agent.name}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {agent.roleDescription}
          </span>
        </div>
      </Card>
    );
  }

  return (
    <Card className="relative flex h-40 w-full min-w-0 flex-col gap-2 overflow-hidden p-3">
      <div aria-hidden="true" className="mb-1 flex shrink-0">
        <AbstractAvatar name={agent.name} seed={agent.avatarSeed} size={28} />
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <span
          className="line-clamp-1 break-words text-sm font-medium leading-5"
          title={agent.name}
        >
          {agent.name}
        </span>
        <span className="line-clamp-2 break-words text-xs leading-4 text-muted-foreground">
          {agent.roleDescription}
        </span>
      </div>
      <div className="mt-auto flex shrink-0 items-center justify-between pt-2">
        {/* Extend the details link across the card without nesting interactive elements. */}
        <Button
          variant="ghost"
          size="xs"
          aria-label={`View details for ${agent.name}`}
          className="-ml-2 text-muted-foreground after:absolute after:inset-0"
          render={<Link {...toBotPage(agent.id)} />}
        >
          Details
        </Button>
        <IconArrowRight
          aria-hidden="true"
          className="size-4 text-muted-foreground"
          stroke={1.5}
        />
      </div>
    </Card>
  );
}
