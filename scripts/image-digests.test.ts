/**
 * Every container image OpenBot ships or runs is pinned by digest.
 *
 * A tag is a label its publisher can move. `pgvector/pgvector:pg17` went from pgvector 0.8 on
 * Debian 12 to pgvector 1.0 on Debian 13 under every OpenBot Desktop and Compose install, with no
 * change in this repository, and Debian 13 ships none of the old IANA zone names: PostgreSQL refused
 * "Asia/Calcutta" and a person's usage page failed (11 December 2026). Docker's build guide ("Pin
 * base image versions", docs.docker.com/build/building/best-practices) and Renovate ("Digest
 * Pinning", docs.renovatebot.com/docker) both say to pin a digest and take each new one as a pull
 * request, which renovate.json does. This holds every reference in Compose, the Dockerfiles and the
 * workflows to a digest, so the next floating one goes red here instead of moving under people.
 *
 * Not held here: OpenBot's own images, which a release pins by digest (`see-backend-images.env`,
 * desktop-images.json), and the Bot images Compose builds from these Dockerfiles on the machine
 * (`…-agent-langgraph-agui:latest`).
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");

/** `name:tag@sha256:<64 hex>` or `name@sha256:<64 hex>`. */
const DIGEST = /@sha256:[0-9a-f]{64}$/;

/** A reference Compose builds here or a release pins elsewhere, not a third party's. */
function ours(reference: string): boolean {
  return (
    /^ghcr\.io\/copilotkit\/openbot(?:-[a-z-]+)?:\$\{/.test(reference) ||
    /^\$\{COMPOSE_PROJECT_NAME:-openbot\}-agent-[a-z-]+:latest$/.test(reference)
  );
}

/** What an `image:` runs: the value, or for `${VAR:-default}` the default. */
function runs(value: string): string {
  let reference = value.trim().replace(/^["']|["']$/g, "");
  const fallback = /^\$\{[A-Z_]+:-(.+)\}$/.exec(reference);
  if (fallback?.[1]) reference = fallback[1];
  return reference;
}

function walk(dir: string, keep: (path: string) => boolean): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      ["node_modules", ".git", "target", "scratchpad", "dist"].includes(
        entry.name,
      )
    )
      continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walk(path, keep));
    else if (keep(path)) found.push(path);
  }
  return found;
}

type Use = { where: string; reference: string };

export function imageUses(): Use[] {
  const uses: Use[] = [];
  const add = (path: string, index: number, reference: string) =>
    uses.push({ where: `${relative(root, path)}:${index + 1}`, reference });

  const compose = [join(root, "docker-compose.yml")];
  const workflows = walk(join(root, ".github"), (path) =>
    /\.ya?ml$/.test(path),
  );
  for (const path of [...compose, ...workflows])
    readFileSync(path, "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (/^\s*#/.test(line)) return;
        const image =
          /^\s*(?:-\s+)?(?:image|container):\s*(\S.*?)\s*(?:#.*)?$/.exec(line);
        // `*anchor` repeats one already read; `${{ … }}` is a build matrix's entry, not an image.
        if (image?.[1] && !/^[*&]|^\$\{\{/.test(image[1]))
          add(path, index, runs(image[1]));
        const anchored = /^\s*image:\s*&[\w-]+\s+(\S+)/.exec(line);
        if (anchored?.[1]) add(path, index, runs(anchored[1]));
        const docker = /uses:\s*docker:\/\/(\S+)/.exec(line);
        if (docker?.[1]) add(path, index, docker[1]);
      });

  const dockerfiles = walk(
    root,
    (path) =>
      /(^|\/)Dockerfile(\.[\w-]+)?$/.test(path) &&
      !/\/(tests?|fixtures|test-fixtures)\//.test(path),
  );
  for (const path of dockerfiles) {
    const stages = new Set<string>();
    readFileSync(path, "utf8")
      .split("\n")
      .forEach((line, index) => {
        // The BuildKit frontend a `# syntax=` line pulls is an image too.
        const syntax = /^#\s*syntax=(\S+)/.exec(line);
        if (syntax?.[1]) add(path, index, syntax[1]);
        const from =
          /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(
            line,
          );
        if (!from?.[1]) return;
        const base = from[1];
        if (from[2]) stages.add(from[2].toLowerCase());
        if (
          base === "scratch" ||
          stages.has(base.toLowerCase()) ||
          base.includes("${")
        )
          return;
        add(path, index, base);
      });
  }
  return uses;
}

describe("container images", () => {
  test("the rule tells a pinned reference from a moving one", () => {
    const digest = `@sha256:${"a".repeat(64)}`;
    for (const pinned of [
      `busybox:1.37${digest}`,
      `pgvector/pgvector:1.0.0-pg17-trixie${digest}`,
      `ghcr.io/a/b${digest}`,
    ])
      expect(DIGEST.test(pinned)).toBe(true);
    for (const moving of [
      "pgvector/pgvector:pg17",
      "busybox:1.37",
      "python:3.12-slim",
      `busybox${digest.slice(0, 20)}`,
    ])
      expect(DIGEST.test(moving)).toBe(false);
    // Compose's own `${VAR:-default}`, not a template literal.
    const withDefault = ["$", "{PICKED_HARNESS_IMAGE:-busybox:1.37}"].join("");
    expect(runs(withDefault)).toBe("busybox:1.37");
  });

  test("every image Compose, a Dockerfile or a workflow runs is pinned by digest", () => {
    const uses = imageUses();
    // Compose's database and its three stand-ins, and the fourteen Bot images' bases at least.
    expect(uses.length).toBeGreaterThan(15);
    expect(
      uses.find((use) => use.reference.startsWith("pgvector/pgvector:")),
    ).toBeDefined();
    const floating = uses.filter(
      (use) => !ours(use.reference) && !DIGEST.test(use.reference),
    );
    expect(floating).toEqual([]);
  });
});
