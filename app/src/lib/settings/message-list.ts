import type {
  ModelPickerChoice,
  SkinId,
  UserPreferences,
} from "@openbot/shared/user-preferences";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import type { UpdatePreferencesRequest } from "@/lib/api/generated/model";
import {
  getPreferences,
  updatePreferences,
} from "@/lib/api/generated/people/people";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { getSkinId, setSkin } from "@/skins/store";
import { settingsKeys } from "./queries";

export type { MessageListEmphasis } from "@openbot/shared/user-preferences";

/** Change the preferences sent, keep the rest, and answer every one as saved. */
function savePreferences(
  preferences: Partial<UserPreferences>,
  fallback: string,
): Promise<UserPreferences> {
  return updatePreferences(
    organizationId(),
    "me",
    preferences as UpdatePreferencesRequest,
    { "Idempotency-Key": idempotencyKey() },
    { fallback },
  );
}

export function userPreferencesQueryOptions(userId: string | undefined) {
  return queryOptions({
    queryKey: [...settingsKeys.all, "preferences", userId] as const,
    enabled: Boolean(userId),
    queryFn: ({ signal }): Promise<UserPreferences> =>
      getPreferences(organizationId(), "me", {
        signal,
        fallback: "Could not load your preferences",
      }),
  });
}

export function useUserPreferences() {
  const { data: user } = useQuery(currentUserQueryOptions());
  return {
    userId: user?.id,
    ...useQuery(userPreferencesQueryOptions(user?.id)),
  };
}

export function useMessageListEmphasis() {
  return useUserPreferences().data?.messageListEmphasis ?? "thread";
}

/**
 * Close the self-host banner for this person, on every device they sign in from.
 *
 * Patched in onMutate so the bar is gone the moment the button is pressed, and put back if the save
 * fails, because a banner that vanished and then reappeared on the next load would read as ignoring
 * the click. The reply seeds the cache with what the server stored.
 */
export function dismissSelfHostBannerMutationOptions(
  queryClient: QueryClient,
  userId: string | undefined,
) {
  const queryKey = userPreferencesQueryOptions(userId).queryKey;
  return mutationOptions({
    mutationFn: (): Promise<UserPreferences> => {
      if (!userId) throw new Error("Sign in to save your preferences.");
      return savePreferences(
        { selfHostBannerDismissed: true },
        "Could not save your preferences",
      );
    },
    onMutate: () => {
      const previous = queryClient.getQueryData(queryKey);
      if (previous) {
        queryClient.setQueryData(queryKey, {
          ...previous,
          selfHostBannerDismissed: true,
        });
      }
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous)
        queryClient.setQueryData(queryKey, context.previous);
    },
    onSuccess: (preferences) => queryClient.setQueryData(queryKey, preferences),
  });
}

/**
 * Answer a notice for this person (a nudge, `lib/notices.ts`), on every device they sign in from.
 * Either answer is the same answer: never show it again. The server adds the id to the ones already
 * dismissed, so two devices answering two notices at once both stay answered.
 *
 * Patched in onMutate like the self-host banner's, so the card is gone the moment it is pressed,
 * and put back if the save fails. A card that vanished and came back on the next load would read
 * as ignoring the click.
 */
export function dismissNoticeMutationOptions(
  queryClient: QueryClient,
  userId: string | undefined,
) {
  const queryKey = userPreferencesQueryOptions(userId).queryKey;
  return mutationOptions({
    mutationFn: (notice: string): Promise<UserPreferences> => {
      if (!userId) throw new Error("Sign in to save your preferences.");
      return savePreferences(
        { dismissedNotices: [notice] },
        "Could not save your preferences",
      );
    },
    onMutate: (notice) => {
      const previous = queryClient.getQueryData(queryKey);
      if (previous) {
        queryClient.setQueryData(queryKey, {
          ...previous,
          dismissedNotices: [...(previous.dismissedNotices ?? []), notice],
          noticesDue: (previous.noticesDue ?? []).filter(
            (due) => due !== notice,
          ),
        });
      }
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous)
        queryClient.setQueryData(queryKey, context.previous);
    },
    onSuccess: (preferences) => queryClient.setQueryData(queryKey, preferences),
  });
}

