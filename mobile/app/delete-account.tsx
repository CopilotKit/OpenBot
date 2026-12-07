import { router, Stack, useFocusEffect } from "expo-router";
import { Button } from "heroui-native/button";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useCallback, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { useCSSVariable } from "uniwind";
import {
  blockerWayOn,
  blockerWords,
  DELETE_PHRASE,
  deleteAccountSendingAgain,
  deleteAgainSaid,
  keepReceipt,
  typedRight,
} from "../src/account-deletion";
import { rereadOrganizations } from "../src/api";
import type { AccountDeletionBlocker } from "../src/api/generated/model";
import { removeOrganizationMember } from "../src/api/generated/organizations/organizations";
import {
  getAccountDeletion,
  requestAccountDeletion,
} from "../src/api/generated/people/people";
import { authClient, signIn } from "../src/auth";
import {
  ListRow,
  Monogram,
  Notice,
  RowGlyph,
  Screen,
  ScrollScreen,
  SheetTitle,
  Text,
} from "../src/components";
import { IconArchive, IconTrash, type TablerIcon } from "../src/icons";
import { useLoad } from "../src/use-load";

const TITLE = "Delete account";

/** A deleted account's receipt, in place of this sheet (app/deletion-receipt.tsx). */
function openReceipt(id: string) {
  router.dismissAll();
  router.push({ pathname: "/deletion-receipt", params: { id } });
}

/** What happens to one kind of thing: its glyph, the word for it, and each thing it covers on a line of its own. */
function Outcome({
  icon,
  tone,
  title,
  lines,
}: {
  icon: TablerIcon;
  tone?: "danger";
  title: string;
  lines: string[];
}) {
  return (
    <View className="flex-row gap-3">
      <RowGlyph icon={icon} tone={tone} size={36} />
      <View className="flex-1 gap-1 pt-0.5">
        <Text variant="label">{title}</Text>
        {lines.map((line) => (
          <Text key={line} tone="muted" className="text-sm leading-5">
            {line}
          </Text>
        ))}
      </View>
    </View>
  );
}

/**
 * Deleting the person's own account, started here in the app, as the App Store asks of an app people can make
 * an account in. It has the same steps and words as the web app's (Settings, General, Delete account).
 *
 * The person types their email address and the phrase. Delete account works only when both match, and one press
 * deletes the account at once. OpenBot ends every sign-in of the account with it. Then the app shows its receipt
 * (what was deleted, kept and why, per system: app/deletion-receipt.tsx) and forgets its own sign-in; Done there goes
 * on to the sign-in screen. An OpenBot from before receipts is told as before: an alert, then sign-in.
 *
 * OpenBot takes the request only from a sign-in of the last ten minutes. An older one is refused, and Sign in
 * again opens the sign-in once more, which makes a new one. An organization that the person still has to deal
 * with stops the deletion. The sheet lists each one, with the way on from it where the phone has one.
 *
 * Two refusals are answered by sending the request again: the deletion stopped partway, or another request deletes
 * the account now. The app sends it again by itself, 3 times. Still refused, with a receipt, the sheet closes and the
 * being-deleted page shows what is done and what is still being deleted; without one (an OpenBot from before
 * receipts), the person presses Delete account again, told in the app's own words. Every other refusal is said in
 * the server's own words. The being-deleted page (src/deletion-gate.tsx) opens this same sheet from its Finish
 * deleting button.
 */
