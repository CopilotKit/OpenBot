import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { errors } from "jose";
import {
  EMBED_SESSION_TOKEN_TYPE,
  __embedTokenInternals,
  claimsIssuer,
  EMBED_MAX_LIFETIME_SECONDS,
  type EmbedRefusalCode,
  EmbedRefused,
  type EmbedTokenSettings,
  remoteEmbedKeys,
  verifyEmbedToken,
} from "./embed-token";
import {
  type EmbedKey,
  type JwksServer,
  makeKey,
  signEmbedToken,
  startJwks,
  unsignedToken,
} from "./fixtures/embed-jwks";

const ISSUER = "https://app.example.com";
const AUDIENCE = "https://openbot.example.com";

let es256: EmbedKey;
let rs256: EmbedKey;
let eddsa: EmbedKey;
let jwks: JwksServer;

beforeAll(async () => {
  es256 = await makeKey("ES256", "es-1");
  rs256 = await makeKey("RS256", "rs-1");
  eddsa = await makeKey("EdDSA", "ed-1");
  jwks = startJwks([es256, rs256, eddsa]);
});

afterAll(() => jwks.stop());

function settings(
  overrides: Partial<EmbedTokenSettings> = {},
): EmbedTokenSettings {
  return {
    use: "session",
    issuer: ISSUER,
    audience: AUDIENCE,
    keys: remoteEmbedKeys(jwks.url),
    ...overrides,
  };
}

/** A fixed clock, so tests on the skew boundary do not depend on when the second ticks. */
function frozen(): { now: () => Date; seconds: number } {
  const date = new Date(Math.floor(Date.now() / 1000) * 1000);
  return { now: () => date, seconds: date.getTime() / 1000 };
}

async function refusal(promise: Promise<unknown>): Promise<EmbedRefused> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof EmbedRefused) return error;
    throw error;
  }
  throw new Error("expected the token to be refused");
}

const codes = (refused: EmbedRefused): EmbedRefusalCode[] =>
  refused.problems.map((problem) => problem.code);

describe("verifyEmbedToken accepts", () => {
  for (const alg of ["ES256", "RS256", "EdDSA"] as const) {
    test(`a valid ${alg} token`, async () => {
      const key = { ES256: es256, RS256: rs256, EdDSA: eddsa }[alg];
      const token = await signEmbedToken(key, { jti: "jti-1" });
      const claims = await verifyEmbedToken(token, settings());
      expect(claims).toMatchObject({
        issuer: ISSUER,
        subject: "host-user-1",
        email: "ada@example.com",
        name: "Ada",
        organization: { id: "org-1", name: "Example Org" },
        role: "member",
        jti: "jti-1",
      });
      expect(claims.expiresAt).toBeInstanceOf(Date);
    });
  }

  test("an exp 59 s past, inside the clock skew", async () => {
    const clock = frozen();
    const token = await signEmbedToken(es256, {
      iat: clock.seconds - 120,
      exp: clock.seconds - 59,
    });
    const claims = await verifyEmbedToken(token, settings({ now: clock.now }));
    expect(claims.expiresAt.getTime()).toBe((clock.seconds - 59) * 1000);
  });

  test("a lifetime of exactly the maximum", async () => {
    const clock = frozen();
    const token = await signEmbedToken(es256, {
      iat: clock.seconds,
      exp: clock.seconds + EMBED_MAX_LIFETIME_SECONDS,
    });
    await verifyEmbedToken(token, settings({ now: clock.now }));
  });

  test("custom claim names", async () => {
    const token = await signEmbedToken(es256, {
      email: undefined,
      name: undefined,
      org: undefined,
      role: undefined,
      mail: "grace@example.com",
      display_name: "Grace",
      tenant: { id: "t-9", name: "Tenant Nine" },
      access: "admin",
    });
    const claims = await verifyEmbedToken(
      token,
      settings({
        claims: {
          email: "mail",
          name: "display_name",
          org: "tenant",
          role: "access",
        },
      }),
    );
    expect(claims).toMatchObject({
      email: "grace@example.com",
      name: "Grace",
      organization: { id: "t-9", name: "Tenant Nine" },
      role: "admin",
    });
  });

  test("email trimmed and lowercased", async () => {
    const token = await signEmbedToken(es256, {
      email: "  Ada.Lovelace@Example.COM ",
    });
    const claims = await verifyEmbedToken(token, settings());
    expect(claims.email).toBe("ada.lovelace@example.com");
  });

  test("a role that is neither admin nor member, as member", async () => {
    const token = await signEmbedToken(es256, { role: "owner" });
    expect((await verifyEmbedToken(token, settings())).role).toBe("member");
  });

  test("admin role as admin", async () => {
    const token = await signEmbedToken(es256, { role: "admin" });
    expect((await verifyEmbedToken(token, settings())).role).toBe("admin");
  });

  test("a missing org as no organization", async () => {
    const token = await signEmbedToken(es256, { org: undefined });
    expect((await verifyEmbedToken(token, settings())).organization).toBeNull();
  });

  test("an org without a string id as no organization", async () => {
    const token = await signEmbedToken(es256, { org: { id: 7, name: "X" } });
    expect((await verifyEmbedToken(token, settings())).organization).toBeNull();
  });

  test("an org with an empty id as no organization", async () => {
    const token = await signEmbedToken(es256, { org: { id: "", name: "" } });
    expect((await verifyEmbedToken(token, settings())).organization).toBeNull();
  });

  test("an org with a blank id as no organization", async () => {
    const token = await signEmbedToken(es256, {
      org: { id: "  ", name: "X" },
    });
    expect((await verifyEmbedToken(token, settings())).organization).toBeNull();
  });

  test("an aud array that contains the audience", async () => {
    const token = await signEmbedToken(es256, {
      aud: ["https://other.example", AUDIENCE],
    });
    expect((await verifyEmbedToken(token, settings())).subject).toBe(
      "host-user-1",
    );
  });

  test("an iat 60 s in the future, inside the clock skew", async () => {
    const clock = frozen();
    const token = await signEmbedToken(es256, {
      iat: clock.seconds + 60,
      exp: clock.seconds + 120,
    });
    await verifyEmbedToken(token, settings({ now: clock.now }));
  });
});

