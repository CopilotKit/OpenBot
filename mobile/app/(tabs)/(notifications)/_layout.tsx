import { router, Stack } from "expo-router";
import { useHeaderOptions, useTabRoot } from "../../../src/header";
import { IconMessages } from "../../../src/icons";

/**
 * The Tasks tab's stack (Inbox, in the new design): everything that waits on the person and what their Bots are doing
 * for them. Its one button opens the Chief of Staff's conversation, where the morning brief and each look that raised
 * something arrive, as Claude Duet's Chat sits beside its Tasks.
 */
export default function TasksLayout() {
  return (
    <Stack screenOptions={useHeaderOptions()}>
      <Stack.Screen
        name="notifications"
        options={useTabRoot("(notifications)", [
          {
            label: "Chief of Staff",
            sf: "text.bubble",
            icon: IconMessages,
            onPress: () => router.push("/chief-of-staff-chat"),
          },
        ])}
      />
    </Stack>
  );
}