export default function DeleteAccount() {
  const { data: session } = authClient.useSession();
  const loadStanding = useCallback(() => getAccountDeletion(), []);
  const standing = useLoad(
    { queryKey: ["accountDeletion"], queryFn: loadStanding },
    Boolean(session),
  );
  const [typedEmail, setTypedEmail] = useState("");
  const [typedPhrase, setTypedPhrase] = useState("");
  const [busy, setBusy] = useState<"" | "delete" | "sign-in" | "leave">("");
  const [error, setError] = useState("");
  const [signInAgain, setSignInAgain] = useState(false);
  const muted = useCSSVariable("--color-muted") as string | undefined;

  // Back from deleting an organization that stopped it: the list is read again, and has one less.
  const { refresh: readStanding } = standing;
  useFocusEffect(
    useCallback(() => {
      void readStanding();
    }, [readStanding]),
  );

  const blockers = standing.data?.blockers ?? [];
  const ready =
    typedRight(session?.user.email, typedEmail, typedPhrase) && !busy;

  async function remove() {
    setBusy("delete");
    setError("");
    setSignInAgain(false);
    try {
      const outcome = await deleteAccountSendingAgain(
        // No key of its own: src/api/request.ts makes a new Idempotency-Key for each request. So a request sent
        // again really is sent again, and the server does not answer it as a repeat.
        () =>
          requestAccountDeletion({
            confirmEmail: typedEmail.trim(),
            confirmPhrase: typedPhrase.trim(),
            immediate: true,
          }),
        (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      );
      if (outcome.kind === "deleted") {
        // Any answer that is not a refusal means that the account is gone (an OpenBot older than 1.2.4 answers 202).
        // Its receipt opens first, then the phone forgets its sign-in, which OpenBot ended with the account: the
        // receipt screen is outside the signed-in screens, so it stays.
        if (outcome.receipt) {
          keepReceipt(outcome.receipt);
          openReceipt(outcome.receipt.id);
          await authClient.signedOutByOpenBot();
          return;
        }
        await authClient.signedOutByOpenBot();
        Alert.alert("Your account is deleted.");
        return;
      }
      // The sign-in ended with the request, as it does once the account is gone, for example after an answer was lost
      // on the way back, or another request finished it: its receipt when one is known.
      if (outcome.kind === "gone") {
        if (outcome.receiptId) openReceipt(outcome.receiptId);
        await authClient.signedOutByOpenBot();
        return;
      }
      // Still finishing after being sent again: the being-deleted page shows what is done and what is still being
      // deleted, from its receipt. Nothing more to type here.
      if (outcome.kind === "finishing") {
        router.back();
        return;
      }
      const { refusal, failure } = outcome;
      // What stops it is read again, and the list takes the form's place.
      if (refusal === "blocked") await standing.refresh();
      setSignInAgain(refusal === "sign-in-again");
      setError(
        deleteAgainSaid(refusal) ??
          (failure instanceof Error
            ? failure.message
            : "Couldn't delete your account. Try again."),
      );
    } finally {
      setBusy("");
    }
  }

  /** What a tap on an organization that stops the deletion does: the way on from it, where the phone has one. */
  function wayOn(blocker: AccountDeletionBlocker) {
    const way = blockerWayOn(blocker);
    if (way === "delete")
      return () =>
        router.push({
          pathname: "/delete-organization",
          params: {
            id: blocker.organizationId,
            name: blocker.organizationName,
          },
        });
    if (way === "leave")
      return () =>
        Alert.alert(
          `Leave ${blocker.organizationName}?`,
          "You stop being a member. What you made there stays there.",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Leave",
              style: "destructive",
              onPress: () => void leave(blocker),
            },
          ],
        );
    return undefined;
  }

  async function leave(blocker: AccountDeletionBlocker) {
    setBusy("leave");
    setError("");
    try {
      await removeOrganizationMember(blocker.organizationId, "me");
      // Gone from the person's own list too, and from what the app works in if it was that one.
      await rereadOrganizations().catch(() => {});
      await standing.refresh();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't leave the organization. Try again.",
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

  const said = error || standing.error;
  return (
    <Screen>
      <Stack.Screen options={{ title: TITLE }} />
      <SheetTitle title={TITLE} />
      <ScrollScreen className="gap-0 px-0 pt-3">
        {said ? (
          <View className="px-4 pb-5">
            <Notice
              message={said}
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
          </View>
        ) : null}
        {!standing.data ? (
          // Whether an organization stops the deletion decides what this sheet is, so it waits to be told.
          standing.error ? null : (
            <View className="items-center py-16">
              <ActivityIndicator color={muted} />
            </View>
          )
        ) : blockers.length > 0 ? (
          <>
            <Text className="px-4 pb-2">
              Before you can delete your account, sort out these organizations.
            </Text>
            {blockers.map((blocker) => {
              const onPress = wayOn(blocker);
              return (
                <ListRow
                  key={blocker.organizationId}
                  leading={<Monogram name={blocker.organizationName} />}
                  title={blocker.organizationName}
                  description={blockerWords(blocker)}
                  chevron={Boolean(onPress)}
                  disabled={Boolean(busy)}
                  onPress={onPress}
                />
              );
            })}
          </>
        ) : (
          <View className="gap-7 px-4">
            <Text>
              Your account is deleted right away. You can't undo this.
            </Text>
            <View className="gap-5">
              <Outcome
                icon={IconTrash}
                tone="danger"
                title="Deleted"
                lines={[
                  "Your conversations, memory, Bots, skills and routines that are only yours.",
                  "Your saved logins, connections, files and computer.",
                ]}
              />
              <Outcome
                icon={IconArchive}
                title="Kept, without your name"
                lines={[
                  "Messages you sent in conversations others are in. They show as from Deleted user.",
                  "Bots others use. They pass to the organization's owner.",
                  "Security log entries, for 180 days.",
                ]}
              />
            </View>
            <View className="gap-4">
              <TextField>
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
              <TextField>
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
            </View>
            <Button
              variant="danger"
              isDisabled={!ready}
              onPress={() => void remove()}
            >
              {busy === "delete" ? "Deleting…" : "Delete account"}
            </Button>
          </View>
        )}
      </ScrollScreen>
    </Screen>
  );
}
