import { useQuery } from "@tanstack/react-query";
import { ChannelChat } from "@/components/channels/channel-chat";
import { conversationLoadFailure } from "@/lib/channels/load-failure";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { channelQueryOptions } from "@/lib/channels/queries";
import type { ChiefOfStaffAnswer } from "@/lib/chief-of-staff/queries";
import { loadFailure } from "@/lib/load-failure";
import { ProactivityOffNotice } from "./off-notice";
import { ChiefOfStaffChatFrame } from "./page-frame";

type Configured = NonNullable<ChiefOfStaffAnswer["chiefOfStaff"]>;

/**
 * The Chat tab, the page's first: the Chief of Staff's own conversation, full width under the
 * header, as Claude Duet opens on its chat. The brief and each look that raised something arrive in
 * it as cards; the person talks to it here as to any Bot. Its first look, right after it is made,
 * runs here live.
 */
export function ChiefOfStaffChatTab() {
  return (
    <ChiefOfStaffChatFrame>
      {({ chiefOfStaff, off }) =>
        chiefOfStaff ? (
          <Conversation chief={chiefOfStaff} off={off} />
        ) : off ? (
          <div className="mx-auto w-full max-w-3xl px-4">
            <ProactivityOffNotice className="mt-6" off={off} />
          </div>
        ) : null
      }
    </ChiefOfStaffChatFrame>
  );
}

/** Its conversation, drawn as any conversation with one Bot is (`ChannelChat`). */
function Conversation({
  chief,
  off,
}: {
  chief: Configured;
  off: string | null;
}) {
  const channel = useQuery(channelQueryOptions(chief.conversationId));
  useMarkOpenChannelRead(chief.conversationId);
  if (channel.isPending) return null;
  if (channel.error || !channel.data)
    return (
      <p
        className="mx-auto w-full max-w-3xl p-8 text-destructive text-sm"
        role="alert"
      >
        {loadFailure(channel.error, conversationLoadFailure(channel.error))}
      </p>
    );
  return (
    <>
      {off ? (
        <div className="mx-auto w-full max-w-3xl px-4">
          <ProactivityOffNotice className="mt-4" off={off} />
        </div>
      ) : null}
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-chief-of-staff-chat={chief.conversationId}
      >
        <ChannelChat
          channel={channel.data}
          // As the conversation's own page keys it: its state never leaks from another thread.
          key={`${channel.data.id}:${channel.data.threadId}`}
          runtimeAgentId={chief.botId}
        />
      </div>
    </>
  );
}
