/**
 * The agent the product chart installs by default: connected, without upgrades. It heartbeats over
 * real mutual TLS to the fake management service, and never creates, reads, pins or suspends a Flux
 * object (no Flux runs beside it, and a cluster's own Flux is not its to touch); a desired version
 * waits with a line saying upgrades are not set up; pause, resume and rollback are refused with the
 * same reason; restart still works. The same config without `managedUpgrades: false` creates its
 * Flux objects as before.
 *
 * The Kubernetes API is fake-kube-api.ts (every request recorded; without upgrades, Flux's CRDs are
 * not installed); the agent-only install on a real cluster is enroll-kind.test.ts and the chart's
 * kind check.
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
import { releaseManifestDigest } from "../../shared/management-contract";
import { ManagementAgent, UPGRADES_NOT_SET_UP } from "../src/agent";
import { ManagementClient } from "../src/client";
import { AgentConfig, type ReadyAgent } from "../src/config";
import { Kube } from "../src/kube";
import { internalReleaseUrl } from "../src/status";
import {
  FakeKubeApi,
  type KubeObject,
  type KubeRequest,
} from "./fake-kube-api";
import {
  FakeManagementService,
  makePki,
  type TestPki,
} from "./fake-management-service";

const HEARTBEAT_TEST_TIMEOUT_MS = 30_000;

const installId = "4e2a7c91-5b3d-4f08-a6e1-2c9d8b7f6a50";
let pki: TestPki;
let fleet: FakeManagementService;
let url = "";
let internalStatus: Mock<typeof fetch>;

beforeAll(async () => {
  pki = makePki(installId, ["127.0.0.1"]);
  fleet = new FakeManagementService(pki, installId);
  url = `https://127.0.0.1:${await fleet.start()}`;
});
// Each test's own spy: tests/support/each-test-starts-clean.ts restores every spy after each test.
beforeEach(() => {
  // Each heartbeat asks the server's internal status Service, a cluster name. Off a cluster that
  // name is looked up in the runner's DNS, which can take seconds the first time and push a test
  // past its timeout; there is no such Service here, so it is refused straight away, as a cluster
  // without one refuses it. Every other request (the management service) goes out as before.
  const realFetch = globalThis.fetch;
  const statusUrl = internalReleaseUrl(agent(false).config);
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
const apis: FakeKubeApi[] = [];
afterAll(() => {
  for (const api of apis) api.stop();
  fleet.stop();
  rmSync(pki.directory, { recursive: true, force: true });
});

/**
 * A cluster with the product's server Deployment, whose controller rolls out every change at once.
 * `flux`: whether Flux's CRDs are installed (not where upgrades were never set up).
 */
async function cluster(
  flux: boolean,
  extraLabels: Record<string, string> = {},
) {
  const api = new FakeKubeApi(pki);
  apis.push(api);
  api.flux = flux;
  await api.start();
  const labels = {
    "app.kubernetes.io/instance": "openbot",
    "app.kubernetes.io/component": "server",
    ...extraLabels,
  };
  api.put({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: "openbot-server", namespace: "openbot", labels },
    spec: { replicas: 1, selector: { matchLabels: labels } },
  });
  const rollOut = (deployment?: KubeObject) => {
    if (deployment?.kind !== "Deployment") return;
    deployment.status = {
      observedGeneration: deployment.metadata.generation,
      replicas: 1,
      updatedReplicas: 1,
      availableReplicas: 1,
      readyReplicas: 1,
    };
  };
  rollOut(api.object("Deployment", "openbot", "openbot-server"));
  api.onWrite = (object) => rollOut(object);
  return { api, kube: new Kube(api.kubeConfig()), requests: api.requests };
}

