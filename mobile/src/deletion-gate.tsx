/**
 * What a person sees who signs in while their account is scheduled to be deleted: when it goes, and a way to
 * cancel. Nothing else, because OpenBot answers nothing else for them until they cancel (every other request is
 * refused as ACCOUNT_PENDING_DELETION), so no screen behind this could load.
 *
 * Asked once for each sign-in. An OpenBot from before account deletion has nothing at that address, and the app
 * goes on as it always did.
 */
import { Button } from "heroui-native/button";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { deletionDay, deletionScheduled } from "./account-deletion";
import {
  cancelAccountDeletion,
  getAccountDeletion,
} from "./api/generated/people/people";
import { authClient } from "./auth";
import { Notice, Text } from "./components";

export type DeletionGateState = {
  /** When the account goes, once OpenBot has said it is scheduled. Undefined while it isn't. */
  scheduled: { deleteAfter?: string } | undefined;
  busy: "" | "cancel" | "sign-out";
  error: string;
  cancel: () => void;
  signOut: () => void;
};

export function useDeletionGate(signedIn: boolean): DeletionGateState {
  const [scheduled, setScheduled] = useState<{ deleteAfter?: string }>();
  const [busy, setBusy] = useState<"" | "cancel" | "sign-out">("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!signedIn) {
      setScheduled(undefined);
      setError("");
      return;
    }
    let current = true;
    getAccountDeletion()
      .then((standing) => {
        if (!current) return;
        setScheduled(
          deletionScheduled(standing.status)
            ? {
                ...(standing.deleteAfter
                  ? { deleteAfter: standing.deleteAfter }
                  : {}),
              }
            : undefined,
        );
      })
      // No answer is no deletion: an OpenBot without the address, or one that can't be reached, shows the app.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [signedIn]);

  const act = useCallback(
    (name: "cancel" | "sign-out", work: () => Promise<unknown>) => {
      setBusy(name);
      setError("");
      void work()
        .catch((failure) => {
          setError(
            failure instanceof Error
              ? failure.message
              : "Couldn't do that. Try again.",
          );
        })
        .finally(() => setBusy(""));
    },
    [],
  );
  const cancel = useCallback(
    () =>
      act("cancel", async () => {
        await cancelAccountDeletion();
        setScheduled(undefined);
      }),
    [act],
  );
  const signOut = useCallback(
    () => act("sign-out", () => authClient.signOut()),
    [act],
  );
  return { scheduled, busy, error, cancel, signOut };
}

export function DeletionGate({ gate }: { gate: DeletionGateState }) {
  if (!gate.scheduled) return null;
  const day = deletionDay(gate.scheduled.deleteAfter);
  return (
    <View
      className="absolute inset-0 items-center justify-center bg-background px-6"
      accessibilityViewIsModal
    >
      <View className="w-full max-w-[480px] gap-3">
        <Text variant="title">
          {day
            ? `Your account will be deleted on ${day}.`
            : "Your account will be deleted."}
        </Text>
        <Text>Cancel the deletion to use OpenBot again.</Text>
        <Notice message={gate.error} />
        <View className="mt-2 gap-2">
          <Button isDisabled={Boolean(gate.busy)} onPress={gate.cancel}>
            {gate.busy === "cancel" ? "Cancelling…" : "Cancel deletion"}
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
