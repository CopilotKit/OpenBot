/**
 * The terms, before anything else (OpenBot Cloud): one sentence that names them, each name opening them in the
 * browser, and one button that agrees and goes on, as a phone's own first-run screens ask. Sign out is the way out.
 * The agreement is for the version shown, so terms that change while the screen is open are shown again, with the
 * server's sentence.
 */
import { useState } from "react";
import { Linking } from "react-native";
import { ApiError } from "../api";
import type { ServiceTerms } from "../api/generated/model";
import { BotOrb, Text } from "../components";
import type { Answer } from "../setup";
import { agreeToTerms } from "../setup-api";
import { webLink } from "../web-link";
import { OnboardingFrame } from "./frame";
import { useSignOut } from "./sign-out";

export function TermsStep({
  terms,
  check,
}: {
  terms: Answer<ServiceTerms>;
  check: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const out = useSignOut();
  const answered = terms.kind === "answered" ? terms.value : null;
  const current = answered?.current ?? null;
  // Somebody who agreed to an earlier version is told what changed, not welcomed again.
  const changed = Boolean(answered?.accepted);

  async function agree() {
    setBusy(true);
    setError("");
    try {
      if (current) await agreeToTerms(current.version);
      await check();
    } catch (failure) {
      if (
        failure instanceof ApiError &&
        failure.code === "SERVICE_TERMS_CHANGED"
      ) {
        setError(failure.message);
        await check();
      } else setError("Couldn't save that you agreed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const open = (address: string) => {
    const link = webLink(address);
    if (link) void Linking.openURL(link.href).catch(() => {});
  };

  return (
    <OnboardingFrame
      stepKey="terms"
      at={0}
      of={1}
      hero={<BotOrb seed="openbot" name="OpenBot" size={96} />}
      title={changed ? "The terms have changed" : "Agree to the terms"}
      body={
        changed
          ? "Read the new version to keep using OpenBot."
          : "Read the terms for using OpenBot before you start."
      }
      notice={
        error ||
        (terms.kind === "failed"
          ? terms.status === 503
            ? terms.message
            : "Couldn't load the terms. Try again to continue."
          : "")
      }
      primary={{
        label: current ? "Agree and continue" : "Try again",
        disabled: busy,
        onPress: () => void agree(),
      }}
      secondary={{
        label: out.label,
        disabled: out.busy || busy,
        onPress: out.signOut,
      }}
      footnote={
        current ? (
          <Text tone="muted" className="text-center text-sm leading-5">
            {"By continuing, you agree to the "}
            <Text
              accessibilityRole="link"
              className="text-foreground text-sm underline"
              onPress={() => open(current.termsOfServiceUrl)}
            >
              Terms of Service
            </Text>
            {" and the "}
            <Text
              accessibilityRole="link"
              className="text-foreground text-sm underline"
              onPress={() => open(current.acceptableUseUrl)}
            >
              Acceptable Use Policy
            </Text>
            .
          </Text>
        ) : null
      }
    />
  );
}
