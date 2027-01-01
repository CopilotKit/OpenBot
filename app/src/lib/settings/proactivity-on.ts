import { useQuery } from "@tanstack/react-query";
import { proactiveAllowedQueryOptions } from "@/lib/proactive";
import { useUserPreferences } from "@/lib/settings/message-list";

/**
 * Whether proactivity is on for all the person's Bots, as its switch on the Chief of Staff's settings
 * shows it: true, false, `"admin"` when their admin turned it off, or undefined before it is known.
 * For a row elsewhere that says so and links to the switch (Settings → Notifications). Kept apart
 * from the switch, so a screen that only says it never carries the switch itself
 * (`proactivity-settings-one-screen.test.ts`).
 */
export function useProactivityOn(): boolean | "admin" | undefined {
  const preferences = useUserPreferences();
  const allowed = useQuery(proactiveAllowedQueryOptions());
  if (allowed.data === false) return "admin";
  const chosen = preferences.data?.proactive;
  return chosen === undefined ? undefined : chosen === "on";
}
