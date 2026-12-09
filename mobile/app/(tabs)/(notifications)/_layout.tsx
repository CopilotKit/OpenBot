import { Stack } from "expo-router";
import { tabRoot, useHeaderOptions } from "../../../src/header";

/** The Notifications tab's stack: what waits on the person, and whether this phone is told. */
export default function NotificationsLayout() {
  return (
    <Stack screenOptions={useHeaderOptions()}>
      <Stack.Screen name="notifications" options={tabRoot("Notifications")} />
    </Stack>
  );
}
