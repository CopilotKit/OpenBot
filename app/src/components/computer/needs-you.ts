import { useEffect, useState } from "react";
import { readControl } from "@/lib/computers/control";
import { nextReadIn, STEADY_READS } from "@/lib/computers/poll-pace";
import {
  watchWindowAttention,
  windowAttention,
} from "@/lib/desktop/window-attention";
import { waitAfterFailure } from "@/lib/failure-wait";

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
    let failures = 0;
    let failed: unknown;
    const plan = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!live) return;
      const wait = nextReadIn(attention, unchanged, INTERVAL_MS);
      // A read that failed waits at least the app's one rule for it (doubled, never sooner than
      // Retry-After, lib/failure-wait.ts), so a 429 is not asked again on the usual beat.
      const held =
        failures > 0 ? waitAfterFailure(failed, failures, INTERVAL_MS) : null;
      if (wait !== null)
        timer = setTimeout(
          () => void check(),
          held === null ? wait : Math.max(wait, held),
        );
    };
    const check = async () => {
      checking = true;
      let refused = false;
      const state = await readControl(botId, undefined, undefined, (error) => {
        failed = error;
        refused = true;
      }).catch(() => null);
      if (!live) return;
      failures = refused ? failures + 1 : 0;
      // A read that failed says nothing about whether the Bot needs the person: what was shown stays.
      if (refused) {
        checking = false;
        plan();
        return;
      }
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
