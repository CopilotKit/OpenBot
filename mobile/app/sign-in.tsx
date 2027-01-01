import { router } from "expo-router";
import { Button } from "heroui-native/button";
import { useState } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { authClient, serverUrl, signIn } from "../src/auth";
import { builtForUrl, chosenUrl } from "../src/chosen-server";
import { Notice, Text } from "../src/components";
import { LaunchOrb, LaunchReveal } from "../src/launch";
import { CLOUD } from "../src/server-address";

/**
 * Sign in: OpenBot's orb, a welcome, and one Sign in button. Opening the app signed out, the launch splash's orb
 * glides into this one and the rest rises in after it (../src/launch.tsx). It opens this OpenBot's own sign-in
 * page in the system browser (../src/oauth.ts), which offers every way in it has, OpenBot Cloud's
 * included.
 *
 * Under it, the way to a company's own OpenBot (./own-openbot.tsx). Signing in to the OpenBot the app was built for
 * asks nothing about it.
 */
export default function SignIn() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { isPending } = authClient.useSession();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    setError("");
    try {
      // False when the person closed the browser: nothing to say, they can try again.
      if (await signIn()) router.replace("/");
    } catch (failure) {
      // A SignInError's message is written for the person.
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't sign you in. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  // The page's column: 440 points and the page's own margins (px-6).
  const side = Math.max(0, Math.floor((width - 440 - 48) / 2));
  return (
    <ScrollView
      className="flex-1 bg-background"
      // A phone's width at most, in the middle of a big screen (iPhone Duo open), as onboarding's steps are. On the
      // scroll view, so a phone's own page is laid out just as it was.
      style={side > 0 ? { paddingHorizontal: side } : undefined}
      contentContainerClassName="flex-grow justify-center gap-10 px-6"
      contentContainerStyle={{
        paddingTop: insets.top + 24,
        paddingBottom: insets.bottom + 24,
      }}
    >
      <View className="items-center gap-5">
        <LaunchOrb size={96} />
        <View className="items-center gap-1.5">
          <LaunchReveal order={0}>
            <Text variant="title">Welcome to OpenBot</Text>
          </LaunchReveal>
          <LaunchReveal order={1}>
            <Text tone="muted" className="text-center">
              {isPending
                ? "Checking your session…"
                : chosenUrl
                  ? "Sign in to your company's OpenBot to pick up where you left off."
                  : "Sign in with your OpenBot account to pick up where you left off."}
            </Text>
          </LaunchReveal>
        </View>
      </View>
      <LaunchReveal order={2} className="gap-3">
        <Notice message={error} />
        <Button isDisabled={busy || isPending} onPress={() => void start()}>
          Sign in
        </Button>
        <Button
          variant="ghost"
          isDisabled={busy || isPending}
          onPress={() => router.push("/own-openbot")}
        >
          {!chosenUrl && builtForUrl === CLOUD
            ? "Use your company's OpenBot"
            : "Use a different OpenBot"}
        </Button>
      </LaunchReveal>
      <LaunchReveal order={3}>
        <Text variant="caption" tone="muted" className="text-center">
          {serverUrl}
        </Text>
      </LaunchReveal>
    </ScrollView>
  );
}
