import { useQuery } from "@tanstack/react-query";
import { PresenceAvatars } from "@/components/artifacts/presence/presence-avatars";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useConversationPresence } from "./use-conversation-presence";

/**
 * Who else has a shared conversation open, as faces in its header, the way an artifact's viewer shows
 * who else has it open. The reader is not among them, and nothing is drawn while they are alone.
 */
export function HereNow({
  channelId,
  enabled,
}: {
  channelId: string;
  /** A shared conversation; any other has nobody to show. */
  enabled: boolean;
}) {
  const { present } = useConversationPresence(channelId, enabled);
  const me = useQuery({ ...currentUserQueryOptions(), enabled }).data?.id;
  const others = present
    .filter((person) => person.personId !== me)
    .map((person) => ({
      personId: person.personId,
      name: person.name,
      image: null,
      since: "",
      isMe: false,
    }));
  if (me === undefined || others.length === 0) return null;
  return (
    <section aria-label="Here now">
      <PresenceAvatars viewers={others} />
    </section>
  );
}
