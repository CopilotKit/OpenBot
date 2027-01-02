/**
 * A notification that wasn't opened, and why (../src/where-it-lives.ts, `openNotification`): it is from an organization
 * the person isn't in, or the phone couldn't check that they are. Nothing from it is shown, and the app stays in the
 * organization it was in (../src/notification-blocked-view.tsx draws it).
 */
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { NotificationBlockedView } from "../src/notification-blocked-view";
import { tryBlockedAgain } from "../src/notification-open";

export default function NotificationBlockedScreen() {
  const { why } = useLocalSearchParams<{ why?: string }>();
  const [trying, setTrying] = useState(false);
  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ title: "" }} />
      <NotificationBlockedView
        why={why === "not-member" ? "not-member" : "unverified"}
        trying={trying}
        onTryAgain={() => {
          setTrying(true);
          void tryBlockedAgain().finally(() => setTrying(false));
        }}
        onHome={() =>
          router.canGoBack() ? router.back() : router.replace("/")
        }
      />
    </View>
  );
}
