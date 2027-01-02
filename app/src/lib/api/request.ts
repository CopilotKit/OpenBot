/**
 * How the generated API client reaches the server: Orval's mutator for app/src/lib/api/generated.
 *
 * Every operation in api/openapi.yaml calls this with the address, method, headers and serialised
 * body the spec gives it. It sends them through `clientRequest` in lib/client.ts, so a generated call
 * carries the session the way every other request in the app does, and a refusal reaches a screen as
 * the same `ClientError` with the server's own sentence, or the `fallback` the caller named.
 */
import { ClientError, clientRequest, type UploadProgress } from "@/lib/client";
import { askedIn } from "@/lib/request-lanes";

/** What a caller of a generated function may add to the request it makes. */
export type ApiRequestOptions = RequestInit & {
  /**
   * What a person reads when the server sent no message of its own. Name the entity in it, as
   * `client`'s fallback does.
   */
  fallback?: string;
  /**
   * The response a success arrived in, before its body is read: for an operation whose answer says
   * something in a header the generated function does not return, such as how much of the audit
   * trail an export holds.
   */
  onResponse?: (response: Response) => void;
  /**
   * The answer the caller already holds, with the ETag it came with: sent as If-None-Match, and a 304
   * (the page unchanged) is answered with it, so an unchanged page costs no body. See
   * `revalidated` in lib/api/revalidated.ts.
   */
  kept?: { etag: string; body: unknown };
  /**
   * `false` for a best-effort write that a refusal must leave as it is: a hosted sign-in needing
   * renewal (401 `HOSTED_SIGN_IN_RENEWAL_REQUIRED`) starts no renewal, and the write is not kept to be
   * sent again. The window's report of a Desktop installation (lib/auth/window-session.ts).
   */
  renew?: false;
  /**
   * Told how many bytes of the body have gone out, as they go: a file's part on a slow connection,
   * whose tile shows how far it has got. The request is then sent with XMLHttpRequest, the one way a
   * browser reports an upload's progress (`sendFollowingUpload` in lib/client.ts).
   */
  onUploadProgress?: UploadProgress;
  /**
   * `true` for a report nobody waits on: telemetry, an app error, a count of something seen. It goes
   * as a report does everywhere ({@link sendReport}): after what the screen shows, with keepalive, once,
   * and given up {@link REPORT_TIME_LIMIT_MS} after it is sent.
   */
  report?: true;
};

/**
 * How long a report may go unanswered once sent before it is given up, and its place in flight freed.
 *
 * SEEN IN REAL USE (2 Jan 2027): reloading a job's conversation with its Computer open, the
 * "answer viewed" report got no answer for 60 seconds. It held one of the page's four places
 * (`REQUESTS_AT_ONCE`) all that time: the screen's reads went three at a time, the conversation list
 * took 8 seconds, and the page never went quiet.
 *
 * WHY 10 SECONDS. Analytics SDKs bound every send (read 2 Jan 2027): posthog-js-lite gives up after
 * 10 s by default, Segment's analytics-next after 5 s. A report answers in well under a second; 10 s
 * keeps one that is merely slow and never keeps one that is stuck.
 */
export const REPORT_TIME_LIMIT_MS = 10_000;

/**
 * The answers the spec declares that are not JSON, read as text: the audit trail's CSV export, and a
 * page artifact's model answer, streamed as server-sent events (askArtifactPageModel), which its
 * caller reads as it arrives through `onResponse` (lib/artifacts/page-permissions/page-model.ts), and
 * a run's trace as a readable transcript (exportBotRunTrace, text/plain). Any other success that is
 * not JSON is still a failed request.
 */
const TEXT_ANSWERS = ["text/csv", "text/event-stream", "text/plain"];

/**
 * The organization a request is addressed to: the one the person is working in
 * (lib/organizations/current.ts). Called where the request is made, never kept, so a request made
 * after a switch goes to the organization the person switched to.
 */
export { organizationId } from "@/lib/organizations/current";

/**
 * The organization every install has. What the deployment itself offers (how people sign in, what it
 * can do) is asked of it, because that is asked before anybody has signed in, when the organization
 * a person works in is not known yet.
 */
export const DEPLOYMENT_ORGANIZATION = "default";

/**
 * A key for one write, so a retry of the same write is recognised as the same one.
 *
 * Not `crypto.randomUUID()`: that exists only in a secure context, and a self-hosted OpenBot opened
 * at a plain-HTTP address on a network is not one, where every write would throw before it was sent.
 * `getRandomValues` is available everywhere.
 */
