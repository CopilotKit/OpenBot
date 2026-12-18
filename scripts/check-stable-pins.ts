/**
 * Every dependency OpenBot ships on is a stable release, unless it has a dated exception.
 *
 * WHY. OpenBot ran for three weeks on CopilotKit Intelligence 0.17.0-rc.4 after 0.17.0 shipped,
 * and for nine days on a CopilotKit runtime canary after 1.91.0 carried the one change it was taken
 * for. Each was taken on purpose, for a fix not yet released, and nothing said when the reason had
 * gone. A pre-release is a version nobody else runs, so it is allowed only with a reason and a
 * date, in prerelease-pins.json, and the date running out fails CI the same day. The back end runs
 * the same check on its own pins.
 *
 * WHAT IS CHECKED. The version each package.json OpenBot builds from asks for (dependencies,
 * devDependencies, optionalDependencies, peerDependencies and overrides), and the Intelligence CLI
 * OpenBot Desktop bundles (desktop/intelligence-cli.json). A version is a pre-release when it has a
 * pre-release part (`1.88.1-canary.x`, `0.17.0-rc.4`), or is a dist-tag (`next`, `canary`), or a
 * git, URL or preview (pkg.pr.new) source. The example Bots under examples/ are left out: each
 * stands in for somebody else's agent and pins what its framework ships. So are test fixtures.
 *
 * An exception names the package and the exact version, says why, and runs `until` a date no more
 * than 30 days ahead. One that has run out fails, and so does one that no longer matches a pin.
 *
 * `bun scripts/check-stable-pins.ts` from the repository root.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export type Pin = { file: string; name: string; version: string };
export type Exception = {
  name: string;
  version: string;
  why: string;
  /** The last day it holds, `YYYY-MM-DD`. */
  until: string;
};

/** The longest an exception may run. Long enough for an upstream release, short enough to be seen. */
export const LONGEST_EXCEPTION_DAYS = 30;

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

/** Whether a version a manifest asks for is anything but a stable release or a range of them. */
export function isPrerelease(version: string): boolean {
  const asked = version.trim();
  // Workspace and local links are this repository's own code.
  if (/^(workspace:|file:|link:|portal:)/.test(asked)) return false;
  // An alias is judged by the version it names.
  const alias = /^npm:(?:@[^/]+\/)?[^@]+@(.+)$/.exec(asked);
  if (alias?.[1]) return isPrerelease(alias[1]);
  // Git, a URL, a preview build or a tarball is no release at all.
  if (/^(git|git\+[a-z]+|https?|github):/.test(asked) || asked.includes("/"))
    return true;
  // Every part of a range: `^1.2.3`, `>=1.91.0 <2`, `1.x || 2.x`, `*`.
  const parts = asked
    .split(/\s*\|\|\s*|\s+/)
    .map((part) => part.replace(/^[\^~<>=v]+/, ""))
    .filter((part) => part !== "" && part !== "-");
  if (parts.length === 0) return false;
  return parts.some((part) => {
    if (part === "*" || part === "latest" || /^[0-9xX*]+$/.test(part))
      return false;
    // A version: stable when it has no pre-release part (build metadata after `+` is fine).
    if (/^\d+(\.(\d+|[xX*]))?(\.(\d+|[xX*]))?(\+[0-9A-Za-z.-]+)?$/.test(part))
      return false;
    // Anything else is a pre-release part (`1.2.3-rc.1`) or a dist-tag (`next`, `canary`).
    return true;
  });
}

/** The pins of one package.json. */
export function pinsOfManifest(file: string, text: string): Pin[] {
  const manifest = JSON.parse(text) as Record<string, unknown>;
  const pins: Pin[] = [];
  for (const field of DEPENDENCY_FIELDS) {
    const deps = manifest[field];
    if (!deps || typeof deps !== "object") continue;
    for (const [name, version] of Object.entries(deps))
      if (typeof version === "string") pins.push({ file, name, version });
  }
  // Overrides, nested or not: `{ "a": "1.0.0" }`, `{ "a": { "b": "1.0.0", ".": "2.0.0" } }`.
  const walk = (value: unknown, name: string) => {
    if (typeof value === "string") pins.push({ file, name, version: value });
    else if (value && typeof value === "object")
      for (const [key, inner] of Object.entries(value))
        walk(inner, key === "." ? name : key);
  };
  for (const field of ["overrides", "resolutions"]) {
    const overrides = manifest[field];
    if (overrides && typeof overrides === "object")
      for (const [name, value] of Object.entries(overrides)) walk(value, name);
  }
  return pins;
}

