import { useQuery } from "@tanstack/react-query";
import { NeedsYouCount } from "@/components/bot-profile/attention";
import { groupTasksList, needsYouSaid } from "@/lib/tasks-list/groups";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";
import { waitingLine } from "@/lib/tasks-list/waiting-conversations";

/**
 * The same count, or null while it is unknown: not read yet, or the read failed. What says "nothing
 * needs you" asks this, so a list it couldn't read is never told to the person as an empty one.
 */
export function useNeedsYouKnown(): number | null {
  return (
    useQuery({
      ...tasksListQueryOptions(),
      select: (list) => groupTasksList(list.entries).needsYou.length,
    }).data ?? null
  );
}

/**
 * How many things are under Needs you on the Chief of Staff's Tasks tab: the entries of the Tasks
 * list's Needs you group (`groupTasksList`), counted from the same list, in the same cache, that the
 * tab draws and the Bots page's strip counts. The sidebar entry, the tab's badge and the tab's section
 * count one group, so they never say two numbers.
 */
export function useNeedsYouCount(): number {
  return (
    useQuery({
      ...tasksListQueryOptions(),
      select: (list) => groupTasksList(list.entries).needsYou.length,
    }).data ?? 0
  );
}

/**
 * What one conversation is waiting on the person for ("Answer: …"), or null: its row in Conversations
 * says it under its title, with the waiting dot (`waitingLine`). Selected per row, so a row re-draws
 * only when its own answer changes.
 */
export function useConversationWaiting(conversationId: string): string | null {
  return (
    useQuery({
      ...tasksListQueryOptions(),
      select: (list) => waitingLine(list.entries, conversationId),
    }).data ?? null
  );
}

/**
 * The count beside the Chief of Staff in the sidebar, drawn as the Bots entry's is (`NeedsYouCount`).
 * Only the number: the Bots entry's badge already sends the browser's notices, and one of them is
 * enough.
 */
export function ChiefOfStaffNavBadge({
  onIcon = false,
}: {
  onIcon?: boolean;
} = {}) {
  const count = useNeedsYouCount();
  if (count === 0) return null;
  return (
    <NeedsYouCount
      count={count}
      data-chief-of-staff-badge=""
      label={needsYouSaid(count)}
      onIcon={onIcon}
    />
  );
}
