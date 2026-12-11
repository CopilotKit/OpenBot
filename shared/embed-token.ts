/**
 * The token a host application signs to say who is signed in to OpenBot inside it.
 *
 * One checker, read by the server that admits the person and by the command-line tool a host's
 * engineers run while wiring it up. Those two have to agree on every refusal about the token itself,
 * so the rules live here once. A token that passes the tool can still be turned away at sign-in:
 * the server additionally accepts each `jti` only once and applies its allowed email domains,
 * revocations and organization rules.
 *
 * The unverified header and payload are inspected first and EVERY problem found is reported
 * together, so a host fixing a wrong `aud` is told about the expired `exp` in the same answer
 * instead of on the next attempt. Only once those all pass is the signature checked, and a
 * signature failure is reported alone: nothing in a payload that fails its signature is evidence
 * of anything.
 *
 * Only `jose` is imported. Nothing here reaches the server or a database.
 */

import {
  createRemoteJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  errors,
  type JWTPayload,
  type JWTVerifyGetKey,
  jwtVerify,
  type ProtectedHeaderParameters,
} from "jose";

/**
 * The keys a host publishes at `url`, fetched and cached. Use this, not `createRemoteJWKSet` from
 * another package: the refusals below are told apart with `instanceof` on this copy of `jose`'s
 * errors, so the keys function and the verifier must come from the same copy.
 */
export function remoteEmbedKeys(
  url: URL,
  options: { cooldownDuration?: number; timeoutDuration?: number } = {},
): JWTVerifyGetKey {
  return createRemoteJWKSet(url, options);
}

export const EMBED_ALGORITHMS = ["ES256", "RS256", "EdDSA"] as const;

/** How far apart the host's clock and ours may be before `exp` counts against a token. */
export const EMBED_CLOCK_SKEW_SECONDS = 60;

/**
 * The longest a token may live, `exp - iat`. A sign-in token is exchanged within seconds of being
 * signed; one that lives longer is one that is worth stealing.
 */
export const EMBED_MAX_LIFETIME_SECONDS = 300;

/**
 * The JWT header `typ` of a token that starts a web session (RFC 8725 §3.11, explicit typing). A
 * token sent as `Authorization: Bearer` must not carry it: a bearer token lives five minutes, a
 * session far longer, so a leaked bearer token must never be traded for a session.
 */
export const EMBED_SESSION_TOKEN_TYPE = "openbot-embed-session+jwt";

/**
 * What a token is being checked for: starting a web session (`session`, which requires
 * {@link EMBED_SESSION_TOKEN_TYPE}), or one API call (`bearer`, which refuses it).
 */
export type EmbedTokenUse = "session" | "bearer";

export type EmbedTokenSettings = {
  /** Required, so every caller says which kind of token it expects. */
  use: EmbedTokenUse;
  issuer: string;
  audience: string;
  keys: JWTVerifyGetKey;
  /** Which payload claims carry each field. Defaults: `email`, `name`, `org`, `role`. */
  claims?: { email?: string; name?: string; org?: string; role?: string };
  now?: () => Date;
};

export type EmbedClaims = {
  issuer: string;
  subject: string;
  email: string;
  name: string;
  organization: { id: string; name: string } | null;
  role: "admin" | "member";
  jti: string;
  expiresAt: Date;
};

export type EmbedRefusalCode =
  | "EMBED_INVALID"
  | "EMBED_EXPIRED"
  | "EMBED_WRONG_ISSUER"
  | "EMBED_WRONG_AUDIENCE"
  | "EMBED_UNKNOWN_KEY"
  | "EMBED_TOO_LONG"
  | "EMBED_KEYS_UNAVAILABLE"
  | "EMBED_BAD_ALGORITHM"
  | "EMBED_MISSING_CLAIM";

export type EmbedProblem = { code: EmbedRefusalCode; message: string };

export class EmbedRefused extends Error {
  readonly problems: EmbedProblem[];
  /** The first problem's code. */
  readonly code: EmbedRefusalCode;

  constructor(problems: EmbedProblem[]) {
    const [first] = problems;
    if (!first) throw new Error("EmbedRefused needs at least one problem");
    super(problems.map((problem) => problem.message).join("; "));
    this.name = "EmbedRefused";
    this.problems = problems;
    this.code = first.code;
  }
}

const refuse = (code: EmbedRefusalCode, message: string): EmbedRefused =>
  new EmbedRefused([{ code, message }]);

const quoted = (value: unknown): string => JSON.stringify(value) ?? "undefined";

/** True when the token's unverified `iss` is `issuer`. No signature check and no network. */
export function claimsIssuer(token: string, issuer: string): boolean {
  try {
    return decodeJwt(token).iss === issuer;
  } catch {
    return false;
  }
}

