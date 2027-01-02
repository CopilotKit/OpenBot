import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type { SavedLoginCounts } from "@/lib/api/generated/model";
import {
  deleteSavedLogin,
  purgeSavedLogins,
} from "@/lib/api/generated/saved-logins/saved-logins";
import {
  backToSignInForm,
  cancelSignIn,
  checkSignIn,
  createSignInRequest,
  finishSignIn,
  getSignInRequest,
  submitSignIn,
  submitSignInCode,
  takeOverSignIn,
  useSavedLogin,
} from "@/lib/api/generated/sign-in-requests/sign-in-requests";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import {
  ME,
  notServedHere,
  passwordKeys,
  type SavedLoginList,
  type SignInRequest,
} from "./queries";

const FALLBACK = "The sign-in could not be completed";
/** What the model is told when the server refused a sign-in request without saying why. */
const NOT_MADE = "The sign-in request could not be made.";

/**
 * Read the sign-ins and the saved logins again, behind the screen. Never waited for: each write
 * here is done when the server answers, and what it answered is already drawn (`show`).
 */
const refresh = (queryClient: QueryClient) =>
  inBackground(queryClient.invalidateQueries({ queryKey: passwordKeys.all }));

/** The request as the answer left it, shown at once rather than at the next poll. */
const show = (queryClient: QueryClient) => (request: SignInRequest) =>
  queryClient.setQueryData(passwordKeys.signIn(request.id), request);

/** Every delete of one saved login, so each row of the Vault can tell its own delete from another's. */
export const deleteSavedLoginMutationKey = [
  ...passwordKeys.logins(),
  "delete",
] as const;

/** What every write carries: a key of its own, and the sentence a person reads if it fails unsaid. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });
const said = { fallback: FALLBACK };

/**
 * The credential goes in the request body and nowhere else: not state, not the cache, not a log.
 *
 * No verification code: one is asked for only after the site has the password, and only if the site
 * then asks (the request is `code_required`). See `submitSignInCodeMutationOptions`.
 */
export type SignInSubmission = {
  username?: string;
  password: string;
  save?: boolean;
};

export function submitSignInMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { id: string; input: SignInSubmission }) =>
      (
        await submitSignIn(
          organizationId(),
          ME,
          variables.id,
          variables.input,
          once(),
          said,
        )
      ).signInRequest,
    onSuccess: show(queryClient),
    onSettled: () => refresh(queryClient),
  });
}

/** The verification code the site sent, once the request is `code_required`. The code and nothing else. */
export function submitSignInCodeMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { id: string; code: string }) =>
      (
        await submitSignInCode(
          organizationId(),
          ME,
          variables.id,
          { code: variables.code },
          once(),
          said,
        )
      ).signInRequest,
    onSuccess: show(queryClient),
    onSettled: () => refresh(queryClient),
  });
}

/**
 * Look at the Bot's page again while the request is `approval_required`: after the person approved
 * the sign-in on their phone, or with `link`, the sign-in link the site emailed, which the server
 * opens in the Bot's browser first. The link goes in the request body and nowhere else. Still
 * waiting answers the request as it was; signed in, or a code asked for now, moves it on.
 */
export function checkSignInMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { id: string; link?: string }) =>
      (
        await checkSignIn(
          organizationId(),
          ME,
          variables.id,
          once(),
          variables.link ? { link: variables.link } : undefined,
          said,
        )
      ).signInRequest,
    onSuccess: show(queryClient),
    onSettled: () => refresh(queryClient),
  });
}

/** Choosing a saved login in the form is the owner's confirmation to use it for this sign-in. */
export function confirmSavedLoginMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { id: string; loginId: string }) =>
      (
        await useSavedLogin(
          organizationId(),
          ME,
          variables.id,
          { savedLoginId: variables.loginId },
          once(),
          said,
        )
      ).signInRequest,
    onSuccess: show(queryClient),
    onSettled: () => refresh(queryClient),
  });
}

export function takeOverSignInMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (id: string) =>
      (await takeOverSignIn(organizationId(), ME, id, once(), said))
        .signInRequest,
    // The request as the server left it, at once; everything else read again behind it.
    onSuccess: (request) => {
      show(queryClient)(request);
      refresh(queryClient);
    },
  });
}

/** Leave a take-over for the private form again, at the step it was taken from. */
export function backToSignInFormMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (id: string) =>
      (await backToSignInForm(organizationId(), ME, id, once(), said))
        .signInRequest,
    // The request as the server left it, at once; everything else read again behind it.
    onSuccess: (request) => {
      show(queryClient)(request);
      refresh(queryClient);
    },
  });
}

