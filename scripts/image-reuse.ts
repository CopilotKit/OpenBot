#!/usr/bin/env bun
/**
 * Which Bot images a build can take from an earlier build instead of building again, for
 * .github/workflows/images.yml.
 *
 * A release used to build every Bot image from its commit even when nothing the image is made of had
 * changed since main built it, so it shipped bytes no earlier run had produced, and spent its build
 * minutes doing it. Build once, promote by digest, is how the projects that ship most images release
 * them: Kubernetes promotes the digest its staging build made (kpromo: verify provenance, copy by
 * digest, sign the promotion), and Sentry's Craft retags the image CI built for the commit.
 *
 * For each image this finds the newest commit on the first-parent line back from <commit> that has a
 * `sha-<commit>` tag, and reuses that tag's digest only when all of these hold:
 * - its build provenance verifies (`gh attestation verify`): signed by this repository's images.yml,
 *   run from main or a release branch, never a pull request's or a feature branch's workflow;
 * - the commit the provenance names is an ancestor of <commit>, and nothing the image's Dockerfile
 *   reads has changed between the two (the Dockerfile itself, every COPY and ADD source, the context's
 *   .dockerignore, and images.yml and push-image, which hold the build's settings);
 * - the build is at most REUSE_MAX_AGE_DAYS old (default 7), so base images and unpinned packages are
 *   picked up again at least that often;
 * - it carries both architectures.
 * Anything else, a Dockerfile this cannot follow included, builds as before, and says why.
 *
 * Usage: bun scripts/image-reuse.ts <commit> <repository prefix>
 *   e.g. bun scripts/image-reuse.ts "$GITHUB_SHA" ghcr.io/copilotkit/openbot
 * Env: GITHUB_REPOSITORY (owner/name), IMAGES (a JSON list, else .github/published-images.json),
 *   GH_TOKEN for `gh`, REUSE_MAX_AGE_DAYS. Writes `build` (a JSON list of images) and `reuse` (a JSON
 *   list of {image, repository, digest, commit, tag}) to $GITHUB_OUTPUT, and a table to the summary.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fetchWithRetry } from "./fetch-retry";
import { GH } from "./gh";

/** Files every image's build reads besides its Dockerfile's sources. */
export const ALWAYS_INPUTS = [
  ".dockerignore",
  ".github/workflows/images.yml",
  ".github/actions/push-image",
];
export const PROVENANCE = "https://slsa.dev/provenance/v1";
const ARCHITECTURES = ["amd64", "arm64"];
/** How far back the first-parent line is searched for a build. */
const MAX_CANDIDATES = 40;
/** How many builds are verified before building instead. */
const MAX_VERIFIED = 3;

/**
 * The paths a Dockerfile copies from the build context, as git pathspecs, with the Dockerfile and
 * ALWAYS_INPUTS; or null when it reads the context in a way this cannot list (the whole context, a
 * heredoc, a remote ADD, a bind mount, a variable, a non-default escape character), so the image is
 * always built.
 */