export async function verifyEmbedToken(
  token: string,
  settings: EmbedTokenSettings,
): Promise<EmbedClaims> {
  let header: ProtectedHeaderParameters;
  let unverified: JWTPayload;
  try {
    header = decodeProtectedHeader(token);
    unverified = decodeJwt(token);
  } catch (error) {
    throw refuse(
      "EMBED_INVALID",
      `not a signed JWT: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const currentDate = settings.now?.() ?? new Date();
  const problems = precheck(header, unverified, settings, currentDate);
  if (problems.length > 0) throw new EmbedRefused(problems);

  const payload = await verifySignature(token, settings, currentDate);
  return toClaims(payload, settings);
}

/**
 * Whether a header `typ` names {@link EMBED_SESSION_TOKEN_TYPE}. A media type is compared without
 * regard to case, and may be written with or without its `application/` prefix (RFC 7515 §4.1.9).
 */
function isSessionType(typ: unknown): boolean {
  if (typeof typ !== "string") return false;
  const lower = typ.toLowerCase();
  return (
    lower === EMBED_SESSION_TOKEN_TYPE ||
    lower === `application/${EMBED_SESSION_TOKEN_TYPE}`
  );
}

function precheck(
  header: ProtectedHeaderParameters,
  payload: JWTPayload,
  settings: EmbedTokenSettings,
  currentDate: Date,
): EmbedProblem[] {
  const problems: EmbedProblem[] = [];
  const emailClaim = settings.claims?.email ?? "email";

  if (!(EMBED_ALGORITHMS as readonly unknown[]).includes(header.alg)) {
    problems.push({
      code: "EMBED_BAD_ALGORITHM",
      message: `alg is ${quoted(header.alg)}, expected one of ${EMBED_ALGORITHMS.join(", ")}`,
    });
  }
  const sessionTyped = isSessionType(header.typ);
  if (settings.use === "session" && !sessionTyped) {
    problems.push({
      code: "EMBED_INVALID",
      message:
        header.typ === undefined
          ? `the header has no typ: a token that starts a session must have typ ${quoted(EMBED_SESSION_TOKEN_TYPE)}`
          : `typ is ${quoted(header.typ)}: this token is for API calls, not for starting a session (expected ${quoted(EMBED_SESSION_TOKEN_TYPE)})`,
    });
  }
  if (settings.use === "bearer" && sessionTyped) {
    problems.push({
      code: "EMBED_INVALID",
      message: `typ is ${quoted(header.typ)}: this token only starts a session and can't be used as a bearer token`,
    });
  }
  if (typeof header.kid !== "string" || header.kid === "") {
    problems.push({
      code: "EMBED_UNKNOWN_KEY",
      message:
        "the header has no kid, so there is no way to tell which key signed it",
    });
  }

  if (payload.iss !== settings.issuer) {
    problems.push({
      code: "EMBED_WRONG_ISSUER",
      message:
        payload.iss === undefined
          ? `iss is missing, expected ${quoted(settings.issuer)}`
          : `iss is ${quoted(payload.iss)}, expected ${quoted(settings.issuer)}`,
    });
  }

  const audiences =
    payload.aud === undefined
      ? []
      : Array.isArray(payload.aud)
        ? payload.aud
        : [payload.aud];
  if (!audiences.includes(settings.audience)) {
    problems.push({
      code: "EMBED_WRONG_AUDIENCE",
      message:
        payload.aud === undefined
          ? `aud is missing, expected ${quoted(settings.audience)}`
          : `aud is ${quoted(payload.aud)}, expected ${quoted(settings.audience)}`,
    });
  }

  for (const claim of ["sub", "exp", "iat", "jti", emailClaim]) {
    const value = (payload as Record<string, unknown>)[claim];
    if (value === undefined || value === null || value === "") {
      problems.push({
        code: "EMBED_MISSING_CLAIM",
        message: `the ${claim} claim is missing`,
      });
    }
  }

  if (
    payload.jti !== undefined &&
    payload.jti !== null &&
    typeof payload.jti !== "string"
  ) {
    problems.push({
      code: "EMBED_INVALID",
      message: `jti is ${quoted(payload.jti)}, expected a string`,
    });
  }

  const nowSeconds = Math.floor(currentDate.getTime() / 1000);
  const { exp, iat } = payload;
  if (exp !== undefined && typeof exp !== "number") {
    problems.push({
      code: "EMBED_INVALID",
      message: `exp is ${quoted(exp)}, expected a number of seconds`,
    });
  }
  if (iat !== undefined && typeof iat !== "number") {
    problems.push({
      code: "EMBED_INVALID",
      message: `iat is ${quoted(iat)}, expected a number of seconds`,
    });
  }
  if (typeof exp === "number" && exp <= nowSeconds - EMBED_CLOCK_SKEW_SECONDS) {
    problems.push({
      code: "EMBED_EXPIRED",
      message: `exp is ${exp}, ${nowSeconds - exp} s ago, more than the ${EMBED_CLOCK_SKEW_SECONDS} s allowed for clock skew`,
    });
  }
  if (typeof iat === "number" && iat > nowSeconds + EMBED_CLOCK_SKEW_SECONDS) {
    problems.push({
      code: "EMBED_INVALID",
      message: `iat is ${iat}, ${iat - nowSeconds} s in the future, more than the ${EMBED_CLOCK_SKEW_SECONDS} s allowed for clock skew`,
    });
  }
  if (
    typeof exp === "number" &&
    typeof iat === "number" &&
    exp - iat > EMBED_MAX_LIFETIME_SECONDS
  ) {
    problems.push({
      code: "EMBED_TOO_LONG",
      message: `the token lives ${exp - iat} s (exp - iat), longer than the ${EMBED_MAX_LIFETIME_SECONDS} s allowed`,
    });
  }

  return problems;
}

