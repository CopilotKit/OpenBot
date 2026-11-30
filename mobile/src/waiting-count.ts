import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import { everyPage, loadApprovalInbox, ORGANIZATION_ID } from "./api";
import { listCheckInItems } from "./api/generated/check-ins/check-ins";
import { listTasks } from "./api/generated/tasks/tasks";
import { waitingTasks } from "./tasks";

const counted = new Set<(count: number) => void>();

/** What Notifications lists now, said by the screen itself once it has read the lists: the badge follows at once. */
export function showWaitingCount(count: number) {
  for (const show of counted) show(count);
}

/**
 * How many things wait on the person, which is what Notifications lists (app/approvals.tsx): what their Bots
 * asked to approve, the questions they asked, what the Bots' check-ins found, and the tasks that wait on the
 * person. The badge on More, and the count beside Notifications there. Read when the tabs open, each time the
 * person moves to another screen, and when the app comes back to the front; it doesn't poll, as the badge is a
 * hint and Notifications itself reads the full lists, and says its count here as it changes
 * ({@link showWaitingCount}). A count that fails to read keeps the last one.
 */
export function useWaitingCount(enabled: boolean, readAgain: unknown) {
  const [count, setCount] = useState(0);
  const read = useCallback(async () => {
    try {
      const [inbox, items, tasks] = await Promise.all([
        loadApprovalInbox(),
        everyPage(
          (page) => listCheckInItems(ORGANIZATION_ID, page),
          (page) => page.checkInItems,
        ),
        everyPage(
          (page) => listTasks(ORGANIZATION_ID, page),
          (page) => page.tasks,
        ),
      ]);
      setCount(
        inbox.requests.filter((request) => request.status === "pending")
          .length +
          inbox.questions.length +
          items.length +
          waitingTasks(tasks).length,
      );
    } catch {
      // The badge keeps what it last showed.
    }
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: readAgain only says when to read again
  useEffect(() => {
    if (!enabled) {
      setCount(0);
      return;
    }
    void read();
    counted.add(setCount);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void read();
    });
    return () => {
      counted.delete(setCount);
      appState.remove();
    };
  }, [enabled, read, readAgain]);
  return count;
}
