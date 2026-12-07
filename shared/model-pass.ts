/**
 * A run's pass to OpenBot's model gateway, renewed when it runs out, for the TypeScript engines.
 *
 * The server gives each run a pass of about ten minutes (`openbotModelRoute.token`; for Mastra, the
 * `OpenBot model route` context entry), and may give it the credential that renews it
 * (`"refresh": "obgr_..."`). Found on staging: an unattended job ran past its pass, its next model
 * call got the gateway's 401, and the run ended. The server mints a fresh pass on every step it
 * carries a run through, but inside one step a long call and its retries can outlast it.
 *
 * So the model client's `fetch` is this one. A call the gateway refuses because its pass ran out
 * (a 401 with `x-openbot-pass: expired`, and never any other 401: a provider's own refusal of its
 * key passes through as a 401 without it) gets a fresh pass from the gateway (`POST <gateway
 * root>/pass`, the refresh credential as its bearer) and is sent again once with it, inside the one
 * `fetch`, so the client and the engine's own retries see one call. The fresh pass is the run's
 * from then on, calls that run out together wait on one renewal, and a renewal that fails or a
 * second refusal hands back the gateway's 401 as it came.
 *
 * This is OAuth's own way with an expired token (RFC 6750 §3.1,
 * https://www.rfc-editor.org/rfc/rfc6750.html), and what google-auth does on a 401
 * (https://raw.githubusercontent.com/googleapis/google-auth-library-python/main/google/auth/transport/requests.py)
 * and Claude Code with its OAuth token (https://code.claude.com/docs/en/authentication,
 * https://github.com/anthropics/claude-code/issues/54443): refresh, then retry the call once. The
 * Python harnesses do the same in shared/run_model_key.py.
 *
 * THE ENGINE AUTHENTICATES ITS RENEWAL. A confidential client authenticates when it refreshes a
 * token (RFC 6749 §6 and §10.4, https://www.rfc-editor.org/rfc/rfc6749.html; RFC 9700 §4.14,
 * https://www.rfc-editor.org/rfc/rfc9700.html), so a refresh credential that leaked is no use alone.
 * The engine's own secret is `MANAGED_AGENT_TOKEN`, the token it checks on the server's runs: the
 * renewal, and only the renewal, carries it as `x-openbot-agent-token`. An engine without one does
 * not renew, and the call gets the gateway's 401.
 *
 * No credential is ever logged, nor shown when this is inspected.
 */

/** The gateway's wires are under this path on the server. */
const GATEWAY_PATH = "/api/model-provider/";
/** The header the gateway's 401 carries when the pass it refused ran out, and its value. */
export const PASS_HEADER = "x-openbot-pass";
const PASS_EXPIRED = "expired";
/** How long a renewal may take. */
const RENEW_TIMEOUT_MS = 20_000;
/** The header the engine's own secret goes in, on a renewal only. */
export const ENGINE_HEADER = "x-openbot-agent-token";

type Fetch = typeof fetch;

/** `POST <gateway root>/pass`, the root being the address up to `/api/model-provider`. */
export function passUrl(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const at = parsed.pathname.indexOf(GATEWAY_PATH);
  if (at < 0) return undefined;
  return `${parsed.origin}${parsed.pathname.slice(0, at + GATEWAY_PATH.length - 1)}/pass`;
}

/**
 * A run's pass and the credential that renews it: one object for the whole run. `engine` is the
 * engine's own secret (`MANAGED_AGENT_TOKEN`), which authenticates a renewal: none, no renewal.
 */
export class RunPass {
  #token: string;
  readonly #refresh: string;
  readonly #engine: string;
  #renewing: Promise<string | undefined> | undefined;

  constructor(token: string, refresh = "", engine = "") {
    this.#token = token;
    this.#refresh = refresh.trim();
    this.#engine = engine.trim();
  }

