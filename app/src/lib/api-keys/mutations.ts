import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  createApiKey,
  deleteApiKey,
} from "@/lib/api/generated/api-keys/api-keys";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import { type ApiKey, type ApiKeyList, apiKeyKeys } from "./queries";

const CREATE_FALLBACK = "Couldn't create the API key. Try again.";
const REVOKE_FALLBACK = "Couldn't revoke the API key. Try again.";

/** What a person gives to make a key: what it is for. */
export type ApiKeyInput = { name: string };

/** A key just made. `key` is the key itself, which the API answers this once and never again. */
export type NewApiKey = { apiKey: ApiKey; key: string };

/** The API's code for "no such key". */
export const API_KEY_NOT_FOUND = "API_KEY_NOT_FOUND";

/**
 * Whether a refusal says the key is already gone: the API's own 404, `API_KEY_NOT_FOUND`. Revoked in
 * another tab, which is what the person asked for, so it is success. Any other 404 (a proxy, a
 * missing route) says nothing about the key and is a failure: the key may still work.
 */
export function alreadyRevoked(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    error.status === 404 &&
    error.code === API_KEY_NOT_FOUND
  );
}

/** Read the keys again behind the screen: the write is done when the server answers. */
function refreshApiKeys(queryClient: QueryClient) {
  inBackground(queryClient.invalidateQueries({ queryKey: apiKeyKeys.all }));
}

/** The person's keys, changed by `change`, where the list is one the screen draws. */
function withKeys(
  queryClient: QueryClient,
  change: (apiKeys: ApiKey[]) => ApiKey[],
) {
  queryClient.setQueryData<ApiKeyList>(apiKeyKeys.list(), (list) =>
    list?.state === "ready" ? { ...list, apiKeys: change(list.apiKeys) } : list,
  );
}

export function createApiKeyMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: ApiKeyInput): Promise<NewApiKey> =>
      createApiKey(
        organizationId(),
        "me",
        input,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: CREATE_FALLBACK },
      ),
    // The key itself is handed to whoever asked and kept nowhere: it can't be read again, so a
    // copy left in the mutation cache would be the one place it outlived the dialog that showed it.
    gcTime: 0,
    // Listed, newest first, from the server's answer: its record only, never the key itself.
    onSuccess: ({ apiKey }) => {
      withKeys(queryClient, (apiKeys) => [
        apiKey,
        ...apiKeys.filter((each) => each.id !== apiKey.id),
      ]);
      refreshApiKeys(queryClient);
    },
  });
}

export function revokeApiKeyMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (apiKeyId: string): Promise<void> => {
      try {
        await deleteApiKey(
          organizationId(),
          "me",
          apiKeyId,
          { "Idempotency-Key": idempotencyKey() },
          { fallback: REVOKE_FALLBACK },
        );
      } catch (error) {
        if (alreadyRevoked(error)) return;
        throw error;
      }
    },
    // Out of the list once the server has revoked it: until then it still works, and says "Revoking…".
    onSuccess: (_answer, apiKeyId) =>
      withKeys(queryClient, (apiKeys) =>
        apiKeys.filter((each) => each.id !== apiKeyId),
      ),
    onSettled: () => refreshApiKeys(queryClient),
  });
}
