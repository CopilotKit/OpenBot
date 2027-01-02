import { useQuery } from "@tanstack/react-query";
import { IconUsersGroup } from "@/components/icons";
import { groupQueryOptions } from "@/lib/groups";
import { CONTEXT_BUTTON, CONTEXT_LINE } from "./people-look";

/** "1 person", "3 people"; "1 Bot", "2 Bots". */
export function peopleAndBotsSaid(people: number, bots: number): string {
  return `${people} ${people === 1 ? "person" : "people"} · ${bots} ${bots === 1 ? "Bot" : "Bots"}`;
}

/**
 * The line at the top of a shared transcript, in the new design: how many people and Bots are in
 * it, everyone added before they signed in counted, as the server counts them toward the 50 a
 * conversation holds. Pressing it opens People in this conversation (`onOpen`: the side panel with
 * `SharedPeoplePanel` in it). Nothing until the conversation's members are read.
 */
export function PeopleContextLine({
  channelId,
  onOpen,
  expanded,
}: {
  channelId: string;
  onOpen: () => void;
  /** Whether the people panel is open now, for a screen reader. */
  expanded?: boolean;
}) {
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared: true }),
    // The transcript reads the conversation on a timer while it needs to; the line only reads it.
    refetchInterval: false,
  });
  if (!group.data) return null;
  return (
    <div className={CONTEXT_LINE} data-slot="people-context-line">
      <button
        aria-expanded={expanded}
        className={CONTEXT_BUTTON}
        onClick={onOpen}
        type="button"
      >
        <IconUsersGroup aria-hidden />
        {peopleAndBotsSaid(group.data.people.length, group.data.bots.length)}
      </button>
    </div>
  );
}
