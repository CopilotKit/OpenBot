import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconArrowRight } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { AgentProfile } from "@/lib/agents/queries";

export function AgentCard({
  agent,
  appearance = "compact",
  badge,
}: {
  agent: AgentProfile;
  appearance?: "compact" | "row";
  /** On the row's right: how many things from it wait on the person, on Bots. */
  badge?: ReactNode;
}) {
  if (appearance === "row") {
    return (
      /*
       * The avatar beside the name rather than above it: a tall card left most of its height empty
       * between the two, and a row reads the name and what the Bot is for in one glance. Every card
       * is as tall as two lines of what the Bot does, so a row of them lines up.
       */
      <Card className="flex min-h-28 min-w-0 items-center gap-3 p-5 transition-colors hover:bg-muted">
        <div aria-hidden="true" className="flex shrink-0">
          <AbstractAvatar name={agent.name} seed={agent.avatarSeed} size={48} />
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <span className="truncate text-base font-semibold" title={agent.name}>
            {agent.name}
          </span>
          <span className="line-clamp-2 break-words text-sm text-muted-foreground">
            {agent.roleDescription}
          </span>
        </div>
        {badge ? <div className="ml-auto shrink-0">{badge}</div> : null}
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
          render={<Link params={{ agentId: agent.id }} to="/bots/$agentId" />}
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