describe("verifyEmbedToken refuses", () => {
  test("a wrong iss, naming both values", async () => {
    const token = await signEmbedToken(es256, {
      iss: "https://other.example.com",
    });
    const refused = await refusal(verifyEmbedToken(token, settings()));
    expect(codes(refused)).toEqual(["EMBED_WRONG_ISSUER"]);
    expect(refused.code).toBe("EMBED_WRONG_ISSUER");
    expect(refused.problems[0]?.message).toBe(
      `iss is "https://other.example.com", expected "${ISSUER}"`,
    );
  });

  test("a wrong aud, naming both values", async () => {
    const token = await signEmbedToken(es256, { aud: "https://x.example" });
    const refused = await refusal(verifyEmbedToken(token, settings()));
    expect(codes(refused)).toEqual(["EMBED_WRONG_AUDIENCE"]);
    expect(refused.problems[0]?.message).toBe(
      `aud is "https://x.example", expected "${AUDIENCE}"`,
    );
  });

  test("an exp 61 s past", async () => {
    const clock = frozen();
    const token = await signEmbedToken(es256, {
      iat: clock.seconds - 120,
      exp: clock.seconds - 61,
    });
    const refused = await refusal(
      verifyEmbedToken(token, settings({ now: clock.now })),
    );
    expect(codes(refused)).toEqual(["EMBED_EXPIRED"]);
  });

  test("a lifetime longer than 300 s", async () => {
    const clock = frozen();
    const token = await signEmbedToken(es256, {
      iat: clock.seconds,
      exp: clock.seconds + EMBED_MAX_LIFETIME_SECONDS + 1,
    });
    const refused = await refusal(
      verifyEmbedToken(token, settings({ now: clock.now })),
    );
    expect(codes(refused)).toEqual(["EMBED_TOO_LONG"]);
  });

  for (const claim of ["sub", "exp", "iat", "jti", "email"]) {
    test(`a missing ${claim}, naming it`, async () => {
      const token = await signEmbedToken(es256, { [claim]: undefined });
      const refused = await refusal(verifyEmbedToken(token, settings()));
      expect(codes(refused)).toEqual(["EMBED_MISSING_CLAIM"]);
      expect(refused.problems[0]?.message).toContain(claim);
    });
  }

  test("a non-string jti", async () => {
    const token = await signEmbedToken(es256, { jti: 42 });
    const refused = await refusal(verifyEmbedToken(token, settings()));
    expect(codes(refused)).toEqual(["EMBED_INVALID"]);
    expect(refused.problems[0]?.message).toContain("jti");
  });

  test("an iat in the future beyond the clock skew, even with a short lifetime", async () => {
    const clock = frozen();
    const iat = clock.seconds + 365 * 24 * 60 * 60;
    const token = await signEmbedToken(es256, { iat, exp: iat + 300 });
    const refused = await refusal(
      verifyEmbedToken(token, settings({ now: clock.now })),
    );
    expect(codes(refused)).toEqual(["EMBED_INVALID"]);
    expect(refused.problems[0]?.message).toContain(`iat is ${iat}`);
    expect(refused.problems[0]?.message).toContain("in the future");
  });

  test("an iat 61 s in the future", async () => {
    const clock = frozen();
    const token = await signEmbedToken(es256, {
      iat: clock.seconds + 61,
      exp: clock.seconds + 120,
    });
    const refused = await refusal(
      verifyEmbedToken(token, settings({ now: clock.now })),
    );
    expect(codes(refused)).toEqual(["EMBED_INVALID"]);
  });

  for (const claim of ["exp", "iat"]) {
    test(`a string ${claim}`, async () => {
      const now = Math.floor(Date.now() / 1000);
      const value = claim === "exp" ? now + 60 : now;
      const token = await signEmbedToken(es256, { [claim]: String(value) });
      const refused = await refusal(verifyEmbedToken(token, settings()));
      expect(codes(refused)).toEqual(["EMBED_INVALID"]);
      expect(refused.problems[0]?.message).toBe(
        `${claim} is "${value}", expected a number of seconds`,
      );
    });
  }

  test("an aud array that does not contain the audience", async () => {
    const token = await signEmbedToken(es256, {
      aud: ["https://x.example", "https://y.example"],
    });
    const refused = await refusal(verifyEmbedToken(token, settings()));
    expect(codes(refused)).toEqual(["EMBED_WRONG_AUDIENCE"]);
  });

  for (const email of [
    "not-an-email",
    "@example.com",
    "ada@",
    "ada@@example.com",
    "ada@exa mple.com",
    "a da@example.com",
  ]) {
    test(`an email of ${JSON.stringify(email)}`, async () => {
      const token = await signEmbedToken(es256, { email });
      const refused = await refusal(verifyEmbedToken(token, settings()));
      expect(codes(refused)).toEqual(["EMBED_MISSING_CLAIM"]);
      expect(refused.problems[0]?.message).toBe(
        "the email claim is not an email address",
      );
    });
  }

  test("a missing custom email claim, naming it", async () => {
    const token = await signEmbedToken(es256);
    const refused = await refusal(
      verifyEmbedToken(token, settings({ claims: { email: "mail" } })),
    );
    expect(codes(refused)).toEqual(["EMBED_MISSING_CLAIM"]);
    expect(refused.problems[0]?.message).toContain("mail");
  });

  test("alg none", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = unsignedToken(
      { alg: "none", kid: "es-1", typ: EMBED_SESSION_TOKEN_TYPE },
      {
        iss: ISSUER,
        aud: AUDIENCE,
        sub: "host-user-1",
        email: "ada@example.com",
        iat: now,
        exp: now + 60,
        jti: "jti-1",
      },
    );
    const refused = await refusal(verifyEmbedToken(token, settings()));
    expect(codes(refused)).toEqual(["EMBED_BAD_ALGORITHM"]);
    expect(refused.problems[0]?.message).toContain('"none"');
  });

  test("HS256", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = unsignedToken(
      { alg: "HS256", kid: "es-1", typ: EMBED_SESSION_TOKEN_TYPE },
      {
        iss: ISSUER,
        aud: AUDIENCE,
        sub: "host-user-1",
        email: "ada@example.com",
        iat: now,
        exp: now + 60,
        jti: "jti-1",
      },
      "c2lnbmF0dXJl",
    );
    const refused = await refusal(verifyEmbedToken(token, settings()));
    expect(codes(refused)).toEqual(["EMBED_BAD_ALGORITHM"]);
  });

  test("a missing kid", async () => {
    const token = await signEmbedToken(es256, {}, { kid: undefined });
    const refused = await refusal(verifyEmbedToken(token, settings()));
    expect(codes(refused)).toEqual(["EMBED_UNKNOWN_KEY"]);
    expect(refused.problems[0]?.message).toContain("kid");
  });

  test("an unknown kid", async () => {
    const stranger = await makeKey("ES256", "stranger");
    const token = await signEmbedToken(stranger);
    const refused = await refusal(verifyEmbedToken(token, settings()));
    expect(codes(refused)).toEqual(["EMBED_UNKNOWN_KEY"]);
  });

  test("a tampered signature, alone", async () => {
    // Signed by a different key under a published kid: every claim is fine, the signature is not.
    const impostor = await makeKey("ES256", "es-1");
    const token = await signEmbedToken(impostor);
    const refused = await refusal(verifyEmbedToken(token, settings()));
    expect(refused.problems).toHaveLength(1);
    expect(codes(refused)).toEqual(["EMBED_INVALID"]);
  });

  test("a token whose payload was changed after signing", async () => {
    const token = await signEmbedToken(es256);
    const [header, , signature] = token.split(".");
    const payload = Buffer.from(
      JSON.stringify({
        ...JSON.parse(
          Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
        ),
        role: "admin",
      }),
    ).toString("base64url");
    const refused = await refusal(
      verifyEmbedToken(`${header}.${payload}.${signature}`, settings()),
    );
    expect(codes(refused)).toEqual(["EMBED_INVALID"]);
  });

  test("something that is not a JWT", async () => {
    const refused = await refusal(verifyEmbedToken("not-a-jwt", settings()));
    expect(codes(refused)).toEqual(["EMBED_INVALID"]);
  });

  test("a wrong aud and an expired exp together, as two problems", async () => {
    const clock = frozen();
    const token = await signEmbedToken(es256, {
      aud: "https://x.example",
      iat: clock.seconds - 200,
      exp: clock.seconds - 100,
    });
    const refused = await refusal(
      verifyEmbedToken(token, settings({ now: clock.now })),
    );
    expect(codes(refused)).toEqual(["EMBED_WRONG_AUDIENCE", "EMBED_EXPIRED"]);
    expect(refused.code).toBe("EMBED_WRONG_AUDIENCE");
  });

  test("every problem it can find in one refusal", async () => {
    const token = await signEmbedToken(
      es256,
      {
        iss: "https://other.example.com",
        aud: "https://x.example",
        sub: undefined,
      },
      { kid: undefined },
    );
    const refused = await refusal(verifyEmbedToken(token, settings()));
    const expected: EmbedRefusalCode[] = [
      "EMBED_MISSING_CLAIM",
      "EMBED_UNKNOWN_KEY",
      "EMBED_WRONG_AUDIENCE",
      "EMBED_WRONG_ISSUER",
    ];
    expect(codes(refused).sort()).toEqual(expected);
  });
});

