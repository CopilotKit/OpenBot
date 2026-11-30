import { Stack } from "expo-router";
import { Button } from "heroui-native/button";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useCallback, useState } from "react";
import { Alert, View } from "react-native";
import {
  blockerWords,
  DELETE_PHRASE,
  DELETION_WAIT_DAYS,
  refusalKind,
  scheduledSentence,
  typedRight,
} from "../src/account-deletion";
import {
  getAccountDeletion,
  requestAccountDeletion,
} from "../src/api/generated/people/people";
import { authClient, signIn } from "../src/auth";
import {
  Notice,
  Row,
  Rows,
  Screen,
  ScrollScreen,
  Section,
  SheetTitle,
  Text,
} from "../src/components";
import { IconBuilding } from "../src/icons";
import { useLoad } from "../src/use-load";

const TITLE = "Delete account";

/** One line of what is deleted or kept. */
function Line({ children }: { children: string }) {
  return (
    <View className="flex-row gap-2">
      <Text tone="muted">•</Text>
      <Text className="flex-1">{children}</Text>
    </View>
  );
}

/**
 * Deleting the person's own account, started here in the app, as the App Store asks of an app people can make
 * an account in. The same step as the web app's (Settings, Delete my account), in its words.
 *
 * The person types their email address and the phrase. The account goes in 14 days, or at once with Delete now.
 * OpenBot signs them out everywhere when it takes the request, so the app forgets its sign-in and says when the
 * account goes. Signing in again before then shows only that, and a way to cancel (src/deletion-gate.tsx).
 *
 * OpenBot takes the request only from a sign-in of the last ten minutes. An older one is refused, and Sign in
 * again opens the sign-in once more, which makes a new one. An organization the person still has to hand over
 * stops the deletion, and each is listed with what to do about it.
 */
export default function DeleteAccount() {
  const { data: session } = authClient.useSession();
  const loadStanding = useCallback(() => getAccountDeletion(), []);
  const standing = useLoad(loadStanding, Boolean(session));
  const [typedEmail, setTypedEmail] = useState("");
  const [typedPhrase, setTypedPhrase] = useState("");
  const [busy, setBusy] = useState<"" | "later" | "now" | "sign-in">("");
  const [error, setError] = useState("");
  const [signInAgain, setSignInAgain] = useState(false);

  const blockers = standing.data?.blockers ?? [];
  const ready =
    typedRight(session?.user.email, typedEmail, typedPhrase) && !busy;

  async function remove(immediate: boolean) {
    setBusy(immediate ? "now" : "later");
    setError("");
    setSignInAgain(false);
    try {
      const scheduled = await requestAccountDeletion({
        confirmEmail: typedEmail.trim(),
        confirmPhrase: typedPhrase.trim(),
        ...(immediate ? { immediate: true } : {}),
      });
      // OpenBot has ended this sign-in with the request: the phone forgets it, and the sign-in screen is next.
      await authClient.signedOutByOpenBot();
      Alert.alert(scheduledSentence(scheduled.deleteAfter, immediate));
    } catch (failure) {
      const kind = refusalKind(failure);
      // What stops it is read again, and the list takes the form's place.
      if (kind === "blocked") await standing.refresh();
      setSignInAgain(kind === "sign-in-again");
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't delete your account. Try again.",
      );
    } finally {
      setBusy("");
    }
  }

  async function again() {
    setBusy("sign-in");
    try {
      // A new sign-in, though the browser remembers the person: the one OpenBot counts as recent.
      if (await signIn({ fresh: true })) {
        setError("");
        setSignInAgain(false);
      }
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Sign-in didn't finish. Try again.",
      );
    } finally {
      setBusy("");
    }
  }

  return (
    <Screen fade={false}>
      <Stack.Screen options={{ title: TITLE }} />
      <SheetTitle title={TITLE} />
      <ScrollScreen className="gap-5" fade={false}>
        <Notice
          message={error || standing.error}
          action={
            signInAgain ? (
              <Button
                size="sm"
                variant="outline"
                isDisabled={Boolean(busy)}
                onPress={() => void again()}
              >
                {busy === "sign-in" ? "Opening sign-in…" : "Sign in again"}
              </Button>
            ) : undefined
          }
        />
        {blockers.length > 0 ? (
          <Section title="Before you can delete your account, sort out these organizations.">
            <Rows>
              {blockers.map((blocker) => (
                <Row
                  key={blocker.organizationId}
                  icon={IconBuilding}
                  title={blocker.organizationName}
                  description={blockerWords(blocker)}
                  chevron={false}
                />
              ))}
            </Rows>
          </Section>
        ) : (
          <>
            <Text>
              {`Your account is deleted in ${DELETION_WAIT_DAYS} days. Sign in before then to cancel. Delete now deletes it straight away, and you can't undo it.`}
            </Text>
            <Section title="Deleted">
              <View className="gap-2 px-1">
                <Line>
                  Your conversations, memory, Bots, skills and routines that are
                  only yours.
                </Line>
                <Line>Your saved logins, connections and computer.</Line>
              </View>
            </Section>
            <Section title="Kept">
              <View className="gap-2 px-1">
                <Line>
                  Messages you sent in organizations you share with others. They
                  show as from Deleted user.
                </Line>
                <Line>
                  Security log entries, for 180 days, without your name or
                  email.
                </Line>
              </View>
            </Section>
            <TextField isRequired>
              <Label>Type your email address</Label>
              <Input
                value={typedEmail}
                onChangeText={setTypedEmail}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                keyboardType="email-address"
                editable={!busy}
              />
            </TextField>
            <TextField isRequired>
              <Label>{`Type ${DELETE_PHRASE}`}</Label>
              <Input
                value={typedPhrase}
                onChangeText={setTypedPhrase}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                editable={!busy}
              />
            </TextField>
            <View className="gap-2">
              <Button
                variant="danger"
                isDisabled={!ready}
                onPress={() => void remove(false)}
              >
                {busy === "later"
                  ? "Deleting…"
                  : `Delete in ${DELETION_WAIT_DAYS} days`}
              </Button>
              <Button
                variant="outline"
                isDisabled={!ready}
                onPress={() => void remove(true)}
              >
                {busy === "now" ? "Deleting…" : "Delete now"}
              </Button>
            </View>
          </>
        )}
      </ScrollScreen>
    </Screen>
  );
}
