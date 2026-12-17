/**
 * THE TICKET THAT LETS A SUPPORT STAFF MEMBER INTO ONE ORGANIZATION OF ONE OPENBOT.
 *
 * Support's console (the management service) signs it; the staff member's browser carries it to the
 * OpenBot it names; that OpenBot checks it here, and lets them in only while one of the
 * organization's admins has support access turned on. The ticket alone opens nothing: it says who
 * is asking and where, and the organization's own admin decides whether anybody gets in.
 *
 * A JSON Web Token (RFC 7519) signed with EdDSA, Ed25519 (RFC 8037), by the management service's
 * command key: the key every managed OpenBot already trusts more than this, since it signs the
 * releases an install upgrades to. No new key and no new secret. The signed bytes can never be
 * mistaken for a command's or a desired state's: those are RFC 8785 JSON, which starts with `{`,
 * while a token's signing input starts with its base64url header. The header's `typ` names this
 * ticket, so no other token signed by the same key is ever read as one.
 *
 * What the OpenBot checks: the signature, by a key it trusts (`kid`, the key's id as
 * `commandKeyId` makes it); `typ`; the issuer; the audience, which must be its own address, so a
 * ticket for one OpenBot is refused by every other; `iat` and `exp`, with at most
 * SUPPORT_ENTRY_MAX_SECONDS between them; and the organization and staff member it names. The
 * server also spends each `jti` once, so a ticket that was used, or copied, can't be used again.
 *
 * Imports `jose` and the shared contract only. Nothing here reaches a database.
 */
import { errors, importJWK, type JWTPayload, jwtVerify } from "jose";
import { z } from "zod";
import { commandKeyId, fromBase64 } from "./management-contract";

/** The header's `typ`: this ticket, and nothing else signed by the same key. */
export const SUPPORT_ENTRY_TYPE = "openbot-support-entry+jwt";
/** Who signs it: CopilotKit's management service. */
export const SUPPORT_ENTRY_ISSUER = "https://admin.bot.copilotkit.ai";
/** How long a ticket the console signs lasts: long enough to land, too short to keep. */
export const SUPPORT_ENTRY_SECONDS = 120;
/** The longest a ticket may last, whoever signed it. */
export const SUPPORT_ENTRY_MAX_SECONDS = 300;
/** How far apart two clocks may be. */
export const SUPPORT_ENTRY_CLOCK_SKEW_SECONDS = 60;
/** Where the console sends the browser, on the OpenBot's own address: a form POST of `ticket`. */
export const SUPPORT_ENTRY_PATH = "/support/enter";

/** An organization id as OpenBot accepts them (the server's `OPENBOT_TEST_ORGANIZATIONS` rule). */
const OrganizationId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);

export const SupportEntryClaims = z.object({
  iss: z.literal(SUPPORT_ENTRY_ISSUER),
  /** The OpenBot's own address, its origin (`https://api.open.bot`). */
  aud: z.string().url(),
  /** The staff member's work email, as the console signed them in. */
  sub: z.string().email().max(320),
  /** Their name, else their email. */
  name: z.string().min(1).max(200),
  /** The OpenBot organization they are asking to enter. */
  org: OrganizationId,
  /** Spent once, by the OpenBot that admits it. */
  jti: z.string().regex(/^[A-Za-z0-9_-]{22,64}$/),
  iat: z.number().int(),
  exp: z.number().int(),
});
export type SupportEntryClaims = z.infer<typeof SupportEntryClaims>;

/** What the console asks to sign: everything but the times and `jti`, which it sets itself. */
export type SupportEntryRequest = Pick<
  SupportEntryClaims,
  "aud" | "sub" | "name" | "org"
>;

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const json = (value: unknown) =>
  base64url(new TextEncoder().encode(JSON.stringify(value)));

/** An audience as a ticket names it: the address's origin, with no path. */
export function supportEntryAudience(address: string): string {
  return new URL(address).origin;
}

/**
 * Builds and signs a ticket with `sign`, a pure Ed25519 signer over raw bytes (KMS's
 * ED25519_SHA_512, or a local key). `keyId` is the signing key's id (`commandKeyId`).
 */
