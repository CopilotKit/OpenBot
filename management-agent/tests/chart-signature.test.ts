/**
 * THE PRODUCT'S CHART IS CHECKED BEFORE ANYTHING IS TOUCHED FOR IT.
 *
 * With the chart's signature check on (`product.source.verify`), the agent has Flux check the chart
 * a desired version names on an OCIRepository of its own, before it records an install, quiesces,
 * backs up or pins the product's source. A chart that is unsigned or signed with another key is
 * refused: nothing is changed, the heartbeat says why, and it is not pulled again every minute. A
 * chart that verifies goes on to be pinned as before.
 *
 * The agent runs as it does on a cluster, through a real heartbeat over mutual TLS to the fake
 * management service; the Kubernetes API is fake-kube-api.ts, holding Flux's objects, with
 * Flux's controllers answering as source-controller does: a `reconcile.fluxcd.io/requestedAt` request is answered with Ready and
 * SourceVerified conditions (reason VerificationError for a chart the key does not verify,
 * Succeeded for one it does), each carrying the generation it judged, and `lastHandledReconcileAt`
 * set to the request (fluxcd.io/flux/components/source/ocirepositories, "Verification"). The real
 * verdicts on real charts are the kind tests': the server's own chart tests
 * for Flux itself, and agent-kind.test.ts for the agent.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  type Mock,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";
import published from "../../shared/fixtures/releases/published-v1.1.0.json";
import { releaseManifestDigest } from "../../shared/management-contract";
import { waitUntil } from "../../tests/support/wait-until";
import { ManagementAgent } from "../src/agent";
import { ManagementClient } from "../src/client";
import { AgentConfig, type ReadyAgent } from "../src/config";
import { Kube } from "../src/kube";
import { internalReleaseUrl } from "../src/status";
import { FakeKubeApi, type KubeObject } from "./fake-kube-api";
import {
  FakeManagementService,
  makePki,
  type TestPki,
} from "./fake-management-service";

const TEST_TIMEOUT_MS = 60_000;
const installId = "6d1f0c2a-8e4b-4c7a-9f3e-5b2a1d0e9c84";
const SIGNED = `sha256:${"5".repeat(64)}`;
const UNSIGNED = `sha256:${"e".repeat(64)}`;
const MANIFEST = JSON.stringify(published);

let pki: TestPki;
let fleet: FakeManagementService;
let url = "";
let internalStatus: Mock<typeof fetch>;
const apis: FakeKubeApi[] = [];

beforeAll(async () => {
  pki = makePki(installId, ["127.0.0.1"]);
  fleet = new FakeManagementService(pki, installId);
  url = `https://127.0.0.1:${await fleet.start()}`;
});
// Each test's own spy: tests/support/each-test-starts-clean.ts restores every spy after each test.
beforeEach(() => {
  const realFetch = globalThis.fetch;
  const statusUrl = internalReleaseUrl(agent().config);
  internalStatus = spyOn(globalThis, "fetch").mockImplementation(((
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const target = input instanceof Request ? input.url : String(input);
    if (target === statusUrl)
      return Promise.reject(new TypeError("fetch failed: connection refused"));
    return realFetch(input, init);
  }) as typeof fetch);
});
afterEach(() => internalStatus.mockRestore());
afterAll(() => {
  for (const api of apis) api.stop();
  fleet.stop();
  rmSync(pki.directory, { recursive: true, force: true });
});

/**
 * A Kubernetes API (fake-kube-api.ts) with Flux's controllers beside it. Charts whose digest is in
 * `signed` verify; every other chart is refused for its signature.
 */