describe("verifyEmbedToken and the token's typ", () => {
  test("a session token, typed as one, starts a session", async () => {
    const token = await signEmbedToken(es256);
    expect((await verifyEmbedToken(token, settings())).subject).toBe(
      "host-user-1",
    );
  });

  test("the typ is read without regard to case or an application/ prefix", async () => {
    for (const typ of [
      "OpenBot-Embed-Session+JWT",
      `application/${EMBED_SESSION_TOKEN_TYPE}`,
    ]) {
      const token = await signEmbedToken(es256, {}, { typ });
      expect((await verifyEmbedToken(token, settings())).subject).toBe(
        "host-user-1",
      );
    }
  });

  test("a token with no typ does not start a session", async () => {
    const token = await signEmbedToken(es256, {}, { typ: undefined });
    const refused = await refusal(verifyEmbedToken(token, settings()));
    expect(codes(refused)).toEqual(["EMBED_INVALID"]);
    expect(refused.problems[0]?.message).toContain(EMBED_SESSION_TOKEN_TYPE);
  });

  test("a token typed for API calls does not start a session", async () => {
    const token = await signEmbedToken(es256, {}, { typ: "JWT" });
    const refused = await refusal(verifyEmbedToken(token, settings()));
    expect(codes(refused)).toEqual(["EMBED_INVALID"]);
    expect(refused.problems[0]?.message).toContain(
      "this token is for API calls, not for starting a session",
    );
  });

  test("a bearer token may have any other typ, or none", async () => {
    for (const typ of [undefined, "JWT", "at+jwt"]) {
      const token = await signEmbedToken(es256, {}, { typ });
      expect(
        (await verifyEmbedToken(token, settings({ use: "bearer" }))).subject,
      ).toBe("host-user-1");
    }
  });

  test("a session token is refused as a bearer token", async () => {
    const token = await signEmbedToken(es256);
    const refused = await refusal(
      verifyEmbedToken(token, settings({ use: "bearer" })),
    );
    expect(codes(refused)).toEqual(["EMBED_INVALID"]);
    expect(refused.problems[0]?.message).toContain(
      "this token only starts a session",
    );
  });
});

