import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { computerStatusQueryOptions } from "@/lib/computers/queries";
import { computerStanding } from "@/lib/computers/state-words";
import {
  onComputerActivity,
  onComputerActivityWithdrawn,
  QUIET_GAP_MS,
} from "@/lib/copilot/computer-activity";
import { hintsSent } from "@/lib/live/hinted";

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
 * A CALL THIS BROWSER MAKES LIGHTS IT AT ONCE, before the server's next read can say so, and the first read of
 * the status after that call decides from then on. A call taken back (refused, so nothing happened) ends the mark
 * if it was the last one. A server that sends no `computers` hint is read again a quiet gap after the last call,
 * so the mark never stays on for good.
 */
export function useComputerInUse(botId: string | undefined): boolean {
  const [reached, setReached] = useState<Reached | null>(null);
  const status = useQuery({
    ...computerStatusQueryOptions(botId ?? ""),
    enabled: Boolean(botId),
    refetchInterval:
      reached !== null && !hintsSent("computers") ? QUIET_GAP_MS : false,
  });

  useEffect(() => {
    setReached(null);
    if (!botId) return;
    const stopActivity = onComputerActivity((activity) => {
      if (activity.botId !== botId) return;
      setReached({ at: Date.now(), announcement: activity.announcement });
    });
    const stopWithdrawals = onComputerActivityWithdrawn((withdrawal) => {
      if (withdrawal.botId !== botId) return;
      setReached((last) =>
        last?.announcement === withdrawal.announcement ? null : last,
      );
    });
    return () => {
      stopActivity();
      stopWithdrawals();
    };
  }, [botId]);

  if (!botId) return false;
  if (computerStanding(status.data) === "in-use") return true;
  // Lit by this browser's own call until a read of the status taken after it answers, or is refused.
  const answeredAt = Math.max(status.dataUpdatedAt, status.errorUpdatedAt);
  return reached !== null && answeredAt <= reached.at;
}
