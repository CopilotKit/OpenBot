/**
 * The cover over the app while the person is away from it, and until OpenBot has said this phone is still signed in as
 * they come back. When it shows and lifts is src/away.ts; the root layout draws it over everything (app/_layout.tsx).
 */
import * as Network from "expo-network";
import { Button } from "heroui-native/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, Platform, View } from "react-native";
import { FullWindowOverlay } from "react-native-screens";
import { useCSSVariable } from "uniwind";
import { authClient } from "./auth";
import { type AwayCover as Cover, watchAway } from "./away";
import { Text } from "./components";

/** Only while somebody is signed in: signed out, there is nothing of anybody's to cover. */
export function useAwayCover(signedIn: boolean) {
  const [cover, setCover] = useState<Cover>("none");
  const away = useRef<ReturnType<typeof watchAway>>(undefined);
  useEffect(() => {
    if (!signedIn) return;
    const watch = watchAway({
      askSignIn: authClient.askWhoIsSignedIn,
      show: setCover,
    });
    away.current = watch;
    const moves = AppState.addEventListener("change", watch.moved);
    let connected = true;
    const network = Network.addNetworkStateListener((state) => {
      const now = state.isConnected !== false;
      if (now && !connected) watch.online();
      connected = now;
    });
    return () => {
      moves.remove();
      network.remove();
      watch.stop();
      away.current = undefined;
      setCover("none");
    };
  }, [signedIn]);
  const retry = useCallback(() => away.current?.retry(), []);
  return { cover: signedIn ? cover : "none", retry };
}

export function AwayCover({
  cover,
  onRetry,
}: {
  cover: Cover;
  onRetry: () => void;
}) {
  const muted = useCSSVariable("--color-muted") as string | undefined;
  if (cover === "none") return null;
  const page = (
    <View
      className="absolute inset-0 items-center justify-center bg-background px-6"
      accessibilityViewIsModal
    >
      {cover === "checking" ? (
        <ActivityIndicator
          color={muted}
          accessibilityLabel="Checking your sign-in"
        />
      ) : null}
      {cover === "unreachable" ? (
        <View className="w-full max-w-[480px] gap-3">
          <Text variant="title">Can't reach OpenBot</Text>
          <Text>
            Your chats show again once OpenBot can check that this phone is
            still signed in.
          </Text>
          <Button className="mt-2 self-start" onPress={onRetry}>
            Try again
          </Button>
        </View>
      ) : null}
    </View>
  );
  // iOS draws a sheet over the whole app, this view included, so there the cover goes over the window.
  return Platform.OS === "ios" ? (
    <FullWindowOverlay>{page}</FullWindowOverlay>
  ) : (
    page
  );
}
