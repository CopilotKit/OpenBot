import { useEffect } from "react";
import { recordAppOpened } from "@/lib/app-opened";

/**
 * Tells OpenBot the person opened the signed-in app (lib/app-opened.ts): once per load of the
 * page, from the moment the signed-in app is first drawn, with a session they just made or one they
 * already had. Drawn only by a visit, never by a hover's preload. Draws nothing.
 */
export function AppOpenedReport() {
  useEffect(() => {
    void recordAppOpened();
  }, []);
  return null;
}
