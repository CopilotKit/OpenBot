import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type EmbedKey,
  type JwksServer,
  makeKey,
  signEmbedToken,
  startJwks,
} from "../shared/fixtures/embed-jwks";
import { checkEmbedToken } from "./check-embed-token";

const ISSUER = "https://app.example.com";
const AUDIENCE = "https://openbot.example.com";
const ACCEPTED = "OpenBot would accept this token to start a session.";
const JTI_NOTE = "Not checked here: whether this token's jti was already used.";

let key: EmbedKey;
let jwks: JwksServer;

beforeAll(async () => {
  key = await makeKey("ES256", "k1");
  jwks = startJwks([key]);
});
afterAll(() => jwks.stop());

async function run(
  args: string[],
  stdin: string | (() => Promise<string>) = "",
  stdinIsTerminal = false,
) {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = await checkEmbedToken(args, {
    stdin: typeof stdin === "string" ? async () => stdin : stdin,
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    stdinIsTerminal,
  });
  return { code, lines, errors, text: lines.join("\n") };
}

const flags = (overrides: Record<string, string | undefined> = {}) => {
  const all: Record<string, string | undefined> = {
    jwks: jwks.url.href,
    issuer: ISSUER,
    audience: AUDIENCE,
    ...overrides,
  };
  return Object.entries(all).flatMap(([name, value]) =>
    value === undefined ? [] : [`--${name}`, value],
  );
};

describe("checkEmbedToken", () => {
  test("accepts a good token and shows who it is for", async () => {
    const token = await signEmbedToken(key);
    const { code, lines, text } = await run([...flags(), "--token", token]);
    expect(code).toBe(0);
    expect(lines[0]).toBe(ACCEPTED);
    expect(text).toContain("sub: host-user-1");
    expect(text).toContain("email: ada@example.com");
    expect(text).toContain("org: org-1 (Example Org)");
    expect(text).toContain("role: member");
    expect(text).toMatch(/expires: \d{4}-\d\d-\d\dT.*\(\d+ s from now\)/);
    expect(lines.at(-1)).toContain(JTI_NOTE);
  });

  test("reads the email from the claim --claim-email names, and refuses it without the flag", async () => {
    const token = await signEmbedToken(key, {
      email: undefined,
      upn: "ada@example.com",
    });
    const named = await run([
      ...flags(),
      "--claim-email",
      "upn",
      "--token",
      token,
    ]);
    expect(named.code).toBe(0);
    expect(named.text).toContain("email: ada@example.com");
    const unnamed = await run([...flags(), "--token", token]);
    expect(unnamed.code).toBe(1);
    expect(unnamed.text).toContain("email");
  });

  test("reads the name, organization and role from the claims the flags name", async () => {
    const token = await signEmbedToken(key, {
      org: undefined,
      role: undefined,
      tenant: { id: "org-2", name: "Other Org" },
      groupRole: "admin",
    });
    const { code, text } = await run([
      ...flags(),
      "--claim-name",
      "displayName",
      "--claim-org",
      "tenant",
      "--claim-role",
      "groupRole",
      "--token",
      token,
    ]);
    expect(code).toBe(0);
    expect(text).toContain("org: org-2 (Other Org)");
    expect(text).toContain("role: admin");
  });

  test("keys that cannot be fetched exit 2: the check could not run", async () => {
    const token = await signEmbedToken(key);
    const { code } = await run([
      ...flags({ jwks: "http://127.0.0.1:1/.well-known/jwks.json" }),
      "--token",
      token,
    ]);
    expect(code).toBe(2);
  });

  test("checks a session token by default and says so", async () => {
    const token = await signEmbedToken(key);
    const { code, text } = await run([...flags(), "--token", token]);
    expect(code).toBe(0);
    expect(text).toContain("use: session");
  });

  test("refuses a token without the session typ unless --use bearer", async () => {
    const token = await signEmbedToken(key, {}, { typ: undefined });
    const session = await run([...flags(), "--token", token]);
    expect(session.code).toBe(1);
    expect(session.text).toContain("openbot-embed-session+jwt");
    const bearer = await run([...flags(), "--use", "bearer", "--token", token]);
    expect(bearer.code).toBe(0);
    expect(bearer.lines[0]).toBe(
      "OpenBot would accept this token as a bearer token.",
    );
    expect(bearer.text).toContain("use: bearer");
  });

  test("refuses a session token with --use bearer", async () => {
    const token = await signEmbedToken(key);
    const { code, text } = await run([
      ...flags(),
      "--use",
      "bearer",
      "--token",
      token,
    ]);
    expect(code).toBe(1);
    expect(text).toContain("this token only starts a session");
  });

  test("an unknown --use exits 2", async () => {
    const token = await signEmbedToken(key);
    const { code } = await run([...flags(), "--use", "api", "--token", token]);
    expect(code).toBe(2);
  });

  test("says org is none when the token has no organization", async () => {
    const token = await signEmbedToken(key, { org: undefined });
    const { code, text } = await run([...flags(), "--token", token]);
    expect(code).toBe(0);
    expect(text).toContain("org: none");
  });

  test("refuses a wrong audience, naming it", async () => {
    const token = await signEmbedToken(key, {
      aud: "https://other.example.com",
    });
    const { code, lines, text } = await run([...flags(), "--token", token]);
    expect(code).toBe(1);
    expect(text).toContain(
      `aud is "https://other.example.com", expected "${AUDIENCE}"`,
    );
    expect(text).not.toContain(ACCEPTED);
    expect(lines.at(-1)).toContain(JTI_NOTE);
  });

  test("prints one line for every problem", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await signEmbedToken(key, {
      aud: "https://other.example.com",
      iss: "https://evil.example.com",
      iat: now - 1000,
      exp: now - 900,
    });
    const { code, lines } = await run([...flags(), "--token", token]);
    expect(code).toBe(1);
    // Three problems plus the jti note.
    expect(lines).toHaveLength(4);
  });

  test("refuses a token signed by a key the JWKS does not have", async () => {
    const stranger = await makeKey("ES256", "stranger");
    const token = await signEmbedToken(stranger);
    const { code, text } = await run([...flags(), "--token", token]);
    expect(code).toBe(1);
    expect(text).toContain("no key in the issuer's JWKS");
  });

  test("refuses text that is not a JWT", async () => {
    const { code, text } = await run([...flags(), "--token", "nope"]);
    expect(code).toBe(1);
    expect(text).toContain("not a signed JWT");
  });

  test("reads the token from stdin, trimmed", async () => {
    const token = await signEmbedToken(key);
    const { code, lines } = await run(flags(), `  ${token}\n`);
    expect(code).toBe(0);
    expect(lines[0]).toBe(ACCEPTED);
  });

  test("--token wins over stdin", async () => {
    const token = await signEmbedToken(key);
    const { code } = await run([...flags(), "--token", token], "garbage");
    expect(code).toBe(0);
  });
});

