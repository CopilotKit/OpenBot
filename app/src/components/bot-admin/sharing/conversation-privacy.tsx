import { useMutation } from "@tanstack/react-query";
import { IconLock, IconUsers } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ConversationAudience } from "@/lib/api/generated/model";
import { setConversationAudienceMutationOptions } from "@/lib/bot-sharing/mutations";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/** What the badge says of a conversation that reaches people through no Bot it can name. */
export const SHARED_CONVERSATION_SAID = "Shared conversation";

/**
 * WHO A SHARED CONVERSATION REACHES, IN WORDS: the people of the Bots the server says share it now
 * (`audience.sharedBy`), and only those. Never a Bot guessed from the conversation's members: the
 * first Bot in it may share nothing, and naming it told everyone, its starter included, that fewer
 * people could read it than really could. Where the server doesn't say (an older one), or no Bot
 * shares it now, it names no Bot at all. Several Bots reach the people of any of them, so "or".
 * "Shared with people who use Ada", "... use Ada or Bo", "... use Ada, Bo or 2 other Bots".
 */
export function sharedWithSaid(
  sharedBy: ConversationAudience["sharedBy"],
): string {
  const names = (sharedBy ?? [])
    .map((bot) => bot.name.trim())
    .filter((name) => name !== "");
  const [first, second, ...rest] = names;
  if (first === undefined) return SHARED_CONVERSATION_SAID;
  if (second === undefined) return `Shared with people who use ${first}`;
  if (rest.length === 0)
    return `Shared with people who use ${first} or ${second}`;
  const others = `${rest.length} other Bot${rest.length === 1 ? "" : "s"}`;
  return `Shared with people who use ${first}, ${second} or ${others}`;
}

/**
 * WHO A CONVERSATION REACHES, where it is named (Bot Admin): a small lock and "Private" on one no
 * Bot shares with its audience; "Shared with people who use <Bot>" on a shared conversation, naming
 * the Bots that share it (`sharedWithSaid`). Its starter, on one started while its Bot shared
 * conversations, gets Keep private, or Share again once kept private. In a narrow conversation the
 * badge is its icon alone, its words still its accessible name and its tooltip, as the
 * imported-from badge is.
 */
export function ConversationPrivacy({
  conversationId,
  audience,
  starter,
}: {
  conversationId: string;
  audience: ConversationAudience;
  /** The person reading started it: theirs to keep private or share. */
  starter: boolean;
}) {
  const change = useMutation(
    setConversationAudienceMutationOptions(queryClient),
  );
  const said = audience.private ? "Private" : sharedWithSaid(audience.sharedBy);
  return (
    <span className="flex shrink-0 items-center gap-1">
      <Badge
        className="shrink-0 @max-lg/conversation-header:w-5 @max-lg/conversation-header:px-0!"
        data-private={audience.private ? "" : undefined}
        data-slot="conversation-privacy"
        title={said}
        variant="muted"
      >
        {audience.private ? (
          <IconLock aria-hidden="true" data-icon="inline-start" />
        ) : (
          <IconUsers aria-hidden="true" data-icon="inline-start" />
        )}
        <span className="@max-lg/conversation-header:sr-only">{said}</span>
      </Badge>
      {starter && audience.shareable ? (
        <Button
          disabled={change.isPending}
          onClick={() =>
            change.mutate({ conversationId, private: !audience.private })
          }
          size="xs"
          variant="ghost"
        >
          {audience.private ? "Share again" : "Keep private"}
        </Button>
      ) : null}
      {change.error ? (
        <span className="text-destructive text-xs" role="alert">
          {failureSaid(change.error)}
        </span>
      ) : null}
    </span>
  );
}
