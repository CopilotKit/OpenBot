#!/usr/bin/env bun
/**
 * WHETHER A RELEASE'S OPENBOT IMAGES ARE PUBLISHED, in one place. Publish release pins them by
 * digest from here (.github/workflows/images.yml, `OpenBot images`), the release PR's `release
 * freeze` check waits here for them before the release may merge (.github/workflows/
 * release-freeze-check.yml), Release freeze's sweep asks here whether to run that check again
 * (scripts/release-freeze.ts), and Desktop upgrade reads the digests it upgrades to from here.
 *
 * Published, for a tag such as v1.2.18, means:
 * - `ghcr.io/copilotkit/openbot:<tag>` (the server and every Bot's computer) and
 *   `ghcr.io/copilotkit/openbot-supervisor:<tag>` are each a manifest list carrying linux/amd64 and
 *   linux/arm64: one holding a single architecture installs on half the machines;
 * - with `published`, also their release files, `ghcr.io/copilotkit/openbot:charts-<tag>`, and the
 *   cosign signature beside them (`sha256-<digest>.sig`). Whether that signature is OpenBot's is
 *   what scripts/release-files.sh checks with cosign before anything is read from them; here it is
 *   only whether it has been pushed yet.
 *
 * Read anonymously over the OCI distribution API (https://github.com/opencontainers/distribution-
 * spec/blob/main/spec.md): a GET of the manifest, and the registry's bearer token for a public
 * repository when it answers 401 (https://distribution.github.io/distribution/spec/auth/token/).
 * Nothing here spends GitHub API quota. A 404 is "not published yet"; a 5xx, a 408, a 429 or a
 * dropped connection is tried again.
 *
 * Usage:
 *   bun scripts/release-images.ts pin <tag> [--out <dir>] [--wait <seconds>]
 *   bun scripts/release-images.ts published <tag> [--out <dir>] [--wait <seconds>]
 * Prints `{"openbot": "ghcr.io/copilotkit/openbot@sha256:…", "supervisor": "…"}`. --out writes one
 * `{name, repository, digest}` file per image into the folder (what images.yml uploads). --wait
 * looks again every RELEASE_IMAGES_POLL seconds (30) until they are published or the time is up.
 *
 * Env: RELEASE_IMAGES_REGISTRY, the registry's base URL (https://ghcr.io; a test's stand-in).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const NAMESPACE = "ghcr.io/copilotkit";

/** The images a release pins, the name OpenBot Desktop reads each by, and what each must carry. */
export const IMAGES = [
  { name: "openbot", image: "openbot", architectures: ["amd64", "arm64"] },
  {
    name: "supervisor",
    image: "openbot-supervisor",
    architectures: ["amd64", "arm64"],
  },
] as const;

const ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

/** Not there yet, or not whole yet: worth waiting for. */
export class NotPublished extends Error {}

export type Pinned = { name: string; repository: string; digest: string };

const registry = () =>
  (process.env.RELEASE_IMAGES_REGISTRY || "https://ghcr.io").replace(/\/$/, "");

const tokens = new Map<string, string>();

/** A transient answer: the registry, or the way to it, failing for a moment. */
const transient = (status: number) =>
  status === 408 || status === 429 || status >= 500;

/**
 * One GET, tried again on a 5xx, a 408, a 429 or a dropped connection: 4 tries, 1, 2 and 4 seconds
 * apart (RELEASE_IMAGES_RETRY_DELAY scales them, for a test).
 */
async function withRetry(url: string, headers: Record<string, string>) {
  const delay = Number(process.env.RELEASE_IMAGES_RETRY_DELAY ?? 1);
  for (let attempt = 0; ; attempt++) {
    try {
      // retried: this loop, 4 tries on a 5xx, 408, 429 or dropped connection
      const response = await fetch(url, { headers });
      if (!transient(response.status) || attempt === 3) return response;
      await response.body?.cancel();
    } catch (error) {
      if (attempt === 3) throw error;
    }
    await Bun.sleep(delay * 1000 * 2 ** attempt);
  }
}

/** The bearer token a 401's `WWW-Authenticate: Bearer realm=…,service=…,scope=…` points to. */
async function token(challenge: string): Promise<string> {
  const params = Object.fromEntries(
    [...challenge.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]),
  );
  if (!/^Bearer /i.test(challenge) || !params.realm)
    throw new Error(`The registry asked for credentials: ${challenge}`);
  const url = new URL(params.realm);
  if (params.service) url.searchParams.set("service", params.service);
  if (params.scope) url.searchParams.set("scope", params.scope);
  const response = await withRetry(url.toString(), {});
  if (!response.ok)
    throw new Error(`${url.origin} gave no token (HTTP ${response.status}).`);
  const body = (await response.json()) as {
    token?: string;
    access_token?: string;
  };
  const value = body.token ?? body.access_token;
  if (!value) throw new Error(`${url.origin} gave no token.`);
  return value;
}