/** Tags an error thrown while fetching or choosing a key, as opposed to one about the token. */
class KeyLookupFailed extends Error {
  constructor(readonly reason: unknown) {
    super("key lookup failed");
  }
}

async function verifySignature(
  token: string,
  settings: EmbedTokenSettings,
  currentDate: Date,
): Promise<JWTPayload> {
  const keys: JWTVerifyGetKey = async (header, input) => {
    try {
      return await settings.keys(header, input);
    } catch (error) {
      throw new KeyLookupFailed(error);
    }
  };
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer: settings.issuer,
      audience: settings.audience,
      algorithms: [...EMBED_ALGORITHMS],
      clockTolerance: EMBED_CLOCK_SKEW_SECONDS,
      requiredClaims: ["exp", "sub", "iat", "jti"],
      currentDate,
    });
    return payload;
  } catch (error) {
    throw refusalFor(error);
  }
}

function refusalFor(error: unknown): EmbedRefused {
  if (error instanceof KeyLookupFailed) {
    const reason = error.reason;
    if (reason instanceof errors.JWKSNoMatchingKey) {
      return refuse(
        "EMBED_UNKNOWN_KEY",
        "no key in the issuer's JWKS matches the token's kid and alg, even after refetching it",
      );
    }
    if (reason instanceof errors.JWKSMultipleMatchingKeys) {
      return refuse(
        "EMBED_UNKNOWN_KEY",
        "more than one key in the issuer's JWKS matches the token's kid and alg",
      );
    }
    if (reason instanceof errors.JWKSTimeout) {
      return refuse(
        "EMBED_KEYS_UNAVAILABLE",
        "the issuer's JWKS did not answer in time",
      );
    }
    return refuse(
      "EMBED_KEYS_UNAVAILABLE",
      `the issuer's JWKS could not be fetched: ${reason instanceof Error ? reason.message : String(reason)}`,
    );
  }
  if (error instanceof errors.JWSSignatureVerificationFailed) {
    return refuse("EMBED_INVALID", "the signature does not match the token");
  }
  if (error instanceof errors.JOSEAlgNotAllowed) {
    return refuse("EMBED_BAD_ALGORITHM", error.message);
  }
  if (error instanceof errors.JWTExpired) {
    return refuse("EMBED_EXPIRED", error.message);
  }
  if (error instanceof errors.JWTClaimValidationFailed) {
    if (error.reason === "missing") {
      return refuse(
        "EMBED_MISSING_CLAIM",
        `the ${error.claim} claim is missing`,
      );
    }
    if (error.claim === "iss") {
      return refuse("EMBED_WRONG_ISSUER", error.message);
    }
    if (error.claim === "aud") {
      return refuse("EMBED_WRONG_AUDIENCE", error.message);
    }
    return refuse("EMBED_INVALID", error.message);
  }
  return refuse(
    "EMBED_INVALID",
    error instanceof Error ? error.message : String(error),
  );
}

function toClaims(
  payload: JWTPayload,
  settings: EmbedTokenSettings,
): EmbedClaims {
  const names = settings.claims ?? {};
  const fields = payload as Record<string, unknown>;
  const email = fields[names.email ?? "email"];
  if (typeof email !== "string" || !isEmailShaped(email.trim())) {
    throw refuse(
      "EMBED_MISSING_CLAIM",
      `the ${names.email ?? "email"} claim is not an email address`,
    );
  }
  const normalisedEmail = email.trim().toLowerCase();
  const name = fields[names.name ?? "name"];
  const role = fields[names.role ?? "role"];
  // Pre-checks and `requiredClaims` have already made these present; the types do not know it.
  const subject = String(payload.sub);
  const exp = Number(payload.exp);
  const jti = String(payload.jti);

  return {
    issuer: settings.issuer,
    subject,
    email: normalisedEmail,
    name:
      typeof name === "string" && name.trim() !== ""
        ? name.trim()
        : normalisedEmail,
    organization: organizationOf(fields[names.org ?? "org"]),
    role: role === "admin" ? "admin" : "member",
    jti,
    expiresAt: new Date(exp * 1000),
  };
}

function organizationOf(value: unknown): EmbedClaims["organization"] {
  if (typeof value !== "object" || value === null) return null;
  const { id, name } = value as Record<string, unknown>;
  if (typeof id !== "string" || typeof name !== "string") return null;
  if (id.trim() === "") return null;
  return { id, name };
}

/** One `@` between a non-empty local part and a non-empty domain, and no whitespace. */
function isEmailShaped(value: string): boolean {
  return /^[^\s@]+@[^\s@]+$/.test(value);
}

/** Internals exported for tests only; nothing outside the test file reads this. */
export const __embedTokenInternals = { refusalFor, KeyLookupFailed };
