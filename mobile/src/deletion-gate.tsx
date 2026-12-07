/**
 * What a person sees while their account is being deleted. For example:
 *
 * - They confirmed a deletion, and it stopped partway. OpenBot finishes it on its own.
 * - An OpenBot older than 1.2.4 scheduled the deletion.
 *
 * They see nothing else, because OpenBot answers nothing else for them until the deletion is done. It refuses every
 * other request as ACCOUNT_PENDING_DELETION, so no screen behind this page can load.
 *
 * Finish deleting opens Delete account (app/delete-account.tsx). There they confirm again, and the app sends the
 * deletion request again. Sign out is always there.
 *
 * With the deletion's receipt (the id getAccountDeletion or the last refusal gave), the page shows what is done and
 * what is still being deleted, per system (./deletion-receipt.tsx). It is read again when the app comes back to the
 * front, on a pull, and each time the Delete account sheet closes, never on a timer (docs/app-guidelines.md). Once the
 * account is gone, the receipt screen (app/deletion-receipt.tsx) takes over and the phone forgets the sign-in, which
 * went with the account.
 *
 * The app reads where the deletion stands (getAccountDeletion) once for each sign-in, and again each time the Delete
 * account sheet closes, because a deletion sent from it can stop partway. An OpenBot from before account deletion
 * has nothing at that address, so the app goes on as it always did.
 */
import { router, usePathname } from "expo-router";
import { Button } from "heroui-native/button";
import { useCallback, useEffect, useState } from "react";
import { AppState, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  beingDeleted,
  receiptFinished,
  rememberedReceiptId,
} from "./account-deletion";
import type { AccountDeletionReceipt } from "./api/generated/model";
import {
  getAccountDeletion,
  getAccountDeletionReceipt,
} from "./api/generated/people/people";
import { authClient } from "./auth";
import { Notice, Refresh, Text } from "./components";
import { ReceiptSections, receiptHeading } from "./deletion-receipt";
import { usePull } from "./use-pull";

export type DeletionGateState = {
  /** Whether the account is being deleted. Nothing else in the app works then, setting up included. */
  deleting: boolean;
  /** Whether the page is in place of the app: the account is being deleted, and the Delete account sheet isn't open. */
  shown: boolean;
  busy: "" | "sign-out";
  error: string;
  /** What the deletion has done so far, per system, when OpenBot keeps a receipt of it. */
  receipt: AccountDeletionReceipt | undefined;
  /** Read where it stands, and its receipt, again now. */
  refresh: () => Promise<void>;
  finish: () => void;
  signOut: () => void;
};

/** The Delete account sheet (app/delete-account.tsx). */
const DELETE_ACCOUNT = "/delete-account";

function openDeleteAccount() {
  router.push(DELETE_ACCOUNT);
}

export function useDeletionGate(signedIn: boolean) {
  const sheetOpen = usePathname() === DELETE_ACCOUNT;
  const [deleting, setDeleting] = useState(false);
  const [receiptId, setReceiptId] = useState<string | undefined>();
  const [receipt, setReceipt] = useState<AccountDeletionReceipt | undefined>();
  const [busy, setBusy] = useState<"" | "sign-out">("");
  const [error, setError] = useState("");

  const read = useCallback(async () => {
    const standing = await getAccountDeletion().catch(() => undefined);
    // No answer is no deletion: an OpenBot without the address, or one that can't be reached, shows the app. A
    // deletion that finished meanwhile answers 401, and its receipt below says so.
    const id = standing?.receiptId ?? rememberedReceiptId();
    if (standing) setDeleting(beingDeleted(standing.status));
    setReceiptId(id);
    if (!id) return;
    // Read as nobody: the sign-in may have gone with the account.
    const read = await getAccountDeletionReceipt(id, { anonymous: true }).catch(
      () => undefined,
    );
    if (read) setReceipt(read);
  }, []);

  useEffect(() => {
    if (!signedIn) {
      setDeleting(false);
      setReceipt(undefined);
      setReceiptId(undefined);
      setError("");
      return;
    }
    // Read again when the sheet closes. A deletion sent from it can stop partway (ACCOUNT_DELETION_INCOMPLETE).
    if (sheetOpen) return;
    void read();
    // And when the app comes back to the front, where the deletion may have finished meanwhile.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void read();
    });
    return () => subscription.remove();
  }, [signedIn, sheetOpen, read]);

  // Finished while this page was waiting on it: its receipt takes over, and the sign-in, gone with the account, is
  // forgotten.
  const finished =
    deleting && receipt !== undefined && receiptFinished(receipt);
  useEffect(() => {
    if (!finished || !receiptId) return;
    router.push({ pathname: "/deletion-receipt", params: { id: receiptId } });
    void authClient.signedOutByOpenBot();
  }, [finished, receiptId]);

  const signOut = useCallback(() => {
    setBusy("sign-out");
    setError("");
    void authClient
      .signOut()
      .catch((failure) => {
        setError(
          failure instanceof Error
            ? failure.message
            : "Couldn't sign out. Try again.",
        );
      })
      .finally(() => setBusy(""));
  }, []);
  return {
    deleting,
    // The page is a view over the whole app, and on Android that view also covers the Delete account sheet. So the
    // page steps aside while that sheet is open, and comes back when the sheet closes. A finished deletion signs the
    // person out. Then the page stays hidden.
    shown: deleting && !sheetOpen,
    busy,
    error,
    receipt: receiptId && receipt?.id === receiptId ? receipt : undefined,
    refresh: read,
    finish: openDeleteAccount,
    signOut,
  };
}

export function DeletionGate({ gate }: { gate: DeletionGateState }) {
  const pull = usePull(gate.refresh);
  // Over the whole app, headers and bars included: clear of the status bar and the home indicator by itself.
  const insets = useSafeAreaInsets();
  if (!gate.shown) return null;
  const buttons = (
    <View className="mt-2 gap-2">
      <Button
        variant="danger"
        isDisabled={Boolean(gate.busy)}
        onPress={gate.finish}
      >
        Finish deleting
      </Button>
      <Button
        variant="ghost"
        isDisabled={Boolean(gate.busy)}
        onPress={gate.signOut}
      >
        {gate.busy === "sign-out" ? "Signing out…" : "Sign out"}
      </Button>
    </View>
  );
  if (gate.receipt) {
    const heading = receiptHeading(gate.receipt);
    return (
      <View className="absolute inset-0 bg-background" accessibilityViewIsModal>
        <ScrollView
          contentContainerClassName="gap-6 px-4"
          contentContainerStyle={{
            paddingTop: insets.top + 24,
            paddingBottom: insets.bottom + 24,
          }}
          refreshControl={
            <Refresh refreshing={pull.refreshing} onRefresh={pull.onRefresh} />
          }
        >
          <View className="w-full max-w-[640px] gap-3 self-center">
            <Text variant="title">{heading.title}</Text>
            <Text tone="muted">{heading.description}</Text>
            <Notice message={gate.error} />
            {buttons}
          </View>
          <View className="w-full max-w-[640px] self-center">
            <ReceiptSections receipt={gate.receipt} />
          </View>
        </ScrollView>
      </View>
    );
  }
  return (
    <View
      className="absolute inset-0 items-center justify-center bg-background px-6"
      accessibilityViewIsModal
    >
      <View className="w-full max-w-[480px] gap-3">
        <Text variant="title">Your account is being deleted.</Text>
        <Notice message={gate.error} />
        {buttons}
      </View>
    </View>
  );
}