export function idempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/**
 * The key for one intended write, the same every time it is asked for with the same parts: the same
 * file imported, the same Bot picked for the same conversation, Sync now pressed on the sync as it
 * was shown. Every press of it, from any tab, then carries one key, and the server makes the write
 * once and answers every press with the first answer (Stripe's and the IETF Idempotency-Key draft's
 * rule: one key per intended operation, kept across its retries).
 *
 * The server keys a write by who sent it, the organization and the operation as well, so parts only
 * need to tell one write of a person's from another of theirs. Never a secret among them: the key is
 * kept as it is sent.
 *
 * A 128-bit FNV-1a of the parts, not SHA-256: `crypto.subtle` exists only in a secure context, as
 * `idempotencyKey` says, and this needs no more than to keep a person's writes apart.
 */
export function idempotencyKeyFor(...parts: (string | number)[]): string {
  const text = parts.map(String).join("\u001f");
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  let low = 0xcbf29ce484222325n;
  let high = 0x84222325cbf29ce4n;
  for (let index = 0; index < text.length; index += 1) {
    const code = BigInt(text.charCodeAt(index));
    low = ((low ^ code) * prime) & mask;
    high = ((high ^ (code + 0x9en)) * prime) & mask;
  }
  return `${high.toString(16).padStart(16, "0")}${low.toString(16).padStart(16, "0")}`;
}

/** How long to go on asking while the first press of a write is still being made. */
const IN_PROGRESS_FOR_MS = 60_000;

/** Waits, unless the request is given up first. */
function waitFor(ms: number, signal: AbortSignal | null | undefined) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/**
 * Sends a request, and while the server says the same write (its Idempotency-Key) is still being
 * made by an earlier press (409 `IDEMPOTENCY_IN_PROGRESS`), asks again with the same key after the
 * `Retry-After` it gave, so this press gets the first press's answer, as the IETF draft has a client
 * do and as Stripe tells its clients to (docs.stripe.com/api/idempotent_requests: a 409 for a key
 * still in flight means wait and retry with the same key). Any other answer is the answer.
 *
 * JITTERED. Seen on staging, 1 Jan 2027: one write reached the server twice with one key 15 ms apart
 * (the app's opening report; the page sent it once), and the second was answered 409 while the first
 * was made. Copies that arrive together are retried apart: never sooner than the server asked, and up
 * to half as long again, so they never come back in step.
 */
async function sendOnce(
  url: string,
  init: RequestInit,
  fallback: string | undefined,
  renew: false | undefined,
  onUploadProgress: UploadProgress | undefined,
): Promise<Response> {
  const keyed = new Headers(init.headers).has("Idempotency-Key");
  const until = Date.now() + IN_PROGRESS_FOR_MS;
  for (;;) {
    try {
      return await clientRequest(url, init, fallback, renew, onUploadProgress);
    } catch (error) {
      if (
        !keyed ||
        !(error instanceof ClientError) ||
        error.code !== "IDEMPOTENCY_IN_PROGRESS" ||
        Date.now() >= until
      )
        throw error;
      const wait = Math.min(Math.max(error.retryAfterMs ?? 1000, 250), 5000);
      await waitFor(wait + Math.random() * (wait / 2), init.signal);
    }
  }
}

/**
 * A report nobody waits on, sent the way analytics SDKs send theirs (PostHog, Segment, Amplitude;
 * developer.chrome.com's "batch analytics events" and "deprioritize background fetches", read 2 Jan
 * 2027):
 * - after what the screen shows, in the `later` lane, and to the browser as `priority: "low"`
 *   (lib/request-lanes.ts);
 * - with keepalive, so it still leaves as the page goes;
 * - once: no renewal of a hosted sign-in, and not asked again while the server says the same write is
 *   in progress, which {@link sendOnce} would do for up to a minute;
 * - given up {@link REPORT_TIME_LIMIT_MS} after it is sent, so one that gets no answer frees its place.
 * Every generated report operation is sent only this way (app/tests/report-requests.test.ts).
 */
function sendReport(
  url: string,
  init: RequestInit,
  fallback: string | undefined,
): Promise<Response> {
  return askedIn("later", () =>
    clientRequest(
      url,
      { ...init, keepalive: true },
      fallback,
      false,
      undefined,
      REPORT_TIME_LIMIT_MS,
    ),
  );
}

export async function apiRequest<T>(
  url: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const {
    fallback,
    onResponse,
    kept,
    renew,
    onUploadProgress,
    report,
    ...init
  } = options;
  if (kept) {
    const headers = new Headers(init.headers);
    headers.set("If-None-Match", kept.etag);
    init.headers = headers;
  }
  const response = report
    ? await sendReport(url, init, fallback)
    : await sendOnce(url, init, fallback, renew, onUploadProgress);
  onResponse?.(response);
  if (response.status === 304 && kept) return kept.body as T;
  if (response.status === 204) return undefined as T;
  const type = response.headers.get("content-type") ?? "";
  if (TEXT_ANSWERS.some((answer) => type.startsWith(answer))) {
    return (await response.text()) as T;
  }
  // A success that is not JSON is a failed request, as `client` treats it.
  const body = (await response.json().catch(() => null)) as unknown;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error(fallback ?? "That request failed.");
  }
  return body as T;
}
