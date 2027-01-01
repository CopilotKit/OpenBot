import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { proactiveAllowedQueryOptions } from "@/lib/proactive";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";

/**
 * Whether proactivity is on for all the person's Bots, as its switch on the Chief of Staff's settings
 * shows it: true, false, `"admin"` when their admin turned it off, or undefined before it is known.
 * For a row elsewhere that says so and links to the switch (Settings → Notifications). Kept apart
 * from the switch, so a screen that only says it never carries the switch itself
 * (`proactivity-settings-one-screen.test.ts`). With `ask` false it asks the server nothing, and
 * answers only from what is already in hand.
 */
export function useProactivityOn({
  ask = true,
}: {
  ask?: boolean;
} = {}): boolean | "admin" | undefined {
  const user = useQuery({ ...currentUserQueryOptions(), enabled: ask }).data;
  const preferences = useQuery({
    ...userPreferencesQueryOptions(user?.id),
    enabled: ask && Boolean(user?.id),
  });
  const allowed = useQuery({ ...proactiveAllowedQueryOptions(), enabled: ask });
  if (allowed.data === false) return "admin";
  const chosen = preferences.data?.proactive;
  return chosen === undefined ? undefined : chosen === "on";
}
