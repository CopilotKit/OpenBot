/**
 * `gh` for a CI script in TypeScript: `Bun.spawnSync([...GH, "api", path])` runs `gh api path`
 * through scripts/gh.sh, the one place CI's `gh` calls meet GitHub's API: it tries a 5xx or a dropped
 * connection again, waits out a rate limit as GitHub documents it, keeps a sweep's reserve, and exits
 * RATE_LIMITED rather than failing for GitHub's sake. scripts/ci-downloads.test.ts holds every gh
 * call to it. Shared (.github/shared-ci.json): a script another repository runs from this one brings
 * its own scripts/gh.sh beside it.
 */
import { join } from "node:path";

/** The policy script, beside this file. */
export const GH_SH = join(import.meta.dir, "gh.sh");

/** The command that runs `gh` through the policy: spawn `[...GH, ...args]`. */
export const GH: readonly string[] = ["bash", GH_SH];

/** gh.sh's exit status when GitHub's rate limit, or a sweep's reserve, kept a call from answering. */
export const RATE_LIMITED = 75;

/**
 * gh's words when GitHub's API failed for a moment, as scripts/gh.sh reads them, for a script that
 * runs gh in a retry loop of its own (scripts/ci-downloads.test.ts holds this copy to its words).
 */
export const GH_TRANSIENT =
  /HTTP (5[0-9][0-9]|408|429)|rate limit|abuse detection|error connecting to|connection (reset|refused)|i\/o timeout|TLS handshake timeout|no such host|unexpected EOF|unexpected end of JSON input|looking for beginning of value|context deadline exceeded|timed out|server error/i;
