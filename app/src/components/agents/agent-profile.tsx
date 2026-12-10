import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { agentQueryOptions } from "@/lib/agents/queries";
import { SHARING_TAG, useBotSharing } from "@/lib/agents/sharing";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { loadFailure } from "@/lib/load-failure";

/** Who can use it, as the conversation's header says it (`useBotSharing`). */
function SharingTag({
  agent,
}: {
  agent: { id: string; visibility: "public" | "private" };
}) {
  const sharing = useBotSharing(agent);
  if (sharing === undefined)
    return <Skeleton className="h-5 w-16 rounded-full" />;
  if (sharing === null) return null;
  return (
    <Badge data-sharing={sharing} variant="secondary">
      {SHARING_TAG[sharing]}
    </Badge>
  );
}

function ProfileSkeleton() {
  return (
    <div className="flex w-full flex-col gap-5 p-5">
      <header className="flex flex-col items-center gap-3">
        <Skeleton className="size-16 shrink-0 rounded-full" />
        <div className="flex w-full flex-col items-center gap-1.5">
          <Skeleton className="h-6 w-44" />
          <Skeleton className="h-4 w-28" />
        </div>
        <Skeleton className="h-5 w-16 rounded-full" />
      </header>
      <Separator />
      <div className="grid gap-2">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
      <Skeleton className="h-10 w-full" />
    </div>
  );
}

/**
 * Who this coworker is, beside a conversation with it.
 *
 * A card, not a control panel: the panel answers "who am I talking to" — avatar, name, role — and
 * everything that changes the coworker lives in its own dialog, opened from the one button here.
 * It used to duplicate that dialog's whole surface (edit form, tokens, grants, delete), which made
 * two places to maintain and a sidebar that scrolled past the conversation it sat beside.
 */
export function AgentProfile({
  agentId,
  footer,
}: {
  agentId: string;
  /** What the panel offers about the conversation rather than the Bot, below a separator. */
  footer?: ReactNode;
}) {
  /** The full dialog, opened over the chat rather than navigating away from it. */
  const navigate = useNavigate();
  const agent = useQuery(agentQueryOptions(agentId));

  if (agent.isPending) {
    return <ProfileSkeleton />;
  }
  if (agent.error || !agent.data) {
    return (
      <p className="p-5 text-sm text-destructive" role="alert">
        {loadFailure(agent.error, "Couldn't load this Bot.")}
      </p>
    );
  }

  const profile = agent.data;

  return (
    // As the design's side panel draws a conversation's Bot: who it is, centred; a line; what it does
    // and the two ways on; and what concerns this conversation at the panel's foot.
    <div className="flex min-h-full w-full flex-col gap-5 p-5">
      <header className="flex flex-col items-center gap-3 text-center">
        <AbstractAvatar
          name={profile.name}
          seed={profile.avatarSeed}
          size={64}
        />
        <div className="flex w-full flex-col items-center gap-1">
          <h1 className="w-full text-balance font-semibold text-xl">
            {profile.name}
          </h1>
          {profile.title && (
            <p className="w-full text-balance text-sm text-muted-foreground">
              {shownSubtitle(profile.title)}
            </p>
          )}
        </div>

        <div className="flex flex-wrap justify-center gap-1.5">
          <SharingTag agent={profile} />
          {profile.systemOwned ? (
            <Badge variant="secondary">System owned</Badge>
          ) : null}
        </div>
      </header>

      <Separator />

      <section className="grid gap-3">
        <h2 className="text-muted-foreground text-xs">What it does</h2>
        <p className="text-sm whitespace-pre-wrap text-pretty">
          {profile.roleDescription}
        </p>
      </section>

      <div className="flex flex-col gap-2">
        <Button
          className="w-full"
          onClick={() =>
            void navigate({ search: { agent: agentId }, to: "/channel/new" })
          }
          size="lg"
        >
          New conversation
        </Button>
        <Button
          className="w-full"
          render={(props) => (
            <Link {...props} params={{ agentId }} to="/bots/$agentId" />
          )}
          size="lg"
          variant="secondary"
        >
          Open {profile.name}
        </Button>
      </div>
      {footer ? <div className="mt-auto pt-4">{footer}</div> : null}
    </div>
  );
}