export function finishSignInMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (id: string) =>
      (await finishSignIn(organizationId(), ME, id, once(), said))
        .signInRequest,
    // The request as the server left it, at once; everything else read again behind it.
    onSuccess: (request) => {
      show(queryClient)(request);
      refresh(queryClient);
    },
  });
}

export function cancelSignInMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (id: string) =>
      (await cancelSignIn(organizationId(), ME, id, once(), said))
        .signInRequest,
    // The request as the server left it, at once; everything else read again behind it.
    onSuccess: (request) => {
      show(queryClient)(request);
      refresh(queryClient);
    },
  });
}

/**
 * Delete one saved login. The row leaves when the server has deleted it, never before: until then
 * the login can still be offered in a sign-in form, so its row stays, its own delete switched off
 * (`deleteSavedLoginMutationKey`, read per row). The answer is the delete done, so the login comes
 * off the list at once and the list is read again behind the screen, not waited for: the row used
 * to stay a second round trip, for every page of the list to be read again.
 */
export function deleteSavedLoginMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: deleteSavedLoginMutationKey,
    mutationFn: async (loginId: string) => {
      await deleteSavedLogin(organizationId(), ME, loginId, once(), {
        fallback: "Could not delete that password",
      });
    },
    onSuccess: async (_done, loginId) => {
      // A read already on its way would draw the login back.
      await queryClient.cancelQueries({ queryKey: passwordKeys.logins() });
      // Off every list of logins held: the Vault's and each Bot's, wherever it was forgotten from.
      queryClient.setQueriesData<SavedLoginList>(
        { queryKey: passwordKeys.logins() },
        (data) =>
          data && {
            ...data,
            logins: data.logins.filter((login) => login.id !== loginId),
          },
      );
      refresh(queryClient);
    },
  });
}

/**
 * What an admin's purge of the saved logins nobody may use answered: how many it deleted, for each
 * reason, or that this OpenBot doesn't serve the purge.
 */
export type SavedLoginsPurge =
  | { served: true; deleted: SavedLoginCounts }
  | { served: false };

/**
 * An admin deleting, for the whole organization, the saved logins of people the Password manager
 * switch is off for and of people no longer in it. An OpenBot without the operation answers as one,
 * so the screen can say so and stop offering it.
 */
export function purgeSavedLoginsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (): Promise<SavedLoginsPurge> => {
      try {
        const { deleted } = await purgeSavedLogins(organizationId(), once(), {
          fallback: "Couldn't delete the saved logins. Try again.",
        });
        return { served: true, deleted };
      } catch (error) {
        if (notServedHere(error)) return { served: false };
        throw error;
      }
    },
    // The admin's own saved logins may be among them. The screen draws the answer itself.
    onSuccess: () => refresh(queryClient),
  });
}

/**
 * A Bot's turn asking to be signed in, from the open chat. A tool call rather than a cached write,
 * so a plain function: it fails closed and returns the answer.
 */
export async function requestSignIn(
  input: { botId: string; site: string; reason?: string; toolCallId?: string },
  signal?: AbortSignal,
): Promise<
  { ok: true; request: SignInRequest } | { ok: false; reason: string }
> {
  // A refusal is the answer here, in the server's own sentence, which is what the model is told.
  try {
    const { signInRequest } = await createSignInRequest(
      organizationId(),
      ME,
      input,
      once(),
      {
        fallback: NOT_MADE,
        ...(signal ? { signal } : {}),
      },
    );
    return { ok: true, request: signInRequest };
  } catch (error) {
    // Only the server's answer is a refusal. A request that never arrived, or one abandoned with the
    // turn, is the caller's to hear, as it always was.
    if (error instanceof ClientError)
      return { ok: false, reason: error.message };
    if (error instanceof Error && error.message === NOT_MADE)
      return { ok: false, reason: NOT_MADE };
    throw error;
  }
}

/**
 * The request's current state, for the waiting tool call. Null when it cannot be read, and
 * `onFailure` is told why, so the wait before the next read follows the app's one rule for it
 * (lib/failure-wait.ts: never sooner than a 429's Retry-After).
 */
export async function readSignIn(
  id: string,
  signal?: AbortSignal,
  onFailure?: (error: unknown) => void,
): Promise<SignInRequest | null> {
  try {
    return (
      await getSignInRequest(organizationId(), ME, id, {
        ...(signal ? { signal } : {}),
      })
    ).signInRequest;
  } catch (error) {
    onFailure?.(error);
    return null;
  }
}