async function cluster(signed: Set<string>) {
  const api = new FakeKubeApi(pki);
  apis.push(api);
  await api.start();

  /** What source-controller or helm-controller writes after acting on a request. */
  function reconcile(object: KubeObject, token: string) {
    const generation = object.metadata.generation;
    if (object.kind === "OCIRepository") {
      if (object.spec.suspend) return;
      const digest = object.spec.ref?.digest ?? "";
      const verified = !object.spec.verify || signed.has(digest);
      const at = { observedGeneration: generation };
      object.status = verified
        ? {
            observedGeneration: generation,
            lastHandledReconcileAt: token,
            artifact: { revision: digest, digest },
            conditions: [
              {
                type: "Ready",
                status: "True",
                reason: "Succeeded",
                message: `stored artifact for digest '${digest}'`,
                ...at,
              },
              ...(object.spec.verify
                ? [
                    {
                      type: "SourceVerified",
                      status: "True",
                      reason: "Succeeded",
                      message: `verified signature of revision ${digest}`,
                      ...at,
                    },
                  ]
                : []),
            ],
          }
        : {
            ...object.status,
            lastHandledReconcileAt: token,
            conditions: [
              {
                type: "Ready",
                status: "False",
                reason: "VerificationError",
                message: `failed to verify the signature using provider 'cosign': no matching signatures were found for 'registry.example.test/charts/openbot@${digest}'`,
                ...at,
              },
              {
                type: "SourceVerified",
                status: "False",
                reason: "VerificationError",
                message: `failed to verify the signature using provider 'cosign': no matching signatures were found for 'registry.example.test/charts/openbot@${digest}'`,
                ...at,
              },
            ],
          };
      return;
    }
    // helm-controller: it attempts only a chart its source has stored.
    const source = api.object("OCIRepository", "openbot-system", "openbot");
    const stored = source?.status?.artifact as { digest?: string } | undefined;
    if (!stored || stored.digest !== source?.spec.ref?.digest) {
      object.status = {
        ...object.status,
        lastHandledReconcileAt: token,
        conditions: [
          {
            type: "Ready",
            status: "False",
            reason: "SourceNotReady",
            message: "OCIRepository is not ready",
            observedGeneration: generation,
          },
        ],
      };
      return;
    }
    object.status = {
      observedGeneration: generation,
      lastHandledReconcileAt: token,
      lastAttemptedRevisionDigest: stored.digest,
      conditions: [
        {
          type: "Ready",
          status: "False",
          reason: "InstallFailed",
          message: "the fake cluster runs no workloads",
          observedGeneration: generation,
        },
      ],
    };
  }

  // A controller acts on a `reconcile.fluxcd.io/requestedAt` it has not handled yet.
  api.onWrite = (object) => {
    if (object.kind !== "OCIRepository" && object.kind !== "HelmRelease")
      return;
    const token =
      object.metadata.annotations?.["reconcile.fluxcd.io/requestedAt"];
    if (token && object.status?.lastHandledReconcileAt !== token)
      reconcile(object, token);
  };
  return {
    kube: new Kube(api.kubeConfig()),
    requests: api.requests,
    source: (name: string) =>
      api.object("OCIRepository", "openbot-system", name),
    state: () =>
      api.object("ConfigMap", "openbot-system", "openbot-agent-state")?.data as
        | Record<string, string>
        | undefined,
  };
}

