import type {
  ModelPickerChoice,
  SkinId,
  UserPreferences,
} from "@openbot/shared/user-preferences";
import {
  mutationOptions,
  type QueryClient,
  type QueryKey,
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
import {
  type Drawn,
  drawAnswer,
  drawPress,
  pressTaken,
  takeBackPress,
} from "@/lib/optimistic";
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

/**
 * Every write to this person's preferences starts with this key: they share one read, so a press
 * waiting for its answer is drawn on what another write puts in (`lib/optimistic.ts`).
 */
const preferenceWritesKey = [...settingsKeys.all, "preferences"] as const;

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
    ...preferenceWrite<void>(
      queryClient,
      queryKey,
      [...preferenceWritesKey, "self-host-banner"],
      (preferences) => ({ ...preferences, selfHostBannerDismissed: true }),
    ),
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
    ...preferenceWrite<string>(
      queryClient,
      queryKey,
      [...preferenceWritesKey, "notice"],
      (preferences, notice) => ({
        ...preferences,
        dismissedNotices: (preferences.dismissedNotices ?? []).includes(notice)
          ? preferences.dismissedNotices
          : [...(preferences.dismissedNotices ?? []), notice],
        noticesDue: (preferences.noticesDue ?? []).filter(
          (due) => due !== notice,
        ),
      }),
    ),
  });
}

export function saveUserPreferencesMutationOptions(
  queryClient: QueryClient,
  userId: string | undefined,
) {
  return mutationOptions({
    mutationKey: [...preferenceWritesKey, "save"],
    mutationFn: (
      preferences: Partial<UserPreferences>,
    ): Promise<UserPreferences> => {
      if (!userId) throw new Error("Sign in to save your preferences.");
      return savePreferences(preferences, "Could not save your preferences");
    },
    // A preference pressed elsewhere and still on its way stays drawn on the answer.
    onSuccess: (preferences) =>
      drawAnswer(
        queryClient,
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
      return {
        drawn: drawPress(
          queryClient,
          queryKey,
          (preferences) => ({
            ...(preferences as UserPreferences),
            modelPicker,
          }),
          preferenceWritesKey,
        ),
      };
    },
    onSuccess: (preferences, _modelPicker, kept) =>
      drawAnswer(queryClient, queryKey, preferences, kept),
    // Refused, the choice stays drawn, as it stays in this browser.
    onSettled: (_preferences, _error, _modelPicker, kept) => {
      if (kept?.drawn) pressTaken(kept.drawn);
    },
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
      return {
        previousSkin,
        drawn: drawPress(
          queryClient,
          queryKey,
          (preferences) => ({ ...(preferences as UserPreferences), skin }),
          preferenceWritesKey,
        ),
      };
    },
    onError: (_error, _skin, context) => {
      if (!context) return;
      if (context.drawn) takeBackPress(queryClient, context.drawn);
      setSkin(context.previousSkin);
    },
    onSuccess: (preferences, _skin, kept) =>
      drawAnswer(queryClient, queryKey, preferences, kept),
    onSettled: (_preferences, error, _skin, kept) => {
      if (kept?.drawn && !error) pressTaken(kept.drawn);
    },
  });
}

/**
 * A preference drawn in its new place the moment it is pressed, and taken back with the server's
 * refusal, alone: another preference pressed meanwhile keeps its value. The answer puts in what the
 * server stored, with any press still on its way drawn on it.
 */
function preferenceWrite<Variables>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  mutationKey: QueryKey,
  apply: (
    preferences: UserPreferences,
    variables: Variables,
  ) => UserPreferences,
) {
  return {
    mutationKey,
    onMutate: (variables: Variables) => ({
      drawn: drawPress(
        queryClient,
        queryKey,
        (preferences) => apply(preferences as UserPreferences, variables),
        preferenceWritesKey,
      ),
    }),
    onError: (
      _error: Error,
      _variables: Variables,
      kept: { drawn?: Drawn } | undefined,
    ) => {
      if (kept?.drawn) takeBackPress(queryClient, kept.drawn);
    },
    onSuccess: (
      preferences: UserPreferences,
      _variables: Variables,
      kept: { drawn?: Drawn } | undefined,
    ) => drawAnswer(queryClient, queryKey, preferences, kept),
    onSettled: (
      _preferences: UserPreferences | undefined,
      error: Error | null,
      _variables: Variables,
      kept: { drawn?: Drawn } | undefined,
    ) => {
      if (kept?.drawn && !error) pressTaken(kept.drawn);
    },
  };
}
