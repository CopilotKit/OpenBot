import { useQuery } from "@tanstack/react-query";
import { PresenceAvatars } from "@/components/artifacts/presence/presence-avatars";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { groupQueryOptions } from "@/lib/groups";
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
  /*
   * ONLY THE PEOPLE STILL IN IT. Somebody taken out stays on the server's list of who has it open
   * until their page stops saying so, up to a minute: found in the shared conversations end-to-end
   * run, Ines's face stayed in Morgan's header after Morgan took her out. Who is in it is the
   * conversation's own members, read as the transcript reads them; while they are unread, everybody
   * the server lists.
   */
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared: enabled }),
    // The transcript reads the conversation on a timer while it needs to; this only reads it.
    refetchInterval: false,
    enabled,
  });
  const members = group.data
    ? new Set(group.data.people.map((person) => person.userId))
    : undefined;
  const others = present
    .filter(
      (person) =>
        person.personId !== me &&
        (members === undefined || members.has(person.personId)),
    )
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
