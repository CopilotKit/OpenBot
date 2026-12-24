import type { QueryClient } from "@tanstack/react-query";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * What a save of a list sends: the entries the person put on it and took off it since the screen
 * opened, never the whole list as it was read.
 *
 * A list read in one tab, changed by one entry and sent back whole, writes the copy it read over
 * every entry another admin or tab added or took off since: theirs is dropped, or comes back (a lost
 * update). So a screen that adds or removes entries sends just those, and the server applies them to
 * the list as it is stored now, as Jira's `update` add and remove, Linear's `addedLabelIds` and
 * `removedLabelIds`, and GitHub's add-labels and remove-a-label do (changed-fields.ts is the same
 * rule for the fields of a record).
 */
export type ListChange<T> = { add: T[]; remove: T[] };

/** The entries put on (`add`) and taken off (`remove`) between the list opened and the list now. */
export function listChange<T>(
  opened: readonly T[],
  now: readonly T[],
): ListChange<T> {
  const before = new Set(opened);
  const after = new Set(now);
  return {
    add: [...after].filter((entry) => !before.has(entry)),
    remove: [...before].filter((entry) => !after.has(entry)),
  };
}

/** Whether a change names anything at all. */
export function changesAnything(change: ListChange<unknown>): boolean {
  return change.add.length > 0 || change.remove.length > 0;
}

/**
 * A change applied to a list: the entries taken off go, the ones put on follow the rest, each once.
 * What the server does with the list as stored; here only for a server that can't take a change
 * (`listEntryChanges`), which is sent the list this works out from the newest read.
 */
export function applyListChange<T>(
  list: readonly T[],
  change: ListChange<T>,
): T[] {
  const drop = new Set(change.remove);
  const kept = list.filter((entry) => !drop.has(entry));
  return [...kept, ...change.add.filter((entry) => !kept.includes(entry))];
}

/**
 * Whether the server takes a list an entry at a time (`listEntryChanges` in getDeployment). OpenBot
 * Desktop runs this app against the server it last installed, which may be older: there the whole
 * list goes, as every change was sent before.
 */
export async function takesListEntryChanges(
  queryClient: QueryClient,
): Promise<boolean> {
  try {
    const capabilities = await queryClient.ensureQueryData(
      deploymentCapabilitiesQueryOptions(),
    );
    return capabilities.listEntryChanges === true;
  } catch {
    return false;
  }
}
