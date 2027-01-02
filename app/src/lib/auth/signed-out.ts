import type { QueryClient } from "@tanstack/react-query";
import { ClientError } from "@/lib/client";
import { type DesktopConnection, desktopKeys } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { renewalRequired } from "./renewal";

/**
 * Whether a refusal is OpenBot's own answer: it names the refusal (a problem's `code`) or says it
 * in OpenBot's words (`error`, or a problem's `detail`). Every refusal OpenBot gives does one or
 * both (api/openapi.yaml: `Problem`).
 *
 * Something in between does neither. A company proxy's or an identity-aware proxy's sign-in page is
 * HTML, or no body at all (oauth2-proxy on an API route); an API gateway's refusal is JSON with
 * only a `message`: AWS API Gateway's default 401 is `{"message":"Unauthorized"}`, Kong's is
 * `{"message":"No API key found in request"}`. JSON alone is not OpenBot's: those are JSON too.
 */
export function openBotsOwnRefusal(error: ClientError): boolean {
  return error.code !== undefined || error.said !== undefined;
}

/**
 * Whether a failed request is OpenBot saying nobody is signed in: a 401 in OpenBot's own answer
 * (`openBotsOwnRefusal`). That, and only that, is what ends a sign-in in this app (the `_authed`
 * gate), stops a read that polls (the wheel, `lib/computers/control.ts`) and sends the tab to sign in.
 *
 * Never anything else, however the request failed. A network that dropped, a request that timed
 * out or was given up on, a server error (5xx), too many requests (429), a captive portal's or a
 * proxy's page (`lib/client.ts` shows the line for those), and a 401 that is not OpenBot's own, an
 * API gateway's JSON included: the person stays signed in, and the app waits for OpenBot
 * (`lib/desktop/connection-lost.ts`). Nor a hosted sign-in that needs renewing (`renewalRequired`),
 * which is renewed without a word.
 *
 * FOUND (2 Jan 2027): "OpenBot's own" was any JSON body, so a gateway's `{"message":"Unauthorized"}`
 * in front of OpenBot signed the person out of the tab and stopped its reads for good.
 */
export function refusedAsSignedOut(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    error.status === 401 &&
    openBotsOwnRefusal(error) &&
    !renewalRequired(error)
  );
}

/**
 * Whether a refusal is OpenBot's 403 for a sign-in that lacks a scope it now needs
 * (`insufficient_scope`, RFC 6750): in `WWW-Authenticate`, or as the answer's own code or `error`.
 * Only OpenBot's own answer (`openBotsOwnRefusal`), as for a 401: a gateway's JWT authorizer says
 * `insufficient_scope` in `WWW-Authenticate` too, about a token that isn't OpenBot's.
 */
export function refusedForScope(error: unknown): boolean {
  if (
    !(error instanceof ClientError) ||
    error.status !== 403 ||
    !openBotsOwnRefusal(error)
  )
    return false;
  const named = [error.code, error.body?.error, error.authenticate].filter(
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
