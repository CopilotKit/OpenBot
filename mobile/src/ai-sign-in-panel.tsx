/**
 * A provider's sign-in on the phone (./ai-sign-in.ts): one button that opens the provider's page in the browser, and
 * then what the page asks for. ChatGPT and xAI show a code to check or enter there, and finish on their own once the
 * person approves; Claude shows a code once approved, which the person pastes here. Approved, it is connected as the
 * person's AI, and `onConnected` is told. An API key is the other way in, a tap away.
 */
import { Input } from "heroui-native/input";
import { TextField } from "heroui-native/text-field";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { useCSSVariable } from "uniwind";
import {
  CHATGPT_NO_CODE,
  SIGN_IN_DIDNT_FINISH,
  type SignInProvider,
  signedInConnection,
  signInLabel,
  signInStart,
} from "./ai-sign-in";
import { ApiError } from "./api";
import type { AiSignIn } from "./api/generated/model";
import { Notice, PrimaryButton, Text } from "./components";
import { TextLink } from "./connect-ai";
import {
  connectAi,
  finishAiSignIn,
  readAiSignIn,
  startAiSignIn,
} from "./setup-api";
import { OUTSIDE_STEPS } from "./shared-copy/outside-steps";
import { closeSignIn, openSignIn } from "./sign-in-browser";

const wait = (seconds: number) =>
  new Promise((resolve) => setTimeout(resolve, seconds * 1000));

export function AiSignInPanel({
  provider,
  model,
  onConnected,
  onUseKey,
}: {
  provider: SignInProvider;
  /** The model an xAI sign-in runs on. */
  model?: string;
  onConnected: () => Promise<void>;
  onUseKey: () => void;
}) {
  const muted = useCSSVariable("--color-muted") as string | undefined;
  const [begun, setBegun] = useState<AiSignIn | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  // A sign-in the person left (another provider, or the screen closed) stops being read.
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current += 1;
    },
    [],
  );

  // The browser's sign-in session (./sign-in-browser.ts): somebody signed in to the provider in their browser is
  // signed in here too.
  const open = (url: string) => void openSignIn(url).catch(() => {});

  async function connected() {
    await connectAi("personal", signedInConnection(provider, model));
    await onConnected();
  }

  async function start() {
    const mine = ++run.current;
    setBusy(true);
    setError("");
    setCode("");
    try {
      const signIn = await startAiSignIn(signInStart(provider));
      if (mine !== run.current) return;
      setBegun(signIn);
      open(signIn.url);
      if (signIn.finish === "code") {
        setBusy(false);
        return;
      }
      // Read where it stands until the person approves it in the browser.
      let interval = signIn.interval;
      for (;;) {
        await wait(interval);
        if (mine !== run.current) return;
        const status = await readAiSignIn(signIn.id);
        if (mine !== run.current) return;
        if (status.status === "approved") {
          // Approved on the provider's page, which never comes back by itself: it closes, and the app goes on.
          closeSignIn();
          break;
        }
        if (status.status === "failed" || status.status === "expired")
          throw new Error(status.detail ?? SIGN_IN_DIDNT_FINISH);
        interval = status.interval;
      }
      await connected();
    } catch (failure) {
      if (mine !== run.current) return;
      setBegun(null);
      setError(
        provider === "openai" &&
          failure instanceof ApiError &&
          failure.status === 422
          ? CHATGPT_NO_CODE
          : failure instanceof Error
            ? failure.message
            : "Couldn't sign in. Try again.",
      );
    } finally {
      if (mine === run.current) setBusy(false);
    }
  }

  async function finish() {
    if (!begun || !code.trim()) return;
    const mine = run.current;
    setBusy(true);
    setError("");
    try {
      const status = await finishAiSignIn(begun.id, code.trim());
      if (mine !== run.current) return;
      if (status.status !== "approved")
        throw new Error(status.detail ?? SIGN_IN_DIDNT_FINISH);
      await connected();
    } catch (failure) {
      if (mine !== run.current) return;
      // A code the server refused (another sign-in's, or none in it): the box stays for the right one.
      if (!(failure instanceof ApiError && failure.status === 400))
        setBegun(null);
      setError(
        failure instanceof Error ? failure.message : SIGN_IN_DIDNT_FINISH,
      );
    } finally {
      if (mine === run.current) setBusy(false);
    }
  }

  const pasting = begun?.finish === "code";
  return (
    <View className="gap-4">
      {begun && !pasting ? (
        // The provider's page is open: the code it asks for, and the wait.
        <View className="items-center gap-2 py-2">
          {begun.userCode ? (
            <>
              <Text tone="muted" className="text-center">
                {provider === "openai"
                  ? OUTSIDE_STEPS.chatgptDeviceCodePage.says
                  : "Enter this code on Grok's page"}
              </Text>
              <Text
                selectable
                className="py-1 text-center font-semibold text-3xl leading-[40px] tracking-widest"
              >
                {begun.userCode}
              </Text>
            </>
          ) : null}
          <View className="flex-row items-center gap-2">
            <ActivityIndicator color={muted} />
            <Text tone="muted">Waiting for you to approve</Text>
          </View>
        </View>
      ) : null}
      {pasting ? (
        <>
          <Text tone="muted" className="text-center">
            Approve on Claude's page, then paste the code it shows.
          </Text>
          <TextField>
            <Input
              value={code}
              onChangeText={(next) => {
                setError("");
                setCode(next);
              }}
              placeholder="Code from Claude"
              accessibilityLabel="Code from Claude"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
              returnKeyType="done"
              onSubmitEditing={() => void finish()}
            />
          </TextField>
        </>
      ) : null}
      <Notice message={error} />
      {pasting && begun ? (
        <>
          <PrimaryButton
            disabled={busy || !code.trim()}
            onPress={() => void finish()}
          >
            {busy ? "Connecting…" : "Connect"}
          </PrimaryButton>
          <TextLink onPress={() => open(begun.url)}>Open Claude again</TextLink>
        </>
      ) : begun ? (
        <TextLink onPress={() => open(begun.url)}>Open the page again</TextLink>
      ) : (
        <>
          <PrimaryButton disabled={busy} onPress={() => void start()}>
            {busy ? "Opening…" : signInLabel(provider)}
          </PrimaryButton>
          <TextLink onPress={onUseKey}>Use an API key instead</TextLink>
        </>
      )}
    </View>
  );
}
