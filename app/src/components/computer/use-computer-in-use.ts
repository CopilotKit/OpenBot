import { useEffect, useRef, useState } from "react";
import {
  onComputerActivity,
  onComputerActivityWithdrawn,
  QUIET_GAP_MS,
} from "@/lib/copilot/computer-activity";

/**
 * Whether a Bot is using its computer now: it reached it within the last `QUIET_GAP_MS`.
 *
 * The Computer button marks this instead of the Computer opening itself. It used to open beside the
 * conversation, or over it on a narrow window, the moment a Bot browsed, during the very first task
 * too, and the person lost the conversation they were reading. Now the mark says the Bot is working
 * there, and the person opens it if they want to watch.
 *
 * A call that is taken back (refused, so nothing happened) ends the mark if it was the last one.
 */
export function useComputerInUse(botId: string | undefined): boolean {
  const [inUse, setInUse] = useState(false);
  /** The latest call for this Bot, so only it can end the mark. */
  const latest = useRef<number | null>(null);

  useEffect(() => {
    setInUse(false);
    latest.current = null;
    if (!botId) return;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const end = () => {
      clearTimeout(quiet);
      latest.current = null;
      setInUse(false);
    };
    const stopActivity = onComputerActivity((activity) => {
      if (activity.botId !== botId) return;
      latest.current = activity.announcement;
      setInUse(true);
      clearTimeout(quiet);
      quiet = setTimeout(end, QUIET_GAP_MS);
    });
    const stopWithdrawals = onComputerActivityWithdrawn((withdrawal) => {
      if (withdrawal.botId !== botId) return;
      if (latest.current === withdrawal.announcement) end();
    });
    return () => {
      clearTimeout(quiet);
      stopActivity();
      stopWithdrawals();
    };
  }, [botId]);

  return inUse;
}
