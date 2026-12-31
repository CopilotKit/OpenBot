import { router, Stack } from "expo-router";
import { authClient } from "../../../src/auth";
import { useHeaderOptions, useTabRoot } from "../../../src/header";
import { IconMessages, IconSettings } from "../../../src/icons";
import { useRedesign } from "../../../src/use-redesign";

/**
 * The Tasks tab's stack: everything that waits on the person and what their Bots are doing for them. Its one button
 * opens the Chief of Staff's conversation, where the morning brief and each look that raised something arrive, as
 * Claude Duet's Chat sits beside its Tasks.
 *
 * In the new design it is Inbox. Chief of Staff is no longer a place of its own: its work is the Inbox's rows, and its
 * conversation and its settings are the two buttons here.
 */
export default function TasksLayout() {
  const { data: session } = authClient.useSession();
  const redesign = useRedesign(Boolean(session)).on;
  const chat = {
    label: "Chief of Staff",
    sf: "text.bubble",
    icon: IconMessages,
    onPress: () => router.push("/chief-of-staff-chat"),
  } as const;
  // The tab's bar: its title from the tabs model (Tasks, or Inbox in the new design, with Home at its start), and in the
  // new design the Chief of Staff's settings beside its conversation.
  const bar = useTabRoot(
    "(notifications)",
    redesign
      ? [
          chat,
          {
            label: "Chief of Staff settings",
            sf: "gearshape",
            icon: IconSettings,
            onPress: () => router.push("/chief-of-staff"),
          },
        ]
      : [chat],
  );
  return (
    <Stack screenOptions={useHeaderOptions()}>
      <Stack.Screen
        name="notifications"
        options={bar}
      />
    </Stack>
  );
}
