/**
 * A FAILED FIRST INSTALL IS UNINSTALLED RIGHT BEFORE THE AGENT INSTALLS AGAIN; NOTHING ELSE IS.
 *
 * Retried as it stands, a failed release is upgraded (helm-controller, as Helm's `upgrade
 * --install`), and 1.2.22's database-setup pre-upgrade hook then waited for a database server made
 * only after it: an agent-managed first install that failed could never be recovered (13 Dec 2026).
 * `Flux.uninstallNeverDeployed` deletes the HelmRelease (helm-controller uninstalls the release as
 * it goes) only when its history has no revision that ever deployed, and makes it again from the
 * chart's settings. A failed upgrade of a working install is never touched.
 *
 * Driven as the agent runs: its config read from a directory laid out as the chart mounts it, and
 * the Flux objects on a Kubernetes API (fake-kube-api.ts). The kind test
 * (agent-kind.test.ts, "a failed first install...") runs it against real Flux and Helm.
 */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAgent, type ReadyAgent } from "../src/config";
import { Flux } from "../src/flux";
import { Kube } from "../src/kube";
import { FakeKubeApi } from "./fake-kube-api";
import { makePki, type TestPki } from "./fake-management-service";

// It starts real processes (scripts/test-timeouts.ts): its tests take tens of milliseconds, so the
// 15-second floor rather than bun's 5-second default, for a busy runner.
setDefaultTimeout(15_000);

const directories: string[] = [];
const apis: FakeKubeApi[] = [];
let pki: TestPki;
beforeAll(() => {
  pki = makePki("0b7f4f2e-3a49-4f61-9d2c-6c1d5a7e8f90", ["127.0.0.1"]);
});
afterAll(() => {
  for (const api of apis) api.stop();
  for (const directory of directories)
    rmSync(directory, { recursive: true, force: true });
  rmSync(pki.directory, { recursive: true, force: true });
});

function agent() {
  const directory = mkdtempSync(join(tmpdir(), "openbot-agent-uninstall-"));
  directories.push(directory);
  const config = {
    managementUrl: "https://management.example.test",
    installId: "0b7f4f2e-3a49-4f61-9d2c-6c1d5a7e8f90",
    cloud: "aws",
    commandPublicKey: Buffer.alloc(32, 7).toString("base64"),
    window: { weekday: 0, startUtc: "00:00", hours: 168 },
    agentNamespace: "openbot-system",
    product: {
      chart: "bundle",
      releaseName: "openbot",
      namespace: "openbot",
      helmRelease: "openbot",
      ociRepository: "openbot",
      pinsConfigMap: "openbot-agent-pins",
      source: {
        url: "oci://registry.example.test/charts/openbot-bundle",
        digest: null,
        insecure: false,
        pullSecret: null,
        verify: { provider: "cosign", secretRef: "openbot-cosign" },
      },
      release: {
        serviceAccountName: "openbot-deployer",
        timeout: "15m",
        valuesFrom: [],
      },
    },
    backup: { kind: "none", timeoutSeconds: 900 },
    stateConfigMap: "openbot-agent-state",
    supportBundle: { pvc: "openbot-support-bundles" },
  };
  writeFileSync(join(directory, "config.json"), JSON.stringify(config));
  writeFileSync(join(directory, "backup-job.yaml"), "kind: Job\n");
  writeFileSync(join(directory, "support-bundle-job.yaml"), "kind: Job\n");
  writeFileSync(join(directory, "tls.crt"), "certificate");
  writeFileSync(join(directory, "tls.key"), "key");
  return loadAgent(directory, directory) as ReadyAgent;
}

/** The agent's Flux objects on a fresh API, the HelmRelease's history as helm-controller wrote it. */
async function withHistory(statuses: string[]) {
  const api = new FakeKubeApi(pki);
  apis.push(api);
  await api.start();
  const flux = new Flux(new Kube(api.kubeConfig()), agent().config);
  await flux.ensure();
  const release = api.object("HelmRelease", "openbot-system", "openbot");
  if (!release) throw new Error("ensure made no HelmRelease");
  release.spec.suspend = true;
  release.status = {
    history: statuses.map((status, i) => ({
      chartName: "openbot-bundle",
      chartVersion: `1.2.${22 + i}`,
      digest: `sha256:${String(i).repeat(64)}`,
      status,
    })),
  };
  const before = api.writes().length;
  const uninstalled = await flux.uninstallNeverDeployed(5);
  const writes = api.writes().slice(before);
  return {
    uninstalled,
    deleted: writes.some(
      (w) => w.verb === "delete" && w.kind === "HelmRelease",
    ),
    unsuspendedFirst:
      writes.findIndex((w) => w.verb === "patch" && w.kind === "HelmRelease") <
      writes.findIndex((w) => w.verb === "delete" && w.kind === "HelmRelease"),
    after: api.object("HelmRelease", "openbot-system", "openbot"),
  };
}

describe("a release that never once deployed: uninstalled, then made again", () => {
  for (const [what, statuses] of [
    ["a first install that failed", ["failed"]],
    ["one tried twice, both failed", ["failed", "failed"]],
    ["no history recorded", []],
  ] as const) {
    test(what, async () => {
      const r = await withHistory([...statuses]);
      expect(r.uninstalled).toBe(true);
      expect(r.deleted).toBe(true);
      // Not suspended when deleted: helm-controller skips the uninstall of a suspended one.
      expect(r.unsuspendedFirst).toBe(true);
      // Made again from the chart's settings, with no history: the next attempt is an install.
      expect(r.after).toBeDefined();
      expect(r.after?.status).toBeUndefined();
    });
  }
});

describe("a release that ever deployed: never touched", () => {
  for (const [what, statuses] of [
    ["a failed upgrade of a working install", ["deployed", "failed"]],
    ["an older revision superseded", ["superseded", "failed"]],
    ["the working install itself", ["deployed"]],
  ] as const) {
    test(what, async () => {
      const r = await withHistory([...statuses]);
      expect(r.uninstalled).toBe(false);
      expect(r.deleted).toBe(false);
      expect(
        r.after?.status.history.map((h: { status: string }) => h.status),
      ).toEqual([...statuses]);
    });
  }
});
