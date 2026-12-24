import type { QueryClient } from "@tanstack/react-query";
import { ClientError } from "@/lib/client";
import { type DesktopConnection, desktopKeys } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { renewalRequired } from "./renewal";

/**
 * Whether a failed request is OpenBot saying nobody is signed in: a 401 in OpenBot's own answer,
 * JSON from the API. That, and only that, is what ends a sign-in in this app (the `_authed` gate).
 *
 * Never anything else, however the request failed. A network that dropped, a request that timed
 * out or was given up on, a server error (5xx), too many requests (429), a captive portal's or a
 * proxy's page (`lib/client.ts` shows the line for those), and a 401 that is not OpenBot's JSON:
 * the person stays signed in, and the app waits for OpenBot (`lib/desktop/connection-lost.ts`).
 * Nor a hosted sign-in that needs renewing (`renewalRequired`), which is renewed without a word.
 */
export function refusedAsSignedOut(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    error.status === 401 &&
    error.body !== undefined &&
    !renewalRequired(error)
  );
}

/**
 * Whether a refusal is OpenBot's 403 for a sign-in that lacks a scope it now needs
 * (`insufficient_scope`, RFC 6750): in `WWW-Authenticate`, or as the answer's own code or `error`.
 * Only OpenBot's own JSON answer, as for a 401.
 */
export function refusedForScope(error: unknown): boolean {
  if (
    !(error instanceof ClientError) ||
    error.status !== 403 ||
    error.body === undefined
  )
    return false;
  const named = [error.code, error.body.error, error.authenticate].filter(
    (part): part is string => typeof part === "string",
  );
  return named.some((part) => /\binsufficient_scope\b/i.test(part));
}

/**
 * Whether a refusal means this window's sign-in is refused, for the signed-in gate: OpenBot's own
 * 401 (`refusedAsSignedOut`) anywhere, and inside OpenBot Desktop connected to an OpenBot elsewhere
 * also OpenBot's 403 for a missing scope (`refusedForScope`). There the desktop app holds the
 * sign-in, and signing in again is what gives it the scope, so the gate asks the desktop app
 * (`sign_in_refused`) exactly as for a 401. In a browser that 403 stays a refusal like any other.
 */
export function signInRefused(
  error: unknown,
  queryClient: QueryClient,
): boolean {
  if (refusedAsSignedOut(error)) return true;
  if (!refusedForScope(error) || desktopShell() === null) return false;
  return (
    queryClient.getQueryData<DesktopConnection>(desktopKeys.connection)
      ?.mode === "connected"
  );
}
