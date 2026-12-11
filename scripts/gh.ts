/**
 * `gh` for a CI script in TypeScript: every call through scripts/gh.sh, the one place CI's `gh`
 * calls meet GitHub's rate limits (it waits out a limit as GitHub documents it, keeps a sweep's
 * reserve, and exits RATE_LIMITED rather than failing for GitHub's sake).
 * scripts/gh-policy.test.ts holds every CI script to it: a script spawns `[...GH, ...args]`, never
 * `gh` itself. Shared (.github/shared-ci.json): a script another repository runs from this one
 * brings its own scripts/gh.sh beside it.
 */
import { join } from "node:path";

/** The policy script, beside this file. */
export const GH_SH = join(import.meta.dir, "gh.sh");

/** The command that runs `gh` through the policy: spawn `[...GH, ...args]`. */
export const GH = ["bash", GH_SH];

/** gh.sh's exit status when GitHub's rate limit, or a sweep's reserve, kept a call from answering. */
export const RATE_LIMITED = 75;
