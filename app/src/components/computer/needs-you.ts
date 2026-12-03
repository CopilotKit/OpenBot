import { useEffect, useState } from "react";
import { readControl } from "@/lib/computers/control";
import { nextReadIn, STEADY_READS } from "@/lib/computers/poll-pace";
import {
  watchWindowAttention,
  windowAttention,
} from "@/lib/desktop/window-attention";

/**
 * Poll closed screens for control/secret prompts so blocked Bots can surface outside the screen.
 *
 * At the pace `nextReadIn` gives: none while the window is out of sight, rarely while OpenBot
 * Desktop is behind another app, and less often while the answer stays the same.
 */

const INTERVAL_MS = 3_000;

export function useNeedsYou(botId: string | undefined, when: boolean): boolean {
  const [needed, setNeeded] = useState(false);

  useEffect(() => {
    if (!botId || !when) {
      setNeeded(false);
      return;
    }

    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checking = false;
    let unchanged = 0;
    let last: boolean | undefined;
    let attention = windowAttention();
    const plan = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!live) return;
      const wait = nextReadIn(attention, unchanged, INTERVAL_MS);
      if (wait !== null) timer = setTimeout(() => void check(), wait);
    };
    const check = async () => {
      checking = true;
      const state = await readControl(botId).catch(() => null);
      if (!live) return;
      const now = Boolean(
        state &&
          (state.requested ||
            state.holder === "human" ||
            state.recoveryRequired ||
            state.secretWanted !== undefined),
      );
      unchanged = state && now === last ? unchanged + 1 : 0;
      last = now;
      setNeeded(now);
      checking = false;
      plan();
    };

    const stopWatching = watchWindowAttention({
      attention: (next) => {
        const before = attention;
        attention = next;
        if (next === "hidden" || (next === "unfocused" && before === "shown")) {
          if (!checking) plan();
          return;
        }
        unchanged = 0;
        if (!checking) {
          clearTimeout(timer);
          void check();
        }
      },
      activity: () => {
        if (unchanged < STEADY_READS) return;
        unchanged = 0;
        if (!checking) plan();
      },
    });
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
      stopWatching();
    };
  }, [botId, when]);

  return needed;
}
