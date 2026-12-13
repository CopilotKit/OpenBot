import { router } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PrimaryButton, Screen, ScrollScreen } from "../../src/components";
import { ConnectAi } from "../../src/connect-ai";

/**
 * Connect your AI, from anywhere in the app: where a conversation whose run had no AI sends the person
 * (`connectAiRouteFor` in src/setup.ts). Done, at the foot, goes back to where they were once Bots have an AI
 * to run on.
 */
export default function ConnectYourAi() {
  const [connected, setConnected] = useState(false);
  // While a provider's page is open, its own button is the one to press.
  const [choosing, setChoosing] = useState(false);
  const insets = useSafeAreaInsets();
  return (
    <Screen>
      <ScrollScreen>
        <ConnectAi
          onConnectedChange={setConnected}
          onChoosingChange={setChoosing}
        />
      </ScrollScreen>
      {connected && !choosing ? (
        <View
          className="bg-background px-4 pt-2"
          style={{ paddingBottom: Math.max(insets.bottom, 16) }}
        >
          <PrimaryButton
            onPress={() =>
              router.canGoBack() ? router.back() : router.replace("/")
            }
          >
            Done
          </PrimaryButton>
        </View>
      ) : null}
    </Screen>
  );
}
