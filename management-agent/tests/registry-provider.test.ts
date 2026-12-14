/**
 * THE PRODUCT'S CHART FROM A MIRROR IN THE CLOUD'S OWN REGISTRY.
 *
 * ECR, ACR and Artifact Registry hand out pull tokens that last hours, so a pull secret holding one
 * stops working the same day. Flux signs in to them itself with source-controller's workload
 * identity when the OCIRepository names the cloud (`spec.provider`). The agent sets it from the
 * chart's `product.source.provider`, on a new OCIRepository and on one that exists, and takes it
 * away again when the setting goes, so the source falls back to the pull secret or to none.
 *
 * Driven as the agent runs: its config read from a directory laid out as the chart mounts it, and
 * `Flux.ensure` against a Kubernetes API (fake-kube-api.ts) holding the objects.
 */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test,
  setDefaultTimeout,
} from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAgent, type ReadyAgent } from "../src/config";
import { Flux } from "../src/flux";
import { Kube } from "../src/kube";
import { FakeKubeApi } from "./fake-kube-api";
import { makePki, type TestPki } from "./fake-management-service";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (16 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const directories: string[] = [];
let pki: TestPki;
const apis: FakeKubeApi[] = [];
beforeAll(() => {
  pki = makePki("0b7f4f2e-3a49-4f61-9d2c-6c1d5a7e8f90", ["127.0.0.1"]);
});
afterAll(() => {
  for (const api of apis) api.stop();
  for (const directory of directories)
    rmSync(directory, { recursive: true, force: true });
  rmSync(pki.directory, { recursive: true, force: true });
});

function agentWith(source: Record<string, unknown>) {
  const directory = mkdtempSync(join(tmpdir(), "openbot-agent-provider-"));
  directories.push(directory);
  const config = {
    managementUrl: "https://management.example.test",
    installId: "0b7f4f2e-3a49-4f61-9d2c-6c1d5a7e8f90",
    cloud: "aws",
    commandPublicKey: Buffer.alloc(32, 7).toString("base64"),
    window: { weekday: 0, startUtc: "00:00", hours: 168 },
    agentNamespace: "openbot-system",
    product: {
      chart: "openbot",
      releaseName: "openbot",
      namespace: "openbot",
      helmRelease: "openbot",
      ociRepository: "openbot",
      pinsConfigMap: "openbot-agent-pins",
      source: {
        url: "oci://123456789012.dkr.ecr.us-east-2.amazonaws.com/charts/openbot",
        digest: null,
        insecure: false,
        pullSecret: null,
        verify: { provider: "cosign", secretRef: "openbot-cosign" },
        ...source,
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

/** A cluster where the product's OCIRepository does not exist yet, or does with `spec`. */
async function cluster(spec?: Record<string, unknown>) {
  const api = new FakeKubeApi(pki);
  apis.push(api);
  await api.start();
  if (spec)
    api.put({
      apiVersion: "source.toolkit.fluxcd.io/v1",
      kind: "OCIRepository",
      metadata: { name: "openbot", namespace: "openbot-system" },
      spec,
    });
  const source = () => api.object("OCIRepository", "openbot-system", "openbot");
  return { api, kube: new Kube(api.kubeConfig()), source };
}

describe("the product's chart from the cloud's own registry", () => {
  test("a new OCIRepository names the cloud, and Flux signs in with its own identity", async () => {
    const { kube, source: stored } = await cluster();
    await new Flux(kube, agentWith({ provider: "aws" }).config).ensure();
    const source = stored();
    expect(source?.spec.provider).toBe("aws");
    expect(source?.spec.url).toBe(
      "oci://123456789012.dkr.ecr.us-east-2.amazonaws.com/charts/openbot",
    );
    // The signature is still checked, with the mirror's own key.
    expect(source?.spec.verify).toEqual({
      provider: "cosign",
      secretRef: { name: "openbot-cosign" },
    });
    expect(source?.spec).not.toHaveProperty("secretRef");
  });

  test("an existing OCIRepository is brought to it, and loses it when the setting goes", async () => {
    const pinned = {
      ref: { digest: `sha256:${"1".repeat(64)}` },
      suspend: false,
    };
    const on = await cluster({ ...pinned });
    await new Flux(on.kube, agentWith({ provider: "gcp" }).config).ensure();
    expect(on.source()?.spec).toMatchObject({ provider: "gcp", ...pinned });

    const off = await cluster({ ...pinned, provider: "aws" });
    await new Flux(
      off.kube,
      agentWith({ pullSecret: "mirror-pull" }).config,
    ).ensure();
    // The merge patch's null removes the field: the pull secret signs in instead.
    expect(off.source()?.spec).not.toHaveProperty("provider");
    expect(off.source()?.spec).toMatchObject({
      secretRef: { name: "mirror-pull" },
      ...pinned,
    });
  });

  test("without the setting a new OCIRepository has no provider, as before", async () => {
    const { kube, source } = await cluster();
    await new Flux(kube, agentWith({}).config).ensure();
    expect(source()?.spec).not.toHaveProperty("provider");
  });

  test("only a cloud Flux knows is accepted", () => {
    expect(() => agentWith({ provider: "generic" })).toThrow();
    expect(() => agentWith({ provider: "dockerhub" })).toThrow();
  });
});
