import {
  type ModelPickerChoice,
  modelPickerChoice,
} from "@openbot/shared/user-preferences";
import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import {
  savePickerModeMutationKey,
  savePickerModeMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import {
  applyPickerChoice,
  onPickerModeChosen,
  storedPickerChoice,
} from "./picker-mode";

/**
 * Keeps how the model picker offers models on the person's account (lib/models/picker-mode.ts), so
 * the choice follows them to every device and survives a browser or webview that forgets its storage.
 * Mounted once, inside the signed-in boundary.
 *
 * - Each choice the person makes is saved to the account. One made before the account has answered
 *   is held, and saved once it has.
 * - The account's choice is drawn over this browser's copy whenever the preferences load or change,
 *   so choosing All models on one device shows All models on the next. While the person's own save
 *   is out it stands aside, or a read from before the save would put the old mode back for a moment.
 * - An account that has no choice yet (`null`) takes this browser's, where it has one: the choice
 *   people made before the account kept it is not lost.
 * - A server from before (`modelPicker` absent) is never sent it, since it refuses a preference it
 *   doesn't know: the browser's copy is all there is, as before.
 */
export function PickerModeAccountSync() {
  const queryClient = useQueryClient();
  const { userId, data } = useUserPreferences();
  const { mutate } = useMutation(
    savePickerModeMutationOptions(queryClient, userId),
  );
  const saving = useIsMutating({ mutationKey: savePickerModeMutationKey }) > 0;
  const account = data?.modelPicker;
  const loaded = data !== undefined;
  const kept = account !== undefined;

  /** A choice made before the account answered, to save once it has. */
  const pending = useRef<ModelPickerChoice | null>(null);
  const keptRef = useRef<boolean | undefined>(undefined);
  keptRef.current = loaded ? kept : undefined;

  useEffect(
    () =>
      onPickerModeChosen((choice) => {
        if (keptRef.current === undefined) pending.current = choice;
        else if (keptRef.current) mutate(choice);
      }),
    [mutate],
  );

  useEffect(() => {
    if (!loaded) return;
    const waiting = pending.current;
    pending.current = null;
    if (!kept) return;
    if (waiting) {
      mutate(waiting);
      return;
    }
    if (saving) return;
    if (account === null) {
      const local = storedPickerChoice();
      if (local) mutate(local);
      return;
    }
    const choice = modelPickerChoice(account);
    if (choice) applyPickerChoice(choice);
  }, [loaded, kept, account, saving, mutate]);

  return null;
}
