import { ClientError } from "@/lib/client";
import { refusedAccess } from "@/lib/no-access";

/**
 * WHY A READ OF AN ARTIFACT FAILED, as a person is told it.
 *
 * The server answers not found (404) for an artifact that isn't there or that the person may not
 * open: it never says which (artifacts/authorize.ts on the server). So a 404 is the only answer that
 * means the artifact is gone or isn't theirs.
 *
 * A 403 on a read is never about the artifact. It is the sign-in being refused before the artifact is
 * asked about: an app's sign-in from before artifacts had permissions of their own (OpenBot Desktop,
 * the phone app), whose refresh keeps what it was first allowed. Saying "deleted" for that sent a
 * person looking for an artifact that was there all along.
 */

/** What a person reads when their sign-in may not see artifacts. */
export const SIGN_IN_CANT_SEE_ARTIFACTS =
  "This sign-in can't see your artifacts. Sign in again.";

/**
 * Whether the server refused this person the artifact itself (`refusedAccess`), as opposed to the
 * sign-in being refused before the artifact was asked about: the new design's denied state.
 */
export function artifactAccessRefused(error: unknown): boolean {
  return (
    refusedAccess(error) &&
    artifactReadRefused(error) !== SIGN_IN_CANT_SEE_ARTIFACTS
  );
}

/** Whether `error` says the artifact isn't there, or isn't the person's to open. */
export function artifactGone(error: unknown): boolean {
  return error instanceof ClientError && error.status === 404;
}

/**
 * The sentence for a read refused 403, or undefined for anything else. The server's refusal of the
 * sign-in ("This sign-in can't see your artifacts. Sign in again and allow it.") is said in the app's
 * words; any other refusal in the server's own sentence, which says what is wrong.
 */
export function artifactReadRefused(error: unknown): string | undefined {
  if (!(error instanceof ClientError) || error.status !== 403) return undefined;
  if (!error.said || error.said.startsWith("This sign-in can't"))
    return SIGN_IN_CANT_SEE_ARTIFACTS;
  return error.said;
}