  /** The pass the run's calls carry now. */
  get token(): string {
    return this.#token;
  }

  get renewable(): boolean {
    return this.#refresh.length > 0 && this.#engine.length > 0;
  }

  /**
   * The pass to send a call again with after `failed` ran out: the one another call already renewed
   * it to, or a fresh one from the gateway, asked once for every call that waits. Undefined when
   * there is none.
   */
  renewed(
    failed: string,
    url: string,
    base: Fetch,
  ): Promise<string | undefined> {
    if (this.#token !== failed) return Promise.resolve(this.#token);
    if (!this.renewable) return Promise.resolve(undefined);
    this.#renewing ??= this.#renew(url, base).finally(() => {
      this.#renewing = undefined;
    });
    return this.#renewing;
  }

  async #renew(url: string, base: Fetch): Promise<string | undefined> {
    const target = passUrl(url);
    if (!target) return undefined;
    let answer: Response;
    try {
      answer = await base(target, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.#refresh}`,
          [ENGINE_HEADER]: this.#engine,
        },
        signal: AbortSignal.timeout(RENEW_TIMEOUT_MS),
      });
    } catch (error) {
      // A network error is no renewal: the caller gets the 401 it had.
      console.warn(
        `The model gateway could not be asked to renew this run's pass (${(error as Error)?.name ?? "error"}).`,
      );
      return undefined;
    }
    const body = (await answer.json().catch(() => undefined)) as
      | { token?: unknown }
      | undefined;
    const token =
      answer.status === 200 && typeof body?.token === "string"
        ? body.token.trim()
        : "";
    if (!token) {
      console.warn(
        `The model gateway did not renew this run's pass (HTTP ${answer.status}).`,
      );
      return undefined;
    }
    this.#token = token;
    return token;
  }

  toJSON(): string {
    return "RunPass";
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `RunPass { renewable: ${this.renewable} }`;
  }
}

/** The gateway refused the pass because it ran out, and only that. */
function ranOut(response: Response): boolean {
  return (
    response.status === 401 &&
    (response.headers.get(PASS_HEADER) ?? "").trim().toLowerCase() ===
      PASS_EXPIRED
  );
}

/** A body that can be sent a second time as it was: anything but a stream. */
function replayable(body: unknown): boolean {
  return !(
    typeof ReadableStream !== "undefined" && body instanceof ReadableStream
  );
}

/** `headers` with `key` in place of the key they carry: Anthropic's `x-api-key`, OpenAI's bearer. */
function carrying(headers: Headers, key: string): Headers {
  const next = new Headers(headers);
  const hadApiKey = next.has("x-api-key");
  if (hadApiKey) next.set("x-api-key", key);
  if (next.has("authorization") || !hadApiKey)
    next.set("authorization", `Bearer ${key}`);
  return next;
}

/**
 * A `fetch` that sends each call to the gateway on the run's pass, renews the pass once when the
 * gateway says it ran out, and sends the call again with the fresh one. Anything not on the
 * gateway's path is sent as it is.
 */
export function passFetch(pass: RunPass, base: Fetch = fetch): Fetch {
  const passing = async (
    input: Parameters<Fetch>[0],
    init?: Parameters<Fetch>[1],
  ): Promise<Response> => {
    const url =
      input instanceof Request
        ? input.url
        : input instanceof URL
          ? input.href
          : String(input);
    if (!url.includes(GATEWAY_PATH) || input instanceof Request)
      return base(input, init);
    const headers = new Headers(init?.headers);
    const sent = pass.token;
    const response = await base(input, {
      ...init,
      headers: carrying(headers, sent),
    });
    if (!ranOut(response) || !replayable(init?.body)) return response;
    const fresh = await pass.renewed(sent, url, base);
    if (!fresh) return response;
    await response.body?.cancel().catch(() => undefined);
    return base(input, { ...init, headers: carrying(headers, fresh) });
  };
  return passing as Fetch;
}
