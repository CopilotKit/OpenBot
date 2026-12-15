import { useQuery } from "@tanstack/react-query";
import { NeedsYouCount } from "@/components/bot-profile/attention";
import { groupTasksList, needsYouSaid } from "@/lib/tasks-list/groups";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";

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