/** A manifest by tag or digest; undefined when the registry has none (404). */
export async function manifest(
  repository: string,
  reference: string,
): Promise<{ digest: string; body: Record<string, unknown> } | undefined> {
  const url = `${registry()}/v2/${repository}/manifests/${reference}`;
  const headers = (): Record<string, string> => {
    const bearer = tokens.get(repository);
    return bearer
      ? { accept: ACCEPT, authorization: `Bearer ${bearer}` }
      : { accept: ACCEPT };
  };
  let response = await withRetry(url, headers());
  if (response.status === 401) {
    await response.body?.cancel();
    tokens.set(
      repository,
      await token(response.headers.get("www-authenticate") ?? ""),
    );
    response = await withRetry(url, headers());
  }
  if (response.status === 404) {
    await response.body?.cancel();
    return undefined;
  }
  if (!response.ok)
    throw new Error(
      `${NAMESPACE.split("/")[0]}/${repository}:${reference}: HTTP ${response.status}`,
    );
  const text = await response.text();
  const digest =
    response.headers.get("docker-content-digest") ??
    `sha256:${new Bun.CryptoHasher("sha256").update(text).digest("hex")}`;
  return { digest, body: JSON.parse(text) as Record<string, unknown> };
}

const path = (image: string) =>
  `${NAMESPACE.replace(/^ghcr\.io\//, "")}/${image}`;

/** Each image at the tag, by digest, when every one is there with every architecture it needs. */
export async function pin(tag: string): Promise<Pinned[]> {
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(tag))
    throw new Error(`'${tag}' is not an image tag.`);
  const pinned: Pinned[] = [];
  for (const { name, image, architectures } of IMAGES) {
    const repository = `${NAMESPACE}/${image}`;
    const found = await manifest(path(image), tag);
    if (!found) throw new NotPublished(`${repository}:${tag}: not found`);
    const carried = (
      (found.body.manifests ?? []) as {
        platform?: { os?: string; architecture?: string };
      }[]
    )
      .filter((entry) => entry.platform?.os === "linux")
      .map((entry) => entry.platform?.architecture ?? "")
      .filter(Boolean);
    const missing = architectures.filter((arch) => !carried.includes(arch));
    if (missing.length > 0)
      throw new NotPublished(
        `${repository}:${tag} carries '${[...new Set(carried)].sort().join(",")}', not ${architectures.join(",")}.`,
      );
    pinned.push({ name, repository, digest: found.digest });
  }
  return pinned;
}

/** The images, and their release files with the signature pushed beside them. */
export async function published(tag: string): Promise<Pinned[]> {
  const pinned = await pin(tag);
  const files = `${NAMESPACE}/openbot:charts-${tag}`;
  const found = await manifest(path("openbot"), `charts-${tag}`);
  if (!found) throw new NotPublished(`${files}: not found`);
  const signature = `${found.digest.replace(":", "-")}.sig`;
  if (!(await manifest(path("openbot"), signature)))
    throw new NotPublished(`${files} is not signed yet (no ${signature}).`);
  return pinned;
}

/** Looks again every `poll` seconds until `check` passes or `seconds` are up. */
export async function waitFor<T>(
  check: () => Promise<T>,
  seconds: number,
  poll: number,
  log: (line: string) => void = (line) => console.error(line),
): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (!(error instanceof NotPublished) || Date.now() >= deadline)
        throw error;
      const left = Math.ceil((deadline - Date.now()) / 1000);
      const next = Math.min(poll, left);
      log(
        `Not published yet: ${error.message} Looking again in ${next}s (${left}s left).`,
      );
      await Bun.sleep(next * 1000);
    }
  }
}

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const [command, tag] = args;
  if ((command !== "pin" && command !== "published") || !tag) {
    console.error(
      "Usage: release-images.ts pin|published <tag> [--out <dir>] [--wait <seconds>]",
    );
    process.exit(2);
  }
  const out = option(args, "--out");
  const wait = Number(option(args, "--wait") ?? 0);
  const poll = Number(process.env.RELEASE_IMAGES_POLL ?? 30);
  try {
    const pinned = await waitFor(
      () => (command === "pin" ? pin(tag) : published(tag)),
      wait,
      poll,
    );
    if (out) {
      mkdirSync(out, { recursive: true });
      for (const entry of pinned)
        writeFileSync(
          join(out, `${entry.name}.json`),
          `${JSON.stringify(entry, null, 2)}\n`,
        );
    }
    for (const entry of pinned)
      console.error(`${entry.name}: ${entry.repository}@${entry.digest}`);
    console.log(
      JSON.stringify(
        Object.fromEntries(
          pinned.map((entry) => [
            entry.name,
            `${entry.repository}@${entry.digest}`,
          ]),
        ),
      ),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(
      error instanceof NotPublished && wait > 0
        ? `::error::Still not published after ${wait}s: ${message}`
        : `::error::${message}`,
    );
    process.exit(1);
  }
}