describe("usage errors", () => {
  for (const missing of ["jwks", "issuer", "audience"]) {
    test(`missing --${missing} exits 2 with a one-line usage`, async () => {
      const token = await signEmbedToken(key);
      const { code, lines, errors } = await run([
        ...flags({ [missing]: undefined }),
        "--token",
        token,
      ]);
      expect(code).toBe(2);
      expect(lines).toHaveLength(0);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(`--${missing} is missing`);
      expect(errors[0]).toContain("Usage:");
    });
  }

  test("no token on the command line or stdin exits 2", async () => {
    const { code, lines, errors } = await run(flags(), "  \n");
    expect(code).toBe(2);
    expect(lines).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("No token");
  });

  for (const url of [
    "http://keys.example.com/jwks.json",
    "ftp://keys.example.com/jwks.json",
    "not a url",
  ]) {
    test(`JWKS address ${url} exits 2`, async () => {
      const token = await signEmbedToken(key);
      const { code, lines, errors } = await run([
        ...flags({ jwks: url }),
        "--token",
        token,
      ]);
      expect(code).toBe(2);
      expect(lines).toHaveLength(0);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("https");
    });
  }

  test("an unknown flag exits 2", async () => {
    const { code } = await run([...flags(), "--bogus", "x"], "tok");
    expect(code).toBe(2);
  });

  test("an unexpected failure says so on stderr and exits 2", async () => {
    const { code, lines, errors } = await run(flags(), async () => {
      throw new Error("stdin closed");
    });
    expect(code).toBe(2);
    expect(lines).toHaveLength(0);
    expect(errors).toEqual(["Couldn't check the token: stdin closed"]);
  });

  test("announces the wait on stderr when stdin is a terminal", async () => {
    const token = await signEmbedToken(key);
    const { code, lines, errors } = await run(flags(), token, true);
    expect(code).toBe(0);
    expect(errors).toEqual(["Reading the token from stdin (end with Ctrl-D)…"]);
    expect(lines[0]).toBe(ACCEPTED);
  });

  test("stays quiet about stdin when --token is given", async () => {
    const token = await signEmbedToken(key);
    const { errors } = await run([...flags(), "--token", token], "", true);
    expect(errors).toHaveLength(0);
  });
});