function agent(managedUpgrades: boolean | undefined): ReadyAgent {
  const config = AgentConfig.parse({
    managementUrl: url,
    installId,
    ...(managedUpgrades === undefined ? {} : { managedUpgrades }),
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
        verify: null,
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

/** Every request about Flux: its objects, or asking the API server whether it serves them. */
const fluxRequests = (requests: KubeRequest[]) =>
  requests.filter((request) => /toolkit\.fluxcd\.io/.test(request.path));

describe("the agent without upgrades set up", () => {
  test(
    "heartbeats, and touches no Flux object even with a desired version waiting",
    async () => {
      const { kube, requests } = await cluster(false);
      const ready = agent(false);
      const management = new ManagementAgent(
        ready,
        kube,
        new ManagementClient(url, ready.credentials),
        () => {},
      );
      fleet.desired = {
        version: "v1.2.0",
        releaseManifestSha256: await releaseManifestDigest("{}"),
        releaseManifest: "{}",
        charts: {
          openbot: {
            ref: "oci://registry.example.test/charts/openbot",
            digest: `sha256:${"a".repeat(64)}`,
          },
          bundle: {
            ref: "oci://registry.example.test/charts/openbot-bundle",
            digest: `sha256:${"b".repeat(64)}`,
          },
        },
      };
      const before = fleet.heartbeats.length;
      await management.tick();
      await management.tick();
      fleet.desired = null;
      expect(fleet.heartbeats.length).toBe(before + 2);
      const last = fleet.heartbeats.at(-1);
      expect(last?.installId).toBe(installId);
      expect(last?.flux.helmReleases).toEqual([]);
      expect(last?.upgrades).toBe("not-set-up");
      expect(last?.upgrade.state).toBe("idle");
      expect(last?.upgrade.journal).toContain("upgrades are not set up");
      expect(last?.upgrade.journal).toContain(UPGRADES_NOT_SET_UP);
      expect(fluxRequests(requests)).toEqual([]);
    },
    HEARTBEAT_TEST_TIMEOUT_MS,
  );

  // FOUND ON OPENBOT CLOUD STAGING (2 Dec 2026): its agent runs without upgrades beside a release
  // the Staging workflow deploys, and CopilotKit Admin showed its chart as "unknown", since the
  // chart version came only from Flux's HelmRelease history.
  test(
    "reports the chart Helm stamped on the release's own Deployments, never another release's",
    async () => {
      const { api, kube } = await cluster(false, {
        "helm.sh/chart": "openbot-0.3.0",
      });
      // Another release's Deployment in the same namespace, with a newer chart, is not this one.
      const other = {
        "app.kubernetes.io/instance": "openbot-preview",
        "helm.sh/chart": "openbot-9.9.9",
      };
      api.put({
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: {
          name: "openbot-preview-server",
          namespace: "openbot",
          labels: other,
        },
        spec: { replicas: 0, selector: { matchLabels: other } },
      });
      const ready = agent(false);
      const management = new ManagementAgent(
        ready,
        kube,
        new ManagementClient(url, ready.credentials),
        () => {},
      );
      await management.tick();
      expect(fleet.heartbeats.at(-1)?.openbot.chartVersion).toBe("0.3.0");

      // With no chart label at all it still says it does not know, as before.
      const bare = await cluster(false);
      await new ManagementAgent(
        ready,
        bare.kube,
        new ManagementClient(url, ready.credentials),
        () => {},
      ).tick();
      expect(fleet.heartbeats.at(-1)?.openbot.chartVersion).toBe("unknown");
    },
    HEARTBEAT_TEST_TIMEOUT_MS,
  );

  test(
    "refuses pause, resume and rollback, and still restarts",
    async () => {
      const { kube, requests } = await cluster(false);
      const ready = agent(false);
      const management = new ManagementAgent(
        ready,
        kube,
        new ManagementClient(url, ready.credentials),
        () => {},
      );
      for (const kind of ["pause", "resume", "rollback", "restart"] as const)
        await fleet.command({ id: `cmd-${kind}`, kind, args: {} });
      await management.tick();
      const results = Object.fromEntries(
        fleet.results.map((result) => [result.commandId, result]),
      );
      for (const kind of ["pause", "resume", "rollback"]) {
        expect(results[`cmd-${kind}`]?.ok).toBe(false);
        expect(results[`cmd-${kind}`]?.reason).toBe(
          `upgrades are not set up: ${UPGRADES_NOT_SET_UP}`,
        );
      }
      expect(results["cmd-restart"]?.ok).toBe(true);
      // Restarted as `kubectl rollout restart` does it: a new annotation on the pod template.
      expect(
        requests.some(
          (request) =>
            request.verb === "patch" &&
            request.kind === "Deployment" &&
            request.name === "openbot-server" &&
            JSON.stringify(request.body).includes(
              "kubectl.kubernetes.io/restartedAt",
            ),
        ),
      ).toBe(true);
      expect(fluxRequests(requests)).toEqual([]);
    },
    HEARTBEAT_TEST_TIMEOUT_MS,
  );

  test(
    "with upgrades on (the setting absent), the agent creates its Flux objects as before",
    async () => {
      const { kube, requests } = await cluster(true);
      const ready = agent(undefined);
      const management = new ManagementAgent(
        ready,
        kube,
        new ManagementClient(url, ready.credentials),
        () => {},
      );
      await management.tick();
      expect(fluxRequests(requests).length).toBeGreaterThan(0);
      expect(fleet.heartbeats.at(-1)?.upgrades).toBe("on");
      // As the agent without upgrades says it (trial.test.ts).
      expect(fleet.headers.at(-1)?.["openbot-reports-usage"]).toBe("1");
    },
    HEARTBEAT_TEST_TIMEOUT_MS,
  );
});
