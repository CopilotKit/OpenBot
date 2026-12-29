/**
 * Which Go CI runs, read from the tree: the Go each workflow job installs, the jobs that run Go (go
 * test itself, or the suite whose scripts/flaky-tests-runners.test.ts runs the go fixture), and what
 * each go.mod asks for. scripts/go-pins.test.ts holds them together.
 *
 * Why: a go.mod's `go` line is the least Go that may build it (https://go.dev/doc/toolchain). An
 * older Go, left at GOTOOLCHAIN=auto, downloads the newer toolchain from Go's module proxy on every
 * run. On 17 Dec 2026 the go fixture asked for go 1.26.0 (#4132), the guards job used the runner
 * image's older Go, and that download failed the guards check on pull request after pull request,
 * with exit code 1 and nothing said. So a job installs the one pinned Go, and no go.mod asks for more.
 */

/** A go.mod's `go` line: the least Go version it builds with, or null when it has none. */
export function goDirective(mod: string): string | null {
  return mod.match(/^go\s+(\d+(?:\.\d+){0,2})\s*$/m)?.[1] ?? null;
}

/** A go.mod's `toolchain` line, without its `go` prefix, or null when it has none. */
export function toolchainDirective(mod: string): string | null {
  return mod.match(/^toolchain\s+go(\d+(?:\.\d+){0,2})\s*$/m)?.[1] ?? null;
}

/**
 * Compares two Go versions (1.26, 1.26.0, 1.26.11) by their numbers: below zero when `a` is older.
 * A missing patch counts as 0, so 1.26 and 1.26.0 are the same here.
 */
export function compareGoVersions(a: string, b: string): number {
  const parts = (version: string) =>
    version
      .replace(/^go/, "")
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
};
export type Job = { steps?: Step[] };

/** The Go a job installs: actions/setup-go's go-version, or cached-tool's go. Null when none. */
export function goInstalled(job: Job): string | null {
  for (const step of job.steps ?? []) {
    const uses = step.uses ?? "";
    if (/^actions\/setup-go@/.test(uses))
      return String(step.with?.["go-version"] ?? "");
    if (
      /\.github\/actions\/cached-tool$/.test(uses) &&
      step.with?.name === "go"
    )
      return String(step.with?.version ?? "");
  }
  return null;
}

/**
 * Whether a job runs Go: go test itself, or a command that runs scripts/flaky-tests-runners.test.ts
 * (the suite's shards, `bun run test:ci`; the guards; the changed tests; the file by name).
 */
export const RUNS_GO =
  /\bgo test\b|\btest:ci\b|guards-on-tip\.ts run\b|scripts\/ci-run-tests\.ts\b|flaky-tests-runners\.test\.ts\b/;

export function runsGo(job: Job): boolean {
  return (job.steps ?? []).some((step) => RUNS_GO.test(step.run ?? ""));
}

/**
 * What is wrong with one job's Go, or null: a job that runs Go installs the pinned Go, and every
 * go.mod asks for no more than it.
 */
export function goProblem(
  where: string,
  job: Job,
  pin: string,
  mods: Record<string, string>,
): string | null {
  if (!runsGo(job)) return null;
  const installed = goInstalled(job);
  if (installed === null)
    return `${where} runs Go but installs none, so it takes the runner image's: install Go ${pin} (.github/actions/cached-tool, name go)`;
  if (installed !== pin)
    return `${where} installs Go ${installed}, not the pinned ${pin}`;
  for (const [file, mod] of Object.entries(mods)) {
    for (const wants of [goDirective(mod), toolchainDirective(mod)]) {
      if (wants && compareGoVersions(installed, wants) < 0)
        return `${where} installs Go ${installed}, older than the go ${wants} that ${file} asks for`;
    }
  }
  return null;
}
