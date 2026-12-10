import { useQuery } from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { SHARING_TAG, useBotSharing } from "@/lib/agents/sharing";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * The top of a conversation with one Bot: its orb, its name, what it does, and who can use it.
 *
 * Drawn from the Bot's profile, with who can use it (`useBotSharing`) shown only in the team edition.
 * It is the first thing in the transcript's scroll content and scrolls away with it. As the design's
 * chat draws it: a 64px orb beside the name and two lines of what it does, with no card and no halo
 * (Home's field is the app's one decoration, docs/app-guidelines.md).
 */
export function ConversationIntro({
  agent,
}: {
  agent: {
    id: string;
    name: string;
    title?: string | null;
    roleDescription?: string | null;
    avatarSeed?: string | null;
    visibility: "public" | "private";
  };
}) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const sharing = useBotSharing(agent);
  const about = [
    agent.title && shownSubtitle(agent.title),
    agent.roleDescription,
  ]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(" · ");
  return (
    <div className="flex items-center gap-3 pt-4">
      <div className="shrink-0">
        <BotOrb
          name={agent.name}
          seed={agent.avatarSeed || agent.id}
          size={64}
        />
      </div>
      <div className="min-w-0">
        <h1 className="font-semibold text-xl">{agent.name}</h1>
        {/* Two lines at most: a role can run to a paragraph, and the intro introduces, it doesn't brief.
            The whole role is on the Bot's page and in the detail pane. */}
        {about ? (
          <p
            className="mt-1.5 line-clamp-2 text-muted-foreground text-sm"
            title={about}
          >
            {about}
          </p>
        ) : null}
        {personal ? null : sharing ? (
          <Badge className="mt-2" data-sharing={sharing} variant="secondary">
            {SHARING_TAG[sharing]}
          </Badge>
        ) : sharing === undefined ? (
          // Who can use it waits for the Team Bots list: never "Private" on a published Bot.
          <Skeleton className="mt-2 h-5 w-16 rounded-full" />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Where the intro will be, while the Bot it introduces is still being picked.
 *
 * A message sent from home opens a conversation before a Bot is chosen (`/start/$startId`). The
 * conversation it becomes has this intro above the message, and lands scrolled to its end, so the
 * message sits where the end of the scroll puts it. Without something in the intro's place above
 * it, the placeholder had nothing to scroll and drew the message at the top, and the message
 * dropped 48px when the conversation arrived. The same footprint as `ConversationIntro`, line for
 * line, so the conversation that replaces it moves nothing but the orb and the words coming in.
 */
export function ConversationIntroPlaceholder() {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  return (
    <div aria-hidden className="flex items-center gap-3 pt-4">
      <Skeleton className="size-16 shrink-0 rounded-full" />
      <div className="min-w-0 flex-1">
        {/* The heading's line, then two lines of role, as `line-clamp-2` allows. */}
        <div className="flex h-7 items-center">
          <Skeleton className="h-5 w-48" />
        </div>
        <div className="mt-1.5 flex h-10 flex-col justify-around">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
        {personal ? null : <Skeleton className="mt-2 h-5 w-16 rounded-full" />}
      </div>
    </div>
  );
}
