/**
 * scripts/release-manifests.sh: the release manifests of every release CI's release policy names
 * (release-policy.json, upgrade.fromVersions), fetched with ONE request of the Actions token's REST
 * hour however many releases it names. On 12 Dec 2026 it was a `gh release download` each, 76 REST
 * requests and 38 GraphQL points for 38 releases on every run that checked the policy (every push to
 * main, and every pull request that runs everything), about half the token's hour on a busy night.
 *
 * Run against a stand-in `gh` that answers the releases list as GitHub's API does and counts each
 * request, and a local server for the release downloads (github.com, which is not the API).
 */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// It starts the script and curl (scripts/test-timeouts.ts): 5x its slowest test, at least 15 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const SCRIPT = join(ROOT, "scripts/release-manifests.sh");

const budget = (
  JSON.parse(
    readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
  ) as Record<string, { rest: number; graphql: number }>
)["release manifests, however many releases"];

/** 40 releases, as the releases list pages them (100 a page): the even ones attached a manifest. */
const TAGS = Array.from({ length: 40 }, (_, i) => `v1.0.${i}`);
const withManifest = (tag: string) => Number(tag.split(".")[2]) % 2 === 0;

let server: ReturnType<typeof Bun.serve>;
let downloads = 0;
let root: string;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      downloads++;
      const tag = new URL(request.url).pathname.match(
        /\/releases\/download\/([^/]+)\/release-manifest\.json$/,
      )?.[1];
      return tag && withManifest(tag)
        ? Response.json({ version: tag })
        : new Response("Not Found", { status: 404 });
    },
  });
  root = mkdtempSync(join(tmpdir(), "openbot-release-manifests-"));
});

afterAll(() => {
  server.stop(true);
  rmSync(root, { recursive: true, force: true });
});

/** The releases list, one page, as `gh api --paginate --slurp` prints it. */
function releasesPages(): unknown[] {
  return [
    TAGS.map((tag, i) => ({
      tag_name: tag,
      draft: false,
      assets: [
        {
          name: "openbot-desktop.dmg",
          browser_download_url: "http://127.0.0.1:1/never",
        },
        ...(withManifest(tag)
          ? [
              {
                name: "release-manifest.json",
                browser_download_url: `http://127.0.0.1:${server.port}/CopilotKit/OpenBot/releases/download/${tag}/release-manifest.json`,
              },
            ]
          : []),
      ],
      id: i,
    })),
  ];
}

async function run(options: { listFails?: boolean; versions: string[] }) {
  const dir = mkdtempSync(join(root, "case-"));
  const bin = join(dir, "bin");
  const out = join(dir, "manifests");
  const calls = join(dir, "calls");
  const pages = join(dir, "pages.json");
  writeFileSync(pages, JSON.stringify(releasesPages()));
  Bun.spawnSync(["mkdir", "-p", bin]);
  // Each REST request the real CLI makes is a line: one a page with --paginate (one page here).
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/bash
echo "$*" >> ${JSON.stringify(calls)}
${options.listFails ? 'echo "HTTP 403: API rate limit exceeded" >&2; exit 1' : ""}
[ "$1" = api ] && [[ "$*" == *"repos/CopilotKit/OpenBot/releases?per_page=100"* ]] || exit 1
cat ${JSON.stringify(pages)}
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const proc = Bun.spawn(["bash", SCRIPT, "CopilotKit/OpenBot", out], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      GH_ATTEMPTS: "1",
      GH_RATE_LIMIT_MAX_WAIT: "0",
    },
    stdin: new Blob([`${options.versions.join("\n")}\n`]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);
  return {
    exitCode,
    stdout,
    requests: existsSync(calls)
      ? readFileSync(calls, "utf8").split("\n").filter(Boolean)
      : [],
    // ci-reads: none (what the script it ran wrote)
    files: existsSync(out) ? readdirSync(out).sort() : [],
    read: (version: string) =>
      JSON.parse(readFileSync(join(out, `${version}.json`), "utf8")),
  };
}

describe("the release manifests CI's release policy checks", () => {
  test("every named release's manifest, with one API request however many releases there are", async () => {
    expect(budget).toEqual({ rest: 1, graphql: 0 });
    downloads = 0;
    const result = await run({ versions: TAGS });
    expect(result.exitCode).toBe(0);
    // One request: the releases list. No GraphQL, no request a release.
    expect(result.requests).toHaveLength(budget?.rest ?? 0);
    const attached = TAGS.filter(withManifest);
    expect(result.files).toEqual(attached.map((tag) => `${tag}.json`).sort());
    expect(result.read("v1.0.2")).toEqual({ version: "v1.0.2" });
    // A release that attached none is said, and asked nothing of the download server either.
    expect(result.stdout).toContain("v1.0.1 attached no release manifest.");
    expect(downloads).toBe(attached.length);
  });

  test("only the releases named are fetched", async () => {
    const result = await run({ versions: ["v1.0.4", "v9.9.9"] });
    expect(result.exitCode).toBe(0);
    expect(result.requests).toHaveLength(1);
    expect(result.files).toEqual(["v1.0.4.json"]);
    expect(result.stdout).toContain("v9.9.9 attached no release manifest.");
  });

  test("a releases list GitHub refuses fetches nothing, says so, and leaves the verdict to the policy check", async () => {
    const result = await run({ listFails: true, versions: TAGS });
    expect(result.exitCode).toBe(0);
    expect(result.files).toEqual([]);
    expect(result.stdout).toContain("::warning::");
  });

  test("CI and publishing fetch them through this script, never a release at a time", () => {
    for (const workflow of ["ci.yml", "publish-release.yml"]) {
      const text = readFileSync(
        join(ROOT, ".github/workflows", workflow),
        "utf8",
      );
      expect(text).toContain("bash scripts/release-manifests.sh");
      expect(text).not.toMatch(
        /release download[^\n]*--pattern release-manifest\.json/,
      );
    }
  });
});