describe("verifyEmbedToken and the JWKS", () => {
  test("a rotated key verifies after one refetch", async () => {
    const first = await makeKey("ES256", "rot-1");
    const second = await makeKey("ES256", "rot-2");
    const server = startJwks([first]);
    try {
      const keys = remoteEmbedKeys(server.url, { cooldownDuration: 0 });
      await verifyEmbedToken(await signEmbedToken(first), settings({ keys }));
      expect(server.fetches()).toBe(1);

      server.setKeys([first, second]);
      const claims = await verifyEmbedToken(
        await signEmbedToken(second),
        settings({ keys }),
      );
      expect(claims.subject).toBe("host-user-1");
      expect(server.fetches()).toBe(2);
    } finally {
      server.stop();
    }
  });

  test("remoteEmbedKeys gives keys the verifier accepts", async () => {
    const claims = await verifyEmbedToken(await signEmbedToken(es256), {
      use: "session",
      issuer: ISSUER,
      audience: AUDIENCE,
      keys: remoteEmbedKeys(jwks.url, { timeoutDuration: 5000 }),
    });
    expect(claims.subject).toBe("host-user-1");
  });

  test("a stopped JWKS server is EMBED_KEYS_UNAVAILABLE", async () => {
    const key = await makeKey("ES256", "down-1");
    const server = startJwks([key]);
    const keys = remoteEmbedKeys(server.url);
    server.stop();
    const refused = await refusal(
      verifyEmbedToken(await signEmbedToken(key), settings({ keys })),
    );
    expect(codes(refused)).toEqual(["EMBED_KEYS_UNAVAILABLE"]);
  });
});

