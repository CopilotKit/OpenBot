import { useMutation } from "@tanstack/react-query";
import { IconLock, IconUsers } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ConversationAudience } from "@/lib/api/generated/model";
import { setConversationAudienceMutationOptions } from "@/lib/bot-sharing/mutations";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/** "Shared with people who use Ada". */
export function sharedWithSaid(botName: string): string {
  return `Shared with people who use ${botName}`;
}

/**
 * WHO A CONVERSATION REACHES, where it is named (Bot Admin): a small lock and "Private" on one no
 * Bot shares with its audience; "Shared with people who use <Bot>" on a shared conversation its
 * Bot shares. Its starter, on one started while its Bot shared conversations, gets Keep private, or
 * Share again once kept private. In a narrow conversation the badge is its icon alone, its words
 * still its accessible name and its tooltip, as the imported-from badge is.
 */
export function ConversationPrivacy({
  conversationId,
  audience,
  starter,
  botName,
  withPeople = false,
}: {
  conversationId: string;
  audience: ConversationAudience;
  /** The person reading started it: theirs to keep private or share. */
  starter: boolean;
  /** The Bot whose audience it reaches; its first Bot. */
  botName: string;
  /**
   * A shared conversation, with people in it: never tagged "Private", which read as if nobody else
   * could see it. It says only when it reaches its Bot's people too; its starter keeps Share again.
   */
  withPeople?: boolean;
}) {
  const change = useMutation(
    setConversationAudienceMutationOptions(queryClient),
  );
  const said = audience.private ? "Private" : sharedWithSaid(botName);
  const offersChange = starter && audience.shareable;
  if (withPeople && audience.private && !offersChange) return null;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {withPeople && audience.private ? null : (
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
      )}
      {offersChange ? (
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
