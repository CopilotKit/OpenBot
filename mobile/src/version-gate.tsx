/**
 * The screen the root layout shows in place of the app when the app is too old for its OpenBot ("Update OpenBot", or
 * the security sentence when the minimum was raised for a security problem). It covers everything, headers included,
 * so nothing behind it is shown failing.
 */

import { Button } from "heroui-native/button";
import * as SecureStore from "expo-secure-store";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { serverUrl } from "./auth";
import { moveToBuiltForServer } from "./change-server";
import { builtForName, chosenUrl } from "./chosen-server";
import {
  APP_UPDATE_SENTENCE,
  onUpdateRequired,
  SECURITY_UPDATE_SENTENCE,
  type VersionVerdict,
} from "./client-version";
import { Text } from "./components";
import { keptVerdictText, readKeptVerdict, recheckDue } from "./kept-checks";
import { RELEASE } from "./release";
import { checkVersion } from "./version-check";

/** How long the first check, with no answer kept yet, may hold the app before it opens anyway. */
const CHECK_WAIT_MS = 8_000;

/** The last answer, kept for this OpenBot, so the next start opens on it. */
const KEY = `openbot-version-verdict-${new URL(serverUrl).host}`.replace(
  /[^a-zA-Z0-9._-]/g,
  "-",
);

/**
 * The decision, and how to ask again. The app opens on the answer kept from last time and asks again behind it; only a
 * first start, with nothing kept, waits for the answer (at most {@link CHECK_WAIT_MS}). Coming back to the front asks
 * again at most every 15 minutes (./kept-checks.ts). Any refusal that says the app is too old changes it at once.
 */
export function useVersionVerdict(signedIn: boolean, sessionPending = false) {
  const [verdict, setVerdict] = useState<VersionVerdict | "checking">(
    "checking",
  );
  const lastAt = useRef(0);
  const check = useCallback(async () => {
    // Not before the session has answered: which organization's deployment to read depends on it.
    if (sessionPending) return;
    lastAt.current = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<"waited">((resolve) => {
      timer = setTimeout(() => resolve("waited"), CHECK_WAIT_MS);
    });
    const asked = checkVersion(signedIn);
    // Kept as it is answered, even after the wait gave up on it.
    void asked.then((answer) =>
      SecureStore.setItemAsync(KEY, keptVerdictText(answer, RELEASE)).catch(
        () => {},
      ),
    );
    const decided = await Promise.race([asked, waited]);
    clearTimeout(timer);
    if (decided !== "waited") setVerdict(decided);
    // Waited out: the app opens, unless a kept answer already decided, and the answer lands when it comes.
    else {
      setVerdict((now) => (now === "checking" ? { kind: "ok" } : now));
      void asked.then(setVerdict);
    }
  }, [signedIn, sessionPending]);
  // The kept answer, once, before the first check finishes.
  useEffect(() => {
    let live = true;
    void SecureStore.getItemAsync(KEY)
      .catch(() => null)
      .then((text) => {
        const kept = readKeptVerdict(text, RELEASE);
        if (live && kept)
          setVerdict((now) => (now === "checking" ? kept : now));
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    void check();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && recheckDue(lastAt.current, Date.now()))
        void check();
    });
    const stop = onUpdateRequired((detail, security) =>
      setVerdict(
        security
          ? { kind: "app", detail, security: true }
          : { kind: "app", detail },
      ),
    );
    return () => {
      subscription.remove();
      stop();
    };
  }, [check]);
  return { verdict, check };
}

export function VersionGate({
  verdict,
  signedIn,
  onRetry,
}: {
  verdict: VersionVerdict | "checking";
  /** Signed out, the OpenBot is still the person's to change: this covers the sign-in screen, where they would. */
  signedIn: boolean;
  onRetry: () => void;
}) {
  const muted = useCSSVariable("--color-muted") as string | undefined;
  if (verdict !== "checking" && verdict.kind === "ok") return null;
  return (
    <View
      className="absolute inset-0 items-center justify-center bg-background px-6"
      accessibilityViewIsModal
    >
      {verdict === "checking" ? (
        <ActivityIndicator
          color={muted}
          accessibilityLabel="Checking OpenBot"
        />
      ) : (
        <View className="w-full max-w-[480px] gap-3">
          {verdict.security ? (
            // The security sentence is the heading, and says what to do: nothing repeats it below.
            <Text variant="title">{SECURITY_UPDATE_SENTENCE}</Text>
          ) : (
            <>
              <Text variant="title">{APP_UPDATE_SENTENCE}</Text>
              <Text>{verdict.detail}</Text>
            </>
          )}
          <Text variant="caption" tone="muted">
            {serverUrl}
          </Text>
          <Button className="mt-2 self-start" onPress={onRetry}>
            Try again
          </Button>
          {chosenUrl && !signedIn ? (
            <Button
              variant="ghost"
              className="self-start"
              onPress={() => void moveToBuiltForServer()}
            >
              {`Use ${builtForName}`}
            </Button>
          ) : null}
        </View>
      )}
    </View>
  );
}
