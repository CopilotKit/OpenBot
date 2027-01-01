import { useQuery } from "@tanstack/react-query";
import { PresenceAvatars } from "@/components/artifacts/presence/presence-avatars";
import { PersonFace } from "@/components/shared-chat/person-face";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useRedesign } from "@/lib/deployment/queries";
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
  const redesign = useRedesign();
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
      {redesign ? (
        <HereNowFaces names={others.map((person) => person.name)} />
      ) : (
        <PresenceAvatars viewers={others} />
      )}
    </section>
  );
}

/** How many faces the new design's header draws before the rest are a count. */
const MOST_FACES = 3;

/**
 * Who else has it open, in the new design: each person's 25px face of initials (`PersonFace`), as
 * their messages are headed, overlapping and ringed in the page's colour; past three, a count. The
 * list is named for who is there, as the faces today are.
 */
function HereNowFaces({ names }: { names: readonly string[] }) {
  const shown = names.slice(0, MOST_FACES);
  const rest = names.length - shown.length;
  const said = (name: string) => name.trim() || "Someone";
  const label =
    names.length === 1
      ? `${said(names[0] ?? "")} has this open`
      : `${names.length} others have this open`;
  return (
    <ul
      aria-label={label}
      className="isolate flex items-center"
      data-slot="here-now-faces"
    >
      {shown.map((name, index) => (
        <li
          className="relative rounded-full ring-2 ring-background not-first:-ms-1.5"
          // biome-ignore lint/suspicious/noArrayIndexKey: two people may share a name; the order is the server's
          key={index}
          style={{ zIndex: shown.length - index }}
          title={said(name)}
        >
          <span className="sr-only">{said(name)}</span>
          <PersonFace name={said(name)} />
        </li>
      ))}
      {rest > 0 ? (
        <li
          className="relative -ms-1.5 inline-flex size-[25px] items-center justify-center rounded-full bg-accent text-10 font-[550] text-muted-foreground ring-2 ring-background"
          title={names.slice(MOST_FACES).map(said).join(", ")}
        >
          +{rest}
        </li>
      ) : null}
    </ul>
  );
}
