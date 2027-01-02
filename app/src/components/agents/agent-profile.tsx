import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { agentQueryOptions } from "@/lib/agents/queries";
import {
  type BotSharing,
  SHARING_TAG,
  useBotSharing,
} from "@/lib/agents/sharing";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { loadFailure } from "@/lib/load-failure";

function Tag({
  children,
  sharing,
}: {
  children: ReactNode;
  sharing?: BotSharing;
}) {
  return (
    <span
      className="inline-flex items-center rounded-full border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
      data-sharing={sharing}
    >
      {children}
    </span>
  );
}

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
  return <Tag sharing={sharing}>{SHARING_TAG[sharing]}</Tag>;
}

function ProfileSkeleton() {
  return (
    <div className="flex w-full flex-col gap-6 p-8">
      <header className="flex flex-col items-center gap-3">
        <Skeleton className="size-20 shrink-0 rounded-full" />
        <div className="flex w-full flex-col items-center gap-1.5">
          <Skeleton className="h-7 w-44" />
          <Skeleton className="h-4 w-28" />
        </div>
        <div className="flex gap-1.5">
          <Skeleton className="h-5 w-16 rounded-full" />
          <Skeleton className="h-5 w-24 rounded-full" />
        </div>
      </header>
      <div className="grid gap-2">
        <Skeleton className="h-3 w-10" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
      <Skeleton className="h-9 w-full" />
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
      <p className="p-8 text-sm text-destructive" role="alert">
        {loadFailure(agent.error, "Couldn't load this Bot.")}
      </p>
    );
  }

  const profile = agent.data;

  return (
    <div className="flex w-full flex-col gap-6 p-8">
      <header className="flex flex-col items-center gap-3 text-center">
        <AbstractAvatar
          finish={profile.finish}
          name={profile.name}
          seed={profile.avatarSeed}
          size={80}
        />
        <div className="flex w-full flex-col items-center gap-0.5">
          <h1 className="w-full text-balance text-2xl font-semibold leading-tight tracking-tight">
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
          {profile.systemOwned ? <Tag>System owned</Tag> : null}
        </div>
      </header>

      <section className="grid gap-2">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          What it does
        </h2>
        <p className="text-sm whitespace-pre-wrap text-pretty">
          {profile.roleDescription}
        </p>
      </section>

      <div className="flex flex-col gap-2">
        <Button
          className="w-full text-sm!"
          onClick={() =>
            void navigate({ search: { agent: agentId }, to: "/channel/new" })
          }
        >
          New conversation
        </Button>
        <Button
          className="w-full text-sm!"
          render={(props) => (
            <Link {...props} params={{ agentId }} to="/bots/$agentId" />
          )}
          variant="outline"
        >
          Open {profile.name}
        </Button>
      </div>
      {footer ? (
        <>
          <Separator />
          {footer}
        </>
      ) : null}
    </div>
  );
}
