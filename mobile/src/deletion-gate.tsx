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
 * The app reads where the deletion stands (getAccountDeletion) once for each sign-in, and again each time the Delete
 * account sheet closes, because a deletion sent from it can stop partway. An OpenBot from before account deletion
 * has nothing at that address, so the app goes on as it always did.
 */
import { router, usePathname } from "expo-router";
import { Button } from "heroui-native/button";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { beingDeleted } from "./account-deletion";
import { getAccountDeletion } from "./api/generated/people/people";
import { authClient } from "./auth";
import { Notice, Text } from "./components";

export type DeletionGateState = {
  /** Whether the account is being deleted. Nothing else in the app works then, setting up included. */
  deleting: boolean;
  /** Whether the page is in place of the app: the account is being deleted, and the Delete account sheet isn't open. */
  shown: boolean;
  busy: "" | "sign-out";
  error: string;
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
  const [busy, setBusy] = useState<"" | "sign-out">("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!signedIn) {
      setDeleting(false);
      setError("");
      return;
    }
    // Read again when the sheet closes. A deletion sent from it can stop partway (ACCOUNT_DELETION_INCOMPLETE).
    if (sheetOpen) return;
    let current = true;
    getAccountDeletion()
      .then((standing) => {
        if (current) setDeleting(beingDeleted(standing.status));
      })
      // No answer is no deletion: an OpenBot without the address, or one that can't be reached, shows the app.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [signedIn, sheetOpen]);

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
    finish: openDeleteAccount,
    signOut,
  };
}

export function DeletionGate({ gate }: { gate: DeletionGateState }) {
  if (!gate.shown) return null;
  return (
    <View
      className="absolute inset-0 items-center justify-center bg-background px-6"
      accessibilityViewIsModal
    >
      <View className="w-full max-w-[480px] gap-3">
        <Text variant="title">Your account is being deleted.</Text>
        <Notice message={gate.error} />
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
      </View>
    </View>
  );
}
