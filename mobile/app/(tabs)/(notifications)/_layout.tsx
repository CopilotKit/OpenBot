import { router, Stack } from "expo-router";
import { authClient } from "../../../src/auth";
import { checksWords } from "../../../src/checks-words";
import { useHeaderOptions, useTabRoot } from "../../../src/header";
import { IconMessages } from "../../../src/icons";
import { useRedesign } from "../../../src/use-redesign";

/**
 * The Tasks tab's stack: everything that waits on the person and what their Bots are doing for them. Its one button
 * opens the Chief of Staff's conversation, where the morning brief and each look that raised something arrive, as
 * Claude Duet's Chat sits beside its Tasks.
 *
 * In the new design it is Inbox, the one list of what every Bot brings the person, and Chief of Staff is no longer a
 * place of its own: its work is the Inbox's rows, and what it did across Bots is Checks across Bots, under Settings →
 * Notifications, whose page opens its conversation. So the Inbox's bar carries no button of its own for it, as the
 * design draws it.
 */
export default function TasksLayout() {
  const { data: session } = authClient.useSession();
  const redesign = useRedesign(Boolean(session)).on;
  // The tab's bar: its title from the tabs model (Tasks, or Inbox in the new design, with Home at its start).
  const bar = useTabRoot(
    "(notifications)",
    redesign
      ? []
      : [
          {
            label: checksWords(false).title,
            sf: "text.bubble",
            icon: IconMessages,
            onPress: () => router.push("/chief-of-staff-chat"),
          },
        ],
  );
  return (
    <Stack screenOptions={useHeaderOptions()}>
      <Stack.Screen name="notifications" options={bar} />
    </Stack>
  );
}
