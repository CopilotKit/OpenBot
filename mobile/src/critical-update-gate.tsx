/**
 * Critical updates on the phone (src/critical-update.ts), with Expo's own updates: looked for as the app starts, under
 * the launch cover, and each time it comes back to the front.
 *
 * `useCriticalUpdate` answers `settled` once the first look has said no critical update is coming, or has taken too
 * long. The launch cover waits for it, and so do the app's own background requests (push registration, live updates),
 * so the code a critical update replaces doesn't start before it is replaced.
 */
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { criticalUpdateOf, startCriticalUpdate } from "./critical-update";

export function useCriticalUpdate(): { settled: boolean } {
  const [settled, setSettled] = useState(!Updates.isEnabled);
  const looking = useRef(false);
  useEffect(() => {
    const running = criticalUpdateOf(Constants.expoConfig);
    const look = (atStart: boolean) => {
      if (looking.current) return;
      looking.current = true;
      void startCriticalUpdate(Updates, running, (critical) => {
        if (atStart && !critical) setSettled(true);
      }).then((outcome) => {
        looking.current = false;
        // A critical update that couldn't be downloaded holds nothing up: the app goes on with what it has.
        if (atStart && outcome === "none") setSettled(true);
      });
    };
    look(true);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") look(false);
    });
    return () => subscription.remove();
  }, []);
  return { settled };
}
