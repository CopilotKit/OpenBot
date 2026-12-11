/**
 * The stand-in registry (scripts/fixtures/oci-registry.ts), run as a process of its own so a test
 * can run the real scripts against it with spawnSync, and the manifests a release publishes, in the
 * shape ghcr.io serves them (read from ghcr.io for v1.2.17 on 11 December 2026): each image a
 * manifest list naming one manifest per architecture plus buildx's attestation manifests
 * (platform unknown/unknown), the release files likewise, and cosign's signature beside them at
 * `sha256-<digest>.sig`.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const hex = (seed: string) =>
  new Bun.CryptoHasher("sha256").update(seed).digest("hex");

export function imageIndex(seed: string, architectures: string[]) {
  return {
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.index.v1+json",
    manifests: [
      ...architectures.map((architecture) => ({
        mediaType: "application/vnd.oci.image.manifest.v1+json",
        digest: `sha256:${hex(`${seed}-${architecture}`)}`,
        size: 1200,
        platform: { architecture, os: "linux" },
      })),
      ...architectures.map((architecture) => ({
        mediaType: "application/vnd.oci.image.manifest.v1+json",
        digest: `sha256:${hex(`${seed}-${architecture}-attestation`)}`,
        size: 836,
        annotations: {
          "vnd.docker.reference.digest": `sha256:${hex(`${seed}-${architecture}`)}`,
          "vnd.docker.reference.type": "attestation-manifest",
        },
        platform: { architecture: "unknown", os: "unknown" },
      })),
    ],
  };
}

export function signature(seed: string) {
  return {
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    config: {
      mediaType: "application/vnd.oci.image.config.v1+json",
      size: 233,
      digest: `sha256:${hex(`${seed}-config`)}`,
    },
    layers: [
      {
        mediaType: "application/vnd.dev.cosign.simplesigning.v1+json",
        size: 242,
        digest: `sha256:${hex(`${seed}-payload`)}`,
        annotations: { "dev.cosignproject.cosign/signature": "MEUCIQ==" },
      },
    ],
  };
}

export const digestOf = (body: unknown) =>
  `sha256:${new Bun.CryptoHasher("sha256").update(JSON.stringify(body)).digest("hex")}`;

type State = {
  manifests: Record<string, Record<string, unknown>>;
  unavailable?: number;
};

export type Registry = {
  url: string;
  /** Publishes what a release publishes at `tag`; `only` limits it to some of it. */
  publish: (
    tag: string,
    only?: {
      openbot?: string[];
      supervisor?: string[];
      files?: boolean;
      signed?: boolean;
    },
  ) => void;
  /** The next `count` requests answer 503. */
  unavailable: (count: number) => void;
  requests: () => { path: string; auth: boolean }[];
  stop: () => void;
};

export async function startRegistry(): Promise<Registry> {
  const dir = mkdtempSync(join(tmpdir(), "oci-registry-"));
  const statePath = join(dir, "state.json");
  const log = join(dir, "requests.log");
  writeFileSync(statePath, JSON.stringify({ manifests: {} }));
  writeFileSync(log, "");
  const child = Bun.spawn(
    ["bun", join(import.meta.dir, "fixtures/oci-registry.ts")],
    {
      env: { ...process.env, REGISTRY_STATE: statePath, REGISTRY_LOG: log },
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  const reader = child.stdout.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error("The stand-in registry did not start.");
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  const url = `http://127.0.0.1:${Number(text.trim())}`;
  const edit = (change: (state: State) => void) => {
    const state = JSON.parse(readFileSync(statePath, "utf8")) as State;
    change(state);
    writeFileSync(statePath, JSON.stringify(state));
  };
  return {
    url,
    publish: (tag, only = {}) =>
      edit((state) => {
        const put = (repository: string, reference: string, body: unknown) => {
          state.manifests[repository] ??= {};
          (state.manifests[repository] as Record<string, unknown>)[reference] =
            body;
        };
        const openbot = only.openbot ?? ["amd64", "arm64"];
        const supervisor = only.supervisor ?? ["amd64", "arm64"];
        if (openbot.length > 0)
          put("copilotkit/openbot", tag, imageIndex(`openbot-${tag}`, openbot));
        if (supervisor.length > 0)
          put(
            "copilotkit/openbot-supervisor",
            tag,
            imageIndex(`supervisor-${tag}`, supervisor),
          );
        if (only.files !== false) {
          const files = imageIndex(`charts-${tag}`, ["amd64", "arm64"]);
          put("copilotkit/openbot", `charts-${tag}`, files);
          if (only.signed !== false)
            put(
              "copilotkit/openbot",
              `${digestOf(files).replace(":", "-")}.sig`,
              signature(tag),
            );
        }
      }),
    unavailable: (count) =>
      edit((state) => {
        state.unavailable = count;
      }),
    requests: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { path: string; auth: boolean }),
    stop: () => {
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