export function dockerfileInputs(
  text: string,
  dockerfile: string,
): string[] | null {
  if (/^#\s*escape\s*=/im.test(text)) return null;
  const lines: string[] = [];
  let current = "";
  for (const raw of text.split("\n")) {
    if (!current && /^\s*#/.test(raw)) continue;
    if (/\\\s*$/.test(raw)) {
      current += `${raw.replace(/\\\s*$/, "")} `;
      continue;
    }
    if (current && /^\s*#/.test(raw)) continue;
    lines.push(current + raw);
    current = "";
  }
  if (current) lines.push(current);
  const sources = new Set<string>();
  for (const line of lines) {
    const match = /^\s*(\w+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const instruction = match[1].toUpperCase();
    const rest = match[2].trim();
    if (instruction === "RUN") {
      // A bind mount of the build context reads files no COPY names.
      for (const mount of rest.matchAll(/--mount=(\S+)/g))
        if (
          /(^|,)type=bind(,|$)/.test(mount[1]) &&
          !/(^|,)from=/.test(mount[1])
        )
          return null;
      continue;
    }
    if (instruction !== "COPY" && instruction !== "ADD") continue;
    if (rest.includes("<<")) return null;
    let args: string[];
    let body = rest;
    const flags: string[] = [];
    while (/^--\S+/.test(body)) {
      const flag = /^(--\S+)\s*/.exec(body);
      if (!flag) break;
      flags.push(flag[1]);
      body = body.slice(flag[0].length);
    }
    if (flags.some((flag) => flag.startsWith("--from="))) continue;
    if (body.startsWith("[")) {
      try {
        args = JSON.parse(body) as string[];
      } catch {
        return null;
      }
    } else {
      args = body.split(/\s+/).filter(Boolean);
    }
    if (args.length < 2) return null;
    for (const source of args.slice(0, -1)) {
      if (source.includes("$")) return null;
      if (
        instruction === "ADD" &&
        /^[a-z][a-z0-9+.-]*:\/\/|^git@/i.test(source)
      )
        return null;
      const path = source.replace(/^\.\//, "").replace(/\/+$/, "");
      if (
        !path ||
        path === "." ||
        path.startsWith("/") ||
        path.split("/").includes("..")
      )
        return null;
      sources.add(path);
    }
  }
  return [dockerfile, ...ALWAYS_INPUTS, ...[...sources].sort()];
}

type Git = (...args: string[]) => { ok: boolean; out: string };
export const git =
  (cwd: string): Git =>
  (...args) => {
    const run = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    return { ok: run.exitCode === 0, out: run.stdout.toString().trim() };
  };

/**
 * The commits whose build of an image is the same as <commit>'s would be: the first-parent line back
 * from <commit> to the newest commit on it that changed one of the inputs, both ends included.
 */
export function candidates(
  run: Git,
  commit: string,
  inputs: string[],
  max = MAX_CANDIDATES,
): string[] {
  const line = run("rev-list", "--first-parent", `--max-count=${max}`, commit)
    .out.split("\n")
    .filter(Boolean);
  const changed = run(
    "log",
    "--first-parent",
    "-1",
    "--format=%H",
    commit,
    "--",
    ...inputs,
  ).out;
  const found: string[] = [];
  for (const each of line) {
    found.push(each);
    if (each === changed) break;
  }
  return found;
}

/** Whether a build of <from> made the same image <commit> would: an ancestor, its inputs unchanged. */
export function sameInputs(
  run: Git,
  from: string,
  commit: string,
  inputs: string[],
): boolean {
  if (!/^[0-9a-f]{40}$/.test(from)) return false;
  if (!run("merge-base", "--is-ancestor", from, commit).ok) return false;
  return run("diff", "--quiet", from, commit, "--", ...inputs).ok;
}

/** The fields of a verified attestation this decides on, as `gh attestation verify --format json` gives them. */
export interface Verified {
  verificationResult: {
    statement: {
      predicateType: string;
      subject?: { digest?: Record<string, string> }[];
    };
    signature: {
      certificate: {
        sourceRepositoryRef?: string;
        sourceRepositoryDigest?: string;
        buildSignerURI?: string;
      };
    };
    verifiedTimestamps?: { timestamp: string }[];
  };
}

/**
 * Why a verified provenance is not one to reuse, or null when it is: images.yml of this repository,
 * run from main or a release branch (never a release PR's own branch), no older than the limit.
 */
export function provenanceProblem(
  result: Verified,
  repository: string,
  now: Date,
  maxAgeDays: number,
): string | null {
  const { statement, signature, verifiedTimestamps } =
    result.verificationResult;
  const cert = signature.certificate;
  if (statement.predicateType !== PROVENANCE)
    return `is a ${statement.predicateType} attestation`;
  const signer = `https://github.com/${repository}/.github/workflows/images.yml@`;
  if (!cert.buildSignerURI?.startsWith(signer))
    return `was built by ${cert.buildSignerURI}`;
  const ref = cert.sourceRepositoryRef ?? "";
  if (
    !(
      ref === "refs/heads/main" ||
      (ref.startsWith("refs/heads/release/") &&
        !ref.startsWith("refs/heads/release/publish/"))
    )
  )
    return `was built from ${ref || "no ref"}`;
  const times = (verifiedTimestamps ?? [])
    .map((each) => Date.parse(each.timestamp))
    .filter(Number.isFinite);
  if (!times.length) return "has no verified time";
  const days = (now.getTime() - Math.min(...times)) / 86_400_000;
  if (days > maxAgeDays)
    return `is ${days.toFixed(1)} days old, past the ${maxAgeDays}-day limit`;
  return null;
}

// --- The registry, read through its own API (the OCI distribution spec), anonymous or with a token.

const ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
].join(", ");

async function registryToken(
  host: string,
  name: string,
): Promise<string | undefined> {
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  const headers: Record<string, string> = token
    ? { Authorization: `Basic ${btoa(`token:${token}`)}` }
    : {};
  for (const auth of token ? [headers, {}] : [{}]) {
    const response = await fetchWithRetry(
      `https://${host}/token?scope=repository:${name}:pull&service=${host}`,
      { headers: auth },
    );
    if (response.ok)
      return ((await response.json()) as { token?: string }).token;
  }
  return undefined;
}

/** The index a tag names, with its digest, or null when the tag does not exist. */
export async function readIndex(
  repository: string,
  tag: string,
): Promise<{ digest: string; platforms: string[] } | null> {
  const [host, ...rest] = repository.split("/");
  const name = rest.join("/");
  const token = await registryToken(host, name);
  const response = await fetchWithRetry(
    `https://${host}/v2/${name}/manifests/${tag}`,
    {
      headers: {
        Accept: ACCEPT,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    },
  );
  if (response.status === 404) return null;
  if (!response.ok)
    throw new Error(
      `${repository}:${tag}: the registry answered ${response.status}`,
    );
  // The digest of the bytes as served, which is what a pull by digest checks, never a header alone.
  const body = new Uint8Array(await response.arrayBuffer());
  const digest = `sha256:${new Bun.CryptoHasher("sha256").update(body).digest("hex")}`;
  const said = response.headers.get("docker-content-digest");
  if (said && said !== digest)
    throw new Error(
      `${repository}:${tag}: the registry's digest ${said} is not its bytes' ${digest}`,
    );
  const index = JSON.parse(new TextDecoder().decode(body)) as {
    manifests?: { platform?: { os?: string; architecture?: string } }[];
  };
  const platforms = (index.manifests ?? [])
    .filter((each) => each.platform?.os === "linux")
    .map((each) => each.platform?.architecture ?? "");
  return { digest, platforms };
}

/**
 * The first verification runs alone: `gh` sets up its Sigstore trust cache on first use, and sixteen
 * first uses at once on a fresh runner fail with "no valid Sigstore verifiers could be initialized"
 * (seen on CI, 11 Dec 2026). The rest run side by side once it is warm.
 */
let first: Promise<unknown> | undefined;
function verify(
  repository: string,
  image: string,
  digest: string,
): Promise<Verified[]> {
  if (first)
    return first
      .catch(() => undefined)
      .then(() => verifyNow(repository, image, digest));
  const call = verifyNow(repository, image, digest);
  first = call;
  return call;
}

async function verifyNow(
  repository: string,
  image: string,
  digest: string,
): Promise<Verified[]> {
  const run = Bun.spawn(
    [
      ...GH,
      "attestation",
      "verify",
      `oci://${image}@${digest}`,
      "--repo",
      repository,
      "--signer-workflow",
      `${repository}/.github/workflows/images.yml`,
      "--predicate-type",
      PROVENANCE,
      "--format",
      "json",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  if (code !== 0)
    throw new Error(stderr.trim().split("\n").at(-1) || "did not verify");
  return JSON.parse(stdout) as Verified[];
}

export interface Reuse {
  image: string;
  repository: string;
  digest: string;
  commit: string;
  tag: string;
}
type Decision = { reuse: Reuse } | { build: string };

async function decide(
  image: string,
  commit: string,
  prefix: string,
  repository: string,
  run: Git,
  root: string,
  maxAgeDays: number,
): Promise<Decision> {
  const dockerfile = `${image}/Dockerfile`;
  const inputs = dockerfileInputs(
    readFileSync(join(root, dockerfile), "utf8"),
    dockerfile,
  );
  if (!inputs)
    return {
      build: "its Dockerfile reads the build context in a way this cannot list",
    };
  const target = `${prefix}-${image}`;
  const reasons: string[] = [];
  let verified = 0;
  for (const candidate of candidates(run, commit, inputs)) {
    const index = await readIndex(target, `sha-${candidate}`);
    if (!index) continue;
    const short = candidate.slice(0, 12);
    const missing = ARCHITECTURES.filter(
      (arch) => !index.platforms.includes(arch),
    );
    if (missing.length) {
      reasons.push(`sha-${short} lacks ${missing.join(", ")}`);
      continue;
    }
    if (verified++ >= MAX_VERIFIED) break;
    let results: Verified[];
    try {
      results = await verify(repository, target, index.digest);
    } catch (error) {
      reasons.push(`sha-${short}'s provenance: ${(error as Error).message}`);
      continue;
    }
    const why: string[] = [];
    for (const result of results) {
      const problem = provenanceProblem(
        result,
        repository,
        new Date(),
        maxAgeDays,
      );
      const from =
        result.verificationResult.signature.certificate
          .sourceRepositoryDigest ?? "";
      if (problem) why.push(problem);
      else if (!sameInputs(run, from, commit, inputs))
        why.push(`was built from ${from.slice(0, 12)}, whose inputs differ`);
      else
        return {
          reuse: {
            image,
            repository: target,
            digest: index.digest,
            commit: from,
            tag: `sha-${candidate}`,
          },
        };
    }
    reasons.push(`sha-${short} ${why.join("; ") || "has no provenance"}`);
  }
  return {
    build: reasons.length
      ? reasons.join("; ")
      : "no earlier build of the same inputs",
  };
}

async function main() {
  const [commit, prefix] = process.argv.slice(2);
  if (!/^[0-9a-f]{40}$/.test(commit ?? "") || !prefix)
    throw new Error(
      "usage: bun scripts/image-reuse.ts <commit> <repository prefix>",
    );
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error("GITHUB_REPOSITORY is not set");
  const root = process.cwd();
  const images = JSON.parse(
    process.env.IMAGES ||
      readFileSync(join(root, ".github/published-images.json"), "utf8"),
  ) as string[];
  const maxAgeDays = Number(process.env.REUSE_MAX_AGE_DAYS || 7);
  const run = git(root);
  const decisions = await Promise.all(
    images.map(async (image): Promise<[string, Decision]> => {
      try {
        return [
          image,
          await decide(
            image,
            commit,
            prefix,
            repository,
            run,
            root,
            maxAgeDays,
          ),
        ];
      } catch (error) {
        return [image, { build: (error as Error).message }];
      }
    }),
  );
  const build: string[] = [];
  const reuse: Reuse[] = [];
  const rows = ["| image | | why |", "| --- | --- | --- |"];
  for (const [image, decision] of decisions) {
    if ("reuse" in decision) {
      reuse.push(decision.reuse);
      rows.push(
        `| ${image} | reused | ${decision.reuse.tag}, built from ${decision.reuse.commit.slice(0, 12)}: \`${decision.reuse.digest}\` |`,
      );
    } else {
      build.push(image);
      rows.push(`| ${image} | built | ${decision.build} |`);
      console.log(`::notice title=${image} is built::${decision.build}`);
    }
  }
  console.log(rows.join("\n"));
  const output = process.env.GITHUB_OUTPUT;
  if (output)
    appendFileSync(
      output,
      `build=${JSON.stringify(build)}\nreuse=${JSON.stringify(reuse)}\n`,
    );
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary && existsSync(summary))
    appendFileSync(summary, `### Bot images\n\n${rows.join("\n")}\n`);
}

if (import.meta.main) {
  main().catch((error) => {
    console.log(`::error::${(error as Error).message}`);
    process.exit(1);
  });
}
