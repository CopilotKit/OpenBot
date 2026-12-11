/**
 * The GitHub CLI for a CI script's TypeScript: `Bun.spawnSync([...GH, "api", path])` runs
 * `gh api path` through scripts/gh.sh, which tries a 5xx, a rate limit or a dropped connection again
 * and fails anything else at once, as gh's own (scripts/ci-downloads.test.ts holds every gh call to it).
 */
import { join } from "node:path";

export const GH: readonly string[] = ["bash", join(import.meta.dir, "gh.sh")];

/**
 * gh's words when GitHub's API failed for a moment, as scripts/gh.sh reads them, for a script that
 * runs gh in a retry loop of its own (scripts/ci-downloads.test.ts holds this copy to its words).
 */
export const GH_TRANSIENT =
  /HTTP (5[0-9][0-9]|408|429)|rate limit|abuse detection|error connecting to|connection (reset|refused)|i\/o timeout|TLS handshake timeout|no such host|unexpected EOF|context deadline exceeded|timed out|server error/i;
