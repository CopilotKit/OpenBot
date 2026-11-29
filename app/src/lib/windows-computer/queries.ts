import { queryOptions } from "@tanstack/react-query";
import type { WindowsComputer } from "@/lib/api/generated/model";
import { getWindowsComputer } from "@/lib/api/generated/windows-computer/windows-computer";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";

/**
 * The person's Windows computer: whether it is ready, who is using it, and what is being recorded on it
 * (`api/openapi/windows-computer.yaml`). Experimental. Each person has their own, one in each organization,
 * and reads only theirs; where Windows computers aren't on there is none.
 */
export type { WindowsComputer };

export const windowsComputerKeys = {
  all: ["windows-computer"] as const,
  current: ["windows-computer", "current"] as const,
};

/**
 * The Windows computer, or null where Windows computers aren't on (a 404). Read again every few seconds while there is
 * one; not where they aren't on, which every Bot's Computer page reads to know whether to offer the Windows switch, so
 * an OpenBot without them is asked once and not every few seconds while that page is open.
 */
export function windowsComputerQueryOptions() {
  return queryOptions({
    queryKey: windowsComputerKeys.current,
    queryFn: async ({ signal }): Promise<WindowsComputer | null> => {
      try {
        return await getWindowsComputer(organizationId(), {
          signal,
          fallback: "Couldn't load your Windows computer.",
        });
      } catch (error) {
        if (error instanceof ClientError && error.status === 404) return null;
        throw error;
      }
    },
    refetchInterval: (query) => (query.state.data === null ? false : 3_000),
  });
}

/**
 * Whether the person holds the Windows computer's control right now: asked by its live screen before it
 * takes their input again after a reconnect. Not cached; false when it can't be told.
 */
export async function holdsWindowsComputer(): Promise<boolean> {
  try {
    const computer = await getWindowsComputer(organizationId(), {
      fallback: "Couldn't load your Windows computer.",
    });
    return computer.control?.holder === "human";
  } catch {
    return false;
  }
}
