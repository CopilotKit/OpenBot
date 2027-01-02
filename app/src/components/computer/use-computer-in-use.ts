import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { computerStatusQueryOptions } from "@/lib/computers/queries";
import { computerStanding } from "@/lib/computers/state-words";
import {
  onComputerActivity,
  onComputerActivityWithdrawn,
  QUIET_GAP_MS,
} from "@/lib/copilot/computer-activity";
import { hintsSent, onHint } from "@/lib/live/hinted";

/** A call this browser made to the Bot's computer: when, and which announcement, so a withdrawal ends only it. */
type Reached = { at: number; announcement: number };

/**
 * Whether a Bot is using its computer now, as the server says it: the computer's status (`getComputer`), the
 * same read the computer panel names its state from (`computerStanding`, "In use"), read again when the server
 * says the computer changed (the `computers` hint, `lib/live/apply-hints.ts`). The Computer button marks it
 * instead of the Computer opening itself: the mark says the Bot is working there, and the person opens it if
 * they want to watch.
 *
 * THE SERVER ENDS IT, NOT A TIMER. The mark used to be this browser's own: lit by a call it made, and ended ten
 * seconds after the last one. So it said "In use" for ten seconds after the person pressed Stop, went dark while
 * a Bot thought for longer than that between steps, and never lit for a run this browser wasn't making (a job, a
 * routine, another tab). The server says a run's end the moment it is written, so the mark goes with it.
 *
 * A STEP ON THE COMPUTER LIGHTS IT AT ONCE: a call this browser makes (`callComputer`), or a computer step running
 * in the turn on screen (`useReportsComputerActivity`), which is how a chat opened while a run is already on the
 * computer lights it. The first read of the status after that step decides from then on. A call taken back
 * (refused, so nothing happened) ends the mark if it was the last one.
 *
 * OPENING A CHAT READS NOTHING MORE (cold-load-requests.test.tsx). The mark reads the status only after the
 * server hints that the computer changed (at a run's first step on it, and at its end); otherwise it shows what
 * is already loaded (the panel's read, the same query) and the steps on screen. A server that sends no
 * `computers` hint is read after a step instead, and again a quiet gap after the last, so the mark never stays on
 * for good.
 *
 * A SERVER THAT DOESN'T SAY (no `activity` in its status, as before it did) leaves the mark to the steps alone,
 * as it always was: on with each, and off a quiet gap after the last.
 */
export function useComputerInUse(botId: string | undefined): boolean {
  const [reached, setReached] = useState<Reached | null>(null);
  /** Lit by this browser's calls alone, for a server that doesn't say: off a quiet gap after the last. */
  const [quietLit, setQuietLit] = useState(false);
  /** Whether the server hinted at this computer, or this browser reached it: only then is the status read here. */
  const [wanted, setWanted] = useState(false);
  const status = useQuery({
    ...computerStatusQueryOptions(botId ?? ""),
    enabled: Boolean(botId) && wanted,
    refetchInterval:
      reached !== null && !hintsSent("computers") ? QUIET_GAP_MS : false,
  });

  useEffect(() => {
    setReached(null);
    setQuietLit(false);
    setWanted(false);
    if (!botId) return;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let latest: number | null = null;
    const stopHints = onHint((hint) => {
      if (!hint.changed.includes("computers")) return;
      if (hint.botId !== undefined && hint.botId !== botId) return;
      setWanted(true);
    });
    const stopActivity = onComputerActivity((activity) => {
      if (activity.botId !== botId) return;
      latest = activity.announcement;
      // A server that hints reads the status at the run's hints; one that doesn't, after each step.
      if (!hintsSent("computers")) setWanted(true);
      setReached({ at: Date.now(), announcement: activity.announcement });
      setQuietLit(true);
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        latest = null;
        setQuietLit(false);
      }, QUIET_GAP_MS);
    });
    const stopWithdrawals = onComputerActivityWithdrawn((withdrawal) => {
      if (withdrawal.botId !== botId || latest !== withdrawal.announcement)
        return;
      clearTimeout(quiet);
      latest = null;
      setQuietLit(false);
      setReached(null);
    });
    return () => {
      clearTimeout(quiet);
      stopHints();
      stopActivity();
      stopWithdrawals();
    };
  }, [botId]);

  if (!botId) return false;
  const data = status.data;
  // A server that doesn't say: the steps alone.
  if (data && !data.activity) return quietLit;
  if (data && computerStanding(data) === "in-use") return true;
  // Lit by a step until a read of the status taken after it answers, or is refused.
  const answeredAt = Math.max(status.dataUpdatedAt, status.errorUpdatedAt);
  if (reached === null || answeredAt > reached.at) return false;
  // Nothing read yet: a server that hints reads at the run's end hint; one that doesn't, the quiet gap ends it.
  return data !== undefined || hintsSent("computers") ? true : quietLit;
}