describe("refusalFor maps errors the precheck normally stops first", () => {
  const { refusalFor, KeyLookupFailed } = __embedTokenInternals;

  test("JOSEAlgNotAllowed as EMBED_BAD_ALGORITHM", () => {
    const refused = refusalFor(new errors.JOSEAlgNotAllowed("alg not allowed"));
    expect(codes(refused)).toEqual(["EMBED_BAD_ALGORITHM"]);
  });

  test("JWKSNoMatchingKey as EMBED_UNKNOWN_KEY", () => {
    const refused = refusalFor(
      new KeyLookupFailed(new errors.JWKSNoMatchingKey()),
    );
    expect(codes(refused)).toEqual(["EMBED_UNKNOWN_KEY"]);
    expect(refused.problems[0]?.message).toContain("no key");
  });

  test("JWKSMultipleMatchingKeys as EMBED_UNKNOWN_KEY", () => {
    const refused = refusalFor(
      new KeyLookupFailed(new errors.JWKSMultipleMatchingKeys()),
    );
    expect(codes(refused)).toEqual(["EMBED_UNKNOWN_KEY"]);
    expect(refused.problems[0]?.message).toContain("more than one key");
  });

  test("JWKSTimeout as EMBED_KEYS_UNAVAILABLE", () => {
    const refused = refusalFor(new KeyLookupFailed(new errors.JWKSTimeout()));
    expect(codes(refused)).toEqual(["EMBED_KEYS_UNAVAILABLE"]);
    expect(refused.problems[0]?.message).toContain("did not answer in time");
  });

  test("any other key lookup failure as EMBED_KEYS_UNAVAILABLE", () => {
    const refused = refusalFor(new KeyLookupFailed(new Error("ECONNREFUSED")));
    expect(codes(refused)).toEqual(["EMBED_KEYS_UNAVAILABLE"]);
    expect(refused.problems[0]?.message).toContain("ECONNREFUSED");
  });

  test("a JOSE error thrown by the keys function, through verifyEmbedToken", async () => {
    const refused = await refusal(
      verifyEmbedToken(
        await signEmbedToken(es256),
        settings({
          keys: () => {
            throw new errors.JWKSTimeout();
          },
        }),
      ),
    );
    expect(codes(refused)).toEqual(["EMBED_KEYS_UNAVAILABLE"]);
  });

  test("a missing claim from jwtVerify as EMBED_MISSING_CLAIM", () => {
    const refused = refusalFor(
      new errors.JWTClaimValidationFailed("missing jti", {}, "jti", "missing"),
    );
    expect(codes(refused)).toEqual(["EMBED_MISSING_CLAIM"]);
    expect(refused.problems[0]?.message).toBe("the jti claim is missing");
  });
});

describe("claimsIssuer", () => {
  test("true when the unverified iss matches", async () => {
    expect(claimsIssuer(await signEmbedToken(es256), ISSUER)).toBe(true);
  });

  test("false for another issuer", async () => {
    expect(
      claimsIssuer(await signEmbedToken(es256), "https://other.example.com"),
    ).toBe(false);
  });

  test("false for something that is not a JWT", () => {
    expect(claimsIssuer("obk_not-a-jwt", ISSUER)).toBe(false);
    expect(claimsIssuer("", ISSUER)).toBe(false);
  });
});