function agent(): ReadyAgent {
  const config = AgentConfig.parse({
    managementUrl: url,
    installId,
    cloud: "other",
    commandPublicKey: fleet.publicKey,
    window: null,
    agentNamespace: "openbot-system",
    product: {
      chart: "openbot",
      releaseName: "openbot",
      namespace: "openbot",
      helmRelease: "openbot",
      ociRepository: "openbot",
      pinsConfigMap: "openbot-agent-pins",
      source: {
        url: "oci://registry.example.test/charts/openbot",
        digest: null,
        insecure: false,
        pullSecret: null,
        verify: { provider: "cosign", secretRef: "openbot-agent-cosign" },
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
  }) as ReadyAgent["config"];
  return {
    config,
    credentials: { cert: pki.client.cert, key: pki.client.key, ca: pki.ca },
    jobs: { backup: "kind: Job\n", supportBundle: "kind: Job\n" },
  };
}

async function desire(digest: string) {
  fleet.desired = {
    version: published.version,
    releaseManifestSha256: await releaseManifestDigest(MANIFEST),
    releaseManifest: MANIFEST,
    charts: {
      openbot: { ref: "oci://registry.example.test/charts/openbot", digest },
      bundle: {
        ref: "oci://registry.example.test/charts/openbot-bundle",
        digest,
      },
    },
  };
}

type Cluster = Awaited<ReturnType<typeof cluster>>;
const pinnedProduct = (c: Cluster) => c.source("openbot")?.spec.ref?.digest;
const check = (c: Cluster) => c.source("openbot-signature-check");
/** A request that asks Flux to look at the signature-check source again. */
const askedToCheck = (request: Cluster["requests"][number]) =>
  request.verb === "patch" &&
  request.kind === "OCIRepository" &&
  request.name === "openbot-signature-check" &&
  JSON.stringify(request.body).includes("reconcile.fluxcd.io/requestedAt");

describe("the product's chart signature, checked before anything is touched", () => {
  test(
    "an unsigned or wrongly signed chart is refused: nothing changes, and the heartbeat says why",
    async () => {
      const c = await cluster(new Set([SIGNED]));
      const ready = agent();
      const management = new ManagementAgent(
        ready,
        c.kube,
        new ManagementClient(url, ready.credentials),
        () => {},
      );
      await desire(UNSIGNED);
      await management.tick();
      // The agent's operation runs beside the heartbeats.
      await waitUntil(
        () => check(c)?.spec.suspend === true || pinnedProduct(c) === UNSIGNED,
        "the signature check suspended again, or the unsigned chart pinned",
        { every: 100 },
      );
      await management.settle();

      // Flux was asked about this chart, with the install's key, and said no.
      expect(check(c)?.spec.ref?.digest).toBe(UNSIGNED);
      expect(check(c)?.spec.verify).toEqual({
        provider: "cosign",
        secretRef: { name: "openbot-agent-cosign" },
      });
      // Nothing of the product was touched: its source is still on the placeholder, suspended;
      // no first install recorded, no journal, no pins, nothing scaled.
      expect(pinnedProduct(c)).not.toBe(UNSIGNED);
      expect(c.source("openbot")?.spec.suspend).toBe(true);
      expect(
        JSON.parse(c.state()?.["state.json"] ?? "{}").firstInstall ?? null,
      ).toBeNull();
      expect(c.state()?.["journal.json"]).toBeUndefined();
      expect(c.requests.some((r) => r.name === "openbot-agent-pins")).toBe(
        false,
      );
      expect(
        c.requests.some(
          (r) =>
            r.kind === "Deployment" && r.verb !== "get" && r.verb !== "list",
        ),
      ).toBe(false);
      // The check object pulls nothing more once it has answered.
      expect(check(c)?.spec.suspend).toBe(true);

      // The next heartbeat says why, and the chart is not pulled again at once.
      const asked = c.requests.filter(askedToCheck).length;
      await management.tick();
      await management.settle();
      const journal = fleet.heartbeats.at(-1)?.upgrade.journal ?? "";
      expect(journal).toContain(
        `${published.version} refused, nothing was changed`,
      );
      expect(journal).toContain(UNSIGNED);
      expect(journal).toContain(
        "does not verify with this install's chart key",
      );
      expect(journal).toContain("no matching signatures");
      expect(c.requests.filter(askedToCheck).length).toBe(asked);
      fleet.desired = null;
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "a chart signed with the install's key is checked first, then pinned and installed",
    async () => {
      const c = await cluster(new Set([SIGNED]));
      const ready = agent();
      const management = new ManagementAgent(
        ready,
        c.kube,
        new ManagementClient(url, ready.credentials),
        () => {},
      );
      await desire(SIGNED);
      await management.tick();
      await waitUntil(
        () => pinnedProduct(c) === SIGNED,
        "the signed chart pinned on the product's source",
        { every: 100 },
      );

      expect(check(c)?.spec.ref?.digest).toBe(SIGNED);
      expect(pinnedProduct(c)).toBe(SIGNED);
      expect(c.source("openbot")?.spec.verify).toEqual({
        provider: "cosign",
        secretRef: { name: "openbot-agent-cosign" },
      });
      // The check came first: Flux answered about the chart before the product's source moved.
      const checked = c.requests.findIndex(askedToCheck);
      const pinned = c.requests.findIndex(
        (r) =>
          r.verb === "patch" &&
          r.kind === "OCIRepository" &&
          r.name === "openbot" &&
          JSON.stringify(r.body).includes(SIGNED),
      );
      expect(checked).toBeGreaterThanOrEqual(0);
      expect(pinned).toBeGreaterThan(checked);
      fleet.desired = null;
    },
    TEST_TIMEOUT_MS,
  );
});
