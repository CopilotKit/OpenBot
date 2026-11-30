/**
 * Renewing an embedded session with the host app's assertion.
 *
 * Embedded, the person is signed in to the host app, not to OpenBot. The host vouches for them with
 * an assertion; OpenBot checks it and starts a session cookie. When that session runs out the page
 * asks the host for a fresh assertion and trades it in again, without asking the person anything.
 */
import { apiUrl, embedConfig } from "./config";

/** Where the host's assertion is traded for an OpenBot session. */
export const EMBED_SESSION_PATH = "/api/auth/embed/session";

/** What a refusal says when it has no reason of its own to give. */
export const EMBED_REFUSED_DEFAULT_MESSAGE =
  "Couldn't confirm who you are. Sign in again, then try again.";

/** Why a session could not be started: the API's code and a sentence for the person. */
export type EmbedRefusal = { code: string; message: string };

const UNAVAILABLE: EmbedRefusal = {
  code: "EMBED_UNAVAILABLE",
  message: "Couldn't reach OpenBot. Try again in a moment.",
};

let inFlight: Promise<"ok" | EmbedRefusal> | undefined;

async function renew(): Promise<"ok" | EmbedRefusal> {
  const noAssertion: EmbedRefusal = {
    code: "EMBED_HOST_NO_ASSERTION",
    message: EMBED_REFUSED_DEFAULT_MESSAGE,
  };
  const config = embedConfig();
  if (!config) return noAssertion;
  let assertion: string;
  try {
    assertion = await config.getAssertion();
  } catch {
    return noAssertion;
  }
  let response: Response;
  try {
    response = await fetch(apiUrl(EMBED_SESSION_PATH), {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assertion }),
    });
  } catch {
    return UNAVAILABLE;
  }
  if (response.status === 200) return "ok";
  try {
    const body = (await response.json()) as Partial<EmbedRefusal> | null;
    if (typeof body?.code === "string" && typeof body.message === "string")
      return { code: body.code, message: body.message };
  } catch {
    // Not JSON, such as a gateway's error page: it is the same as not being reachable.
  }
  return UNAVAILABLE;
}

/** Start a session from the host's assertion. Callers at the same moment share one attempt. */
export function renewEmbedSession(): Promise<"ok" | EmbedRefusal> {
  inFlight ??= renew().finally(() => {
    inFlight = undefined;
  });
  return inFlight;
}

/** End the OpenBot session. The host's own sign-in is untouched. */
export async function signOutEmbedded(): Promise<void> {
  await fetch(apiUrl("/api/auth/sign-out"), {
    method: "POST",
    credentials: "include",
  });
}
