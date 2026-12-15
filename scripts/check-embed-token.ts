/**
 * Tells a host's engineers whether OpenBot would accept a sign-in token they signed.
 *
 *   bun scripts/check-embed-token.ts --jwks <url> --issuer <iss> --audience <aud> [--token <jwt>]
 *     [--use session|bearer] [--claim-email <name>] [--claim-name <name>] [--claim-org <name>]
 *     [--claim-role <name>]
 *
 * `--use` is what the token is for: `session` (the default), the token `getAssertion` returns, which
 * must have header `typ` "openbot-embed-session+jwt"; or `bearer`, a token sent as
 * `Authorization: Bearer`, which must not.
 * Without `--token` the token is read from stdin. The `--claim-*` flags name the claims that carry
 * each field, as `OPENBOT_EMBED_CLAIM_*` does on the server; each defaults to the field's own name. It uses the same signature and claims checker the
 * server does, but a pass here is not a promise: at sign-in the server also enforces single-use jti,
 * allowed email domains, revocation and organization rules. Usage errors and unexpected failures go
 * to stderr. Exit code: 0 accepted, 1 refused, 2 usage error or the check could not run (including
 * when the issuer's keys could not be fetched, `EMBED_KEYS_UNAVAILABLE`: that says nothing about the
 * token).
 */

import { parseArgs } from "node:util";
import {
  EmbedRefused,
  remoteEmbedKeys,
  verifyEmbedToken,
} from "../shared/embed-token";
import { isLoopbackHost } from "../shared/this-machine";

export type CheckIo = {
  stdin(): Promise<string>;
  out(line: string): void;
  err(line: string): void;
  /** True when stdin is an interactive terminal, so reading it would wait on the person. */
  stdinIsTerminal?: boolean;
};

const USAGE =
  "Usage: bun scripts/check-embed-token.ts --jwks <url> --issuer <iss> --audience <aud> [--token <jwt>] [--use session|bearer] [--claim-email <name>] [--claim-name <name>] [--claim-org <name>] [--claim-role <name>]";

const JTI_NOTE =
  "Not checked here: whether this token's jti was already used. OpenBot accepts each jti once at sign-in; reuse a token only as a bearer.";

function jwksUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return url;
    if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return url;
  } catch {
    // Not a URL at all: a usage error, same as any other bad address.
  }
  return undefined;
}

export async function checkEmbedToken(
  args: string[],
  io: CheckIo,
): Promise<number> {
  const usage = (reason: string): number => {
    io.err(`${reason}. ${USAGE}`);
    return 2;
  };

  let values: {
    jwks?: string;
    issuer?: string;
    audience?: string;
    token?: string;
    use?: string;
    "claim-email"?: string;
    "claim-name"?: string;
    "claim-org"?: string;
    "claim-role"?: string;
  };
  try {
    values = parseArgs({
      args,
      options: {
        jwks: { type: "string" },
        issuer: { type: "string" },
        audience: { type: "string" },
        token: { type: "string" },
        use: { type: "string" },
        "claim-email": { type: "string" },
        "claim-name": { type: "string" },
        "claim-org": { type: "string" },
        "claim-role": { type: "string" },
      },
      strict: true,
    }).values;
  } catch (error) {
    return usage(error instanceof Error ? error.message : String(error));
  }

  const { jwks, issuer, audience } = values;
  if (!jwks) return usage("--jwks is missing");
  if (!issuer) return usage("--issuer is missing");
  if (!audience) return usage("--audience is missing");
  const use = values.use ?? "session";
  if (use !== "session" && use !== "bearer")
    return usage("--use must be session or bearer");
  const url = jwksUrl(jwks);
  if (!url) {
    return usage("--jwks must be an https URL, or http on a loopback address");
  }

  let code: number;
  try {
    if (values.token === undefined && io.stdinIsTerminal) {
      io.err("Reading the token from stdin (end with Ctrl-D)…");
    }
    const token = (values.token ?? (await io.stdin())).trim();
    if (!token) {
      return usage("No token: pass --token or send it on stdin");
    }
    const claims = await verifyEmbedToken(token, {
      use,
      issuer,
      audience,
      keys: remoteEmbedKeys(url),
      // The claim names the server may be configured with (OPENBOT_EMBED_CLAIM_*); unset, the defaults.
      claims: {
        email: values["claim-email"],
        name: values["claim-name"],
        org: values["claim-org"],
        role: values["claim-role"],
      },
    });
    const secondsLeft = Math.round(
      (claims.expiresAt.getTime() - Date.now()) / 1000,
    );
    io.out(
      use === "session"
        ? "OpenBot would accept this token to start a session."
        : "OpenBot would accept this token as a bearer token.",
    );
    io.out(`use: ${use}`);
    io.out(`sub: ${claims.subject}`);
    io.out(`email: ${claims.email}`);
    io.out(
      `org: ${claims.organization ? `${claims.organization.id} (${claims.organization.name})` : "none"}`,
    );
    io.out(`role: ${claims.role}`);
    io.out(
      `expires: ${claims.expiresAt.toISOString()} (${secondsLeft} s from now)`,
    );
    code = 0;
  } catch (error) {
    if (!(error instanceof EmbedRefused)) {
      io.err(
        `Couldn't check the token: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 2;
    }
    for (const problem of error.problems) io.out(problem.message);
    // The keys could not be read: nothing was learned about the token, so the check did not run.
    code =
      error.problems.length > 0 &&
      error.problems.every(
        (problem) => problem.code === "EMBED_KEYS_UNAVAILABLE",
      )
        ? 2
        : 1;
  }
  io.out(JTI_NOTE);
  return code;
}

if (import.meta.main) {
  const code = await checkEmbedToken(process.argv.slice(2), {
    stdin: () => Bun.stdin.text(),
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    stdinIsTerminal: Boolean(process.stdin.isTTY),
  });
  process.exit(code);
}
