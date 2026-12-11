/**
 * The GitHub CLI for a CI script's TypeScript: `Bun.spawnSync([...GH, "api", path])` runs
 * `gh api path` through scripts/gh.sh, which tries a 5xx, a rate limit or a dropped connection again
 * and fails anything else at once, as gh's own (scripts/ci-downloads.test.ts holds every gh call to it).
 */
import { join } from "node:path";

export const GH: readonly string[] = ["bash", join(import.meta.dir, "gh.sh")];