export function saveUserPreferencesMutationOptions(
  queryClient: QueryClient,
  userId: string | undefined,
) {
  return mutationOptions({
    mutationFn: (
      preferences: Partial<UserPreferences>,
    ): Promise<UserPreferences> => {
      if (!userId) throw new Error("Sign in to save your preferences.");
      return savePreferences(preferences, "Could not save your preferences");
    },
    onSuccess: (preferences) =>
      queryClient.setQueryData(
        userPreferencesQueryOptions(userId).queryKey,
        preferences,
      ),
  });
}

/** Held while a model picker save is out, so its account sync can tell its own write from a stale read. */
export const savePickerModeMutationKey = [
  ...settingsKeys.all,
  "preferences",
  "modelPicker",
] as const;

/**
 * Keep how the model picker offers models on this person's account, on every device they sign in
 * from. Only against a server that keeps it (one whose preferences answer `modelPicker`): an older
 * one refuses a preference it doesn't know, and there the browser's copy is all there is.
 *
 * The picker has already switched (lib/models/picker-mode.ts), so the cached preferences are patched
 * to match while the save is out, after cancelling a read in flight that would land the old choice.
 * A failed save leaves the choice in this browser, where it was made, and the next read of the
 * account says what it keeps. The reply seeds the cache with what the server stored.
 */
export function savePickerModeMutationOptions(
  queryClient: QueryClient,
  userId: string | undefined,
) {
  const queryKey = userPreferencesQueryOptions(userId).queryKey;
  return mutationOptions({
    mutationKey: savePickerModeMutationKey,
    mutationFn: (modelPicker: ModelPickerChoice): Promise<UserPreferences> => {
      if (!userId) throw new Error("Sign in to save your preferences.");
      return savePreferences(
        { modelPicker },
        "Could not save how the model picker offers models",
      );
    },
    onMutate: async (modelPicker) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData(queryKey);
      if (previous)
        queryClient.setQueryData(queryKey, { ...previous, modelPicker });
    },
    onSuccess: (preferences) => queryClient.setQueryData(queryKey, preferences),
  });
}

/** Held while a skin save is out, so the account sync can tell its own write from a stale read. */
export const saveSkinMutationKey = [
  ...settingsKeys.all,
  "preferences",
  "skin",
] as const;

/**
 * Choose how OpenBot looks for this person, on every device they sign in from.
 *
 * The skin is drawn the moment it is picked, and the cached preferences are patched to match, so
 * `SkinAccountSync` agrees with the picker while the save is out. A read already in flight is
 * cancelled first, or it would land the old skin over the new one. A failed save puts back both the
 * skin and the cache, and the picker says so. The reply seeds the cache with what the server stored.
 */
export function saveSkinMutationOptions(
  queryClient: QueryClient,
  userId: string | undefined,
) {
  const queryKey = userPreferencesQueryOptions(userId).queryKey;
  return mutationOptions({
    mutationKey: saveSkinMutationKey,
    mutationFn: (skin: SkinId): Promise<UserPreferences> => {
      if (!userId) throw new Error("Sign in to save your preferences.");
      return savePreferences({ skin }, "Could not save your skin");
    },
    onMutate: async (skin) => {
      const previousSkin = getSkinId();
      setSkin(skin);
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData(queryKey);
      if (previous) queryClient.setQueryData(queryKey, { ...previous, skin });
      return { previous, previousSkin };
    },
    onError: (_error, _skin, context) => {
      if (!context) return;
      if (context.previous)
        queryClient.setQueryData(queryKey, context.previous);
      setSkin(context.previousSkin);
    },
    onSuccess: (preferences) => queryClient.setQueryData(queryKey, preferences),
  });
}
