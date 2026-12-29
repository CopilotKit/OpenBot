/**
 * ONE BUN. Every place the repository names a Bun version names the same one: the `packageManager`
 * in package.json. That is CI's pin (.github/actions/setup-bun/bun.sh, which every workflow and
 * action installs Bun through, with each runner's zip SHA-256 beside it), Renovate's constraint, every
 * oven/bun image (by tag and digest, never a floating tag or a bare digest), and every Bun release
 * download. A pin left behind on an upgrade runs that job, image or install on the old Bun while the
 * rest moved on, and nothing else notices: an upgrade from 1.4.3 to 1.4.5 touched about fifty lines.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const SKIP_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "target",
  "fixtures",
  ".turbo",
  "test-results",
  "playwright-report",
]);
const SKIP_FILES = new Set(["bun.lock", "CHANGELOG.md", "bun-pins.test.ts"]);
const TEXT =
  /(\.(ya?ml|json|ts|tsx|sh|ps1|toml|txt)|Dockerfile[\w.-]*|Containerfile)$/;

function files(at: string, out: string[] = []): string[] {
  for (const name of readdirSync(at)) {
    if (
      SKIP_DIRECTORIES.has(name) ||
      SKIP_FILES.has(name) ||
      name.endsWith(".fixture.ts")
    )
      continue;
    const path = join(at, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) files(path, out);
    else if (TEXT.test(name) && stat.size < 2_000_000) out.push(path);
  }
  return out;
}

const { packageManager } = JSON.parse(
  readFileSync(join(ROOT, "package.json"), "utf8"),
);
const BUN = /^bun@(\d+\.\d+\.\d+)$/.exec(packageManager)?.[1] ?? "";
const escaped = BUN.replaceAll(".", "\\.");
/** An image of this Bun, any variant, pinned by digest: oven/bun:1.4.5-slim@sha256:... */
const IMAGE = new RegExp(`^${escaped}(-[a-z0-9]+)?@sha256:[a-f0-9]{64}$`);

/** Every Bun version named outside package.json, as "file:line: what it says". */
function pins(): { at: string; says: string; ok: boolean }[] {
  const found: { at: string; says: string; ok: boolean }[] = [];
  for (const path of files(ROOT)) {
    const lines = readFileSync(path, "utf8").split("\n");
    const at = (index: number) => `${relative(ROOT, path)}:${index + 1}`;
    lines.forEach((line, index) => {
      for (const match of line.matchAll(/\bbun-version:\s*["']?([^\s"'#]+)/g))
        found.push({
          at: at(index),
          says: `bun-version ${match[1]}`,
          ok: match[1] === BUN,
        });
      // CI's one pin (.github/actions/setup-bun/bun.sh, which every job installs Bun through).
      for (const match of line.matchAll(/^VERSION=["']?([^\s"'#]+)/g))
        if (path.endsWith("/.github/actions/setup-bun/bun.sh"))
          found.push({
            at: at(index),
            says: `bun.sh VERSION=${match[1]}`,
            ok: match[1] === BUN,
          });
      if (/uses:\s*oven-sh\/setup-bun@/.test(line)) {
        const step = lines.slice(index + 1, index + 8).join("\n");
        if (!/\bbun-version:/.test(step))
          found.push({
            at: at(index),
            says: "setup-bun with no bun-version",
            ok: false,
          });
      }
      for (const match of line.matchAll(/\boven\/bun([:@][^\s"'`)]+)/g)) {
        const reference = match[1] ?? "";
        const tag = reference.startsWith(":") ? reference.slice(1) : "";
        // A reference built from a variable (`oven/bun:${version}`) is checked where it is set.
        if (tag.startsWith("$")) continue;
        found.push({
          at: at(index),
          says: `oven/bun${reference}`,
          ok: IMAGE.test(tag),
        });
      }
      // A Bun release downloaded by hand: a release asset, or Bun's install script given a version.
      const install = /\b(curl|wget)\b.*bun\.sh\/install/.test(line);
      for (const match of line.matchAll(
        /(releases\/download\/|["'\s])bun-v(\d+\.\d+\.\d+)\b/g,
      ))
        if (match[1] === "releases/download/" || install)
          found.push({
            at: at(index),
            says: `bun-v${match[2]}`,
            ok: match[2] === BUN,
          });
      if (install && !/\bbun-v\d/.test(line))
        found.push({
          at: at(index),
          says: "bun.sh/install with no version",
          ok: false,
        });
      if (/"packageManager":\s*"bun@/.test(line))
        found.push({
          at: at(index),
          says: line.trim(),
          ok: line.includes(`"bun@${BUN}"`),
        });
    });
  }
  return found;
}

test("package.json names one exact Bun", () => {
  expect(BUN).toMatch(/^\d+\.\d+\.\d+$/);
});

test("every Bun pin names the Bun package.json names", () => {
  const all = pins();
  // The scan finds the pins it is meant to: if it found none, it would pass on anything. CI's Bun
  // is pinned once, in setup-bun's bun.sh.
  expect(
    all
      .filter((pin) => pin.says.startsWith("bun.sh VERSION="))
      .map((pin) => pin.at.replace(/:\d+$/, "")),
  ).toEqual([".github/actions/setup-bun/bun.sh"]);
  expect(all.some((pin) => pin.says.startsWith("oven/bun:"))).toBe(true);
  expect(
    all.filter((pin) => !pin.ok).map((pin) => `${pin.at}: ${pin.says}`),
  ).toEqual([]);
});

test("Renovate holds bun to the same version", () => {
  const renovate = JSON.parse(
    readFileSync(join(ROOT, "renovate.json"), "utf8"),
  );
  expect(renovate.constraints?.bun).toBe(BUN);
});
