import {
  exportJWK,
  generateKeyPair,
  type JWK,
  type JWTHeaderParameters,
  SignJWT,
} from "jose";
import { EMBED_SESSION_TOKEN_TYPE } from "../embed-token";

export type EmbedAlg = "ES256" | "RS256" | "EdDSA";

export interface EmbedKey {
  kid: string;
  alg: EmbedAlg;
  privateKey: CryptoKey;
  publicJwk: JWK;
}

export async function makeKey(alg: EmbedAlg, kid: string): Promise<EmbedKey> {
  const { privateKey, publicKey } = await generateKeyPair(alg, {
    extractable: true,
  });
  const publicJwk = { ...(await exportJWK(publicKey)), kid, alg, use: "sig" };
  return { kid, alg, privateKey, publicJwk };
}

/** A header without the fields a caller set to undefined, so `{ typ: undefined }` drops `typ`. */
function dropUndefined(
  header: Partial<JWTHeaderParameters>,
): JWTHeaderParameters {
  return Object.fromEntries(
    Object.entries(header).filter(([, value]) => value !== undefined),
  ) as JWTHeaderParameters;
}

/**
 * A token signed with `key`. A session token by default (`typ` {@link EMBED_SESSION_TOKEN_TYPE});
 * pass `{ typ: undefined }` or another `typ` in `header` for a bearer token.
 */
export async function signEmbedToken(
  key: EmbedKey,
  claims: Record<string, unknown> = {},
  header: Partial<JWTHeaderParameters> = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const merged: Record<string, unknown> = {
    iss: "https://app.example.com",
    aud: "https://openbot.example.com",
    sub: "host-user-1",
    email: "ada@example.com",
    name: "Ada",
    org: { id: "org-1", name: "Example Org" },
    role: "member",
    iat: now,
    exp: now + 120,
    jti: crypto.randomUUID(),
    ...claims,
  };
  for (const [name, value] of Object.entries(merged)) {
    if (value === undefined) delete merged[name];
  }
  return new SignJWT(merged as Record<string, never>)
    .setProtectedHeader(
      dropUndefined({
        alg: key.alg,
        kid: key.kid,
        typ: EMBED_SESSION_TOKEN_TYPE,
        ...header,
      }),
    )
    .sign(key.privateKey);
}

const base64url = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** `alg:none` or HS256-shaped token; a non-empty `signature` fakes the HS256 case. */
export function unsignedToken(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  signature = "",
): string {
  return `${base64url(header)}.${base64url(payload)}.${signature}`;
}

export interface JwksServer {
  url: URL;
  fetches(): number;
  setKeys(keys: EmbedKey[]): void;
  stop(): void;
}

export function startJwks(keys: EmbedKey[]): JwksServer {
  let current = keys;
  let fetched = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      if (new URL(req.url).pathname !== "/.well-known/jwks.json") {
        return new Response("not found", { status: 404 });
      }
      fetched += 1;
      return Response.json({ keys: current.map((key) => key.publicJwk) });
    },
  });
  return {
    url: new URL("/.well-known/jwks.json", server.url),
    fetches: () => fetched,
    setKeys(next) {
      current = next;
    },
    stop() {
      void server.stop(true);
    },
  };
}