/** The Intelligence CLI OpenBot Desktop bundles: a version, or the URL of a build. */
export function pinsOfDesktopCli(file: string, text: string): Pin[] {
  const { cli } = JSON.parse(text) as { cli?: string };
  return cli
    ? [{ file, name: "copilotkit (Intelligence CLI)", version: cli }]
    : [];
}

export type Finding = { line: string };

/** What is wrong, one sentence each; nothing when every pin is stable or excepted in time. */
export function check(
  pins: readonly Pin[],
  exceptions: readonly Exception[],
  today: string,
): Finding[] {
  const findings: Finding[] = [];
  const used = new Set<Exception>();
  const latest = addDays(today, LONGEST_EXCEPTION_DAYS);
  for (const pin of pins) {
    if (!isPrerelease(pin.version)) continue;
    const exception = exceptions.find(
      (candidate) =>
        candidate.name === pin.name && candidate.version === pin.version,
    );
    if (!exception) {
      findings.push({
        line: `${pin.file}: ${pin.name} is pinned to ${pin.version}, a pre-release. Move it to a stable release, or add it to prerelease-pins.json with why and until (at most ${LONGEST_EXCEPTION_DAYS} days).`,
      });
      continue;
    }
    used.add(exception);
  }
  for (const exception of exceptions) {
    const name = `${exception.name}@${exception.version}`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(exception.until))
      findings.push({
        line: `prerelease-pins.json: ${name} has no until date (YYYY-MM-DD).`,
      });
    else if (exception.until < today)
      findings.push({
        line: `prerelease-pins.json: the exception for ${name} ran out on ${exception.until}. Move it to a stable release, or renew it with a new reason.`,
      });
    else if (exception.until > latest)
      findings.push({
        line: `prerelease-pins.json: the exception for ${name} runs to ${exception.until}, more than ${LONGEST_EXCEPTION_DAYS} days ahead.`,
      });
    if (!exception.why?.trim())
      findings.push({
        line: `prerelease-pins.json: the exception for ${name} says no why.`,
      });
    if (!used.has(exception))
      findings.push({
        line: `prerelease-pins.json: nothing is pinned to ${name} any more. Remove the exception.`,
      });
  }
  return findings;
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const SKIP = new Set(["node_modules", ".git", "examples", "target", "dist"]);

/** The manifests OpenBot builds from. */
export function shippedManifests(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
        const path = join(dir, entry.name);
        if (/(^|\/)(fixtures?|test-fixtures)(\/|$)/.test(relative(root, path)))
          continue;
        walk(path);
      } else if (entry.name === "package.json")
        files.push(relative(root, join(dir, entry.name)));
    }
  };
  walk(root);
  return files.sort();
}

/** Every pin OpenBot ships on: each manifest's, and the Intelligence CLI Desktop bundles. */
export function shippedPins(root: string): Pin[] {
  return [
    ...shippedManifests(root).flatMap((file) =>
      pinsOfManifest(file, readFileSync(join(root, file), "utf8")),
    ),
    ...pinsOfDesktopCli(
      "desktop/intelligence-cli.json",
      readFileSync(join(root, "desktop/intelligence-cli.json"), "utf8"),
    ),
  ];
}

if (import.meta.main) {
  const root = process.cwd();
  const pins = shippedPins(root);
  // `--list`: the pins as JSON, for the monthly check that each is current with its upstream
  // (scripts/behind-upstream.ts), so that check reads pins the way this one does.
  if (process.argv.includes("--list")) {
    console.log(JSON.stringify(pins, null, 2));
    process.exit(0);
  }
  const { exceptions } = JSON.parse(
    readFileSync(join(root, "prerelease-pins.json"), "utf8"),
  ) as { exceptions: Exception[] };
  const findings = check(
    pins,
    exceptions,
    new Date().toISOString().slice(0, 10),
  );
  for (const finding of findings) console.log(`::error::${finding.line}`);
  if (findings.length > 0) process.exit(1);
  console.log(`${pins.length} pins, every one stable or excepted in time.`);
}