export async function signSupportEntry(
  request: SupportEntryRequest,
  options: {
    keyId: string;
    sign: (message: Uint8Array) => Promise<Uint8Array>;
    now?: Date;
    jti?: string;
  },
): Promise<{ ticket: string; claims: SupportEntryClaims }> {
  const iat = Math.floor((options.now ?? new Date()).getTime() / 1000);
  const claims = SupportEntryClaims.parse({
    iss: SUPPORT_ENTRY_ISSUER,
    aud: supportEntryAudience(request.aud),
    sub: request.sub,
    name: request.name,
    org: request.org,
    jti: options.jti ?? base64url(crypto.getRandomValues(new Uint8Array(18))),
    iat,
    exp: iat + SUPPORT_ENTRY_SECONDS,
  });
  const input = `${json({ alg: "EdDSA", typ: SUPPORT_ENTRY_TYPE, kid: options.keyId })}.${json(claims)}`;
  const signature = await options.sign(new TextEncoder().encode(input));
  if (signature.length !== 64)
    throw new Error("an Ed25519 signature is 64 bytes");
  return { ticket: `${input}.${base64url(signature)}`, claims };
}

/** Why a ticket was refused, in words an OpenBot logs (never the ticket itself). */
export type SupportEntryRefusal =
  | "malformed"
  | "untrusted-key"
  | "bad-signature"
  | "wrong-type"
  | "wrong-issuer"
  | "wrong-audience"
  | "expired"
  | "too-long"
  | "not-yet-valid";

export type SupportEntryCheck =
  | { ok: true; claims: SupportEntryClaims; keyId: string }
  | { ok: false; reason: SupportEntryRefusal };

/**
 * Checks a ticket against the keys the OpenBot trusts (raw Ed25519 public keys, base64, as the
 * agent chart's `commandPublicKey`) and its own address. Never throws for a bad ticket.
 */
export async function checkSupportEntry(
  ticket: string,
  options: { publicKeys: readonly string[]; audience: string; now?: Date },
): Promise<SupportEntryCheck> {
  if (ticket.length > 4096 || ticket.split(".").length !== 3)
    return { ok: false, reason: "malformed" };
  const keys = new Map<string, string>();
  for (const key of options.publicKeys) keys.set(await commandKeyId(key), key);
  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  let payload: JWTPayload;
  let keyId: string;
  try {
    const result = await jwtVerify(
      ticket,
      async (header) => {
        const key =
          typeof header.kid === "string" ? keys.get(header.kid) : undefined;
        if (!key) throw new UntrustedKey();
        return importJWK(
          { kty: "OKP", crv: "Ed25519", x: base64url(fromBase64(key)) },
          "EdDSA",
        );
      },
      {
        algorithms: ["EdDSA"],
        typ: SUPPORT_ENTRY_TYPE,
        issuer: SUPPORT_ENTRY_ISSUER,
        audience: supportEntryAudience(options.audience),
        clockTolerance: SUPPORT_ENTRY_CLOCK_SKEW_SECONDS,
        currentDate: new Date(nowSeconds * 1000),
        requiredClaims: ["iat", "exp", "jti", "sub"],
      },
    );
    payload = result.payload;
    keyId = String(result.protectedHeader.kid);
  } catch (error) {
    if (error instanceof UntrustedKey)
      return { ok: false, reason: "untrusted-key" };
    if (error instanceof errors.JWSSignatureVerificationFailed)
      return { ok: false, reason: "bad-signature" };
    if (error instanceof errors.JWTExpired)
      return { ok: false, reason: "expired" };
    if (error instanceof errors.JWTClaimValidationFailed) {
      if (error.claim === "aud") return { ok: false, reason: "wrong-audience" };
      if (error.claim === "iss") return { ok: false, reason: "wrong-issuer" };
      if (error.claim === "typ") return { ok: false, reason: "wrong-type" };
      if (error.claim === "iat" || error.claim === "nbf")
        return { ok: false, reason: "not-yet-valid" };
    }
    return { ok: false, reason: "malformed" };
  }
  const claims = SupportEntryClaims.safeParse(payload);
  if (!claims.success) return { ok: false, reason: "malformed" };
  if (claims.data.exp - claims.data.iat > SUPPORT_ENTRY_MAX_SECONDS)
    return { ok: false, reason: "too-long" };
  if (claims.data.iat > nowSeconds + SUPPORT_ENTRY_CLOCK_SKEW_SECONDS)
    return { ok: false, reason: "not-yet-valid" };
  return { ok: true, claims: claims.data, keyId };
}

class UntrustedKey extends Error {}
