/**
 * WHAT A HEARTBEAT COSTS THE CLUSTER.
 *
 * The agent heartbeats every minute, all day, on every managed install. It used to start a kubectl
 * process for every read (about 15 a minute) and PATCH both of the product's Flux objects on every
 * heartbeat, changed or not, and read the HelmRelease and the source three times over. Now it talks
 * to the Kubernetes API through one in-process client and, once its objects are in place, a
 * heartbeat where nothing changed only reads: the state ConfigMap once, each Flux object once, and
 * the product's workloads for the report. It writes only when something drifted.
 *
 * The agent runs as on a cluster: a real heartbeat over mutual TLS to the fake management service,
 * and a fake Kubernetes API over HTTPS with a bearer token (fake-kube-api.ts) that records every
 * request. An hour of heartbeats is run, not one or two.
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
import { ManagementAgent } from "../src/agent";
import { ManagementClient } from "../src/client";
import { AgentConfig, type ReadyAgent } from "../src/config";
import { productObjects } from "../src/flux";
import { Kube } from "../src/kube";
import { internalReleaseUrl } from "../src/status";
import { FakeKubeApi, type KubeRequest } from "./fake-kube-api";
import {
  FakeManagementService,
  makePki,
  type TestPki,
} from "./fake-management-service";

const TEST_TIMEOUT_MS = 120_000;
/** An hour of heartbeats, at the default interval. */
const HOUR_OF_HEARTBEATS = 60;
const installId = "9a3c5e71-2b4d-4f6a-8c1e-7d0b3a5f9e24";
const DIGEST = `sha256:${"7".repeat(64)}`;
const MANIFEST = JSON.stringify(published);

let pki: TestPki;
let fleet: FakeManagementService;
let url = "";
let internalStatus: Mock<typeof fetch>;
let spawn: Mock<typeof Bun.spawn>;
let api: FakeKubeApi;
/** What the server's internal status Service answers on /release; null: there is none. */
let served: object | null = null;
const SERVED = {
  version: published.version,
  distributionId: published.distribution.id,
  repository: published.distribution.repository,
  channel: published.distribution.channel,
};

beforeAll(async () => {
  pki = makePki(installId, ["127.0.0.1"]);
  fleet = new FakeManagementService(pki, installId);
  url = `https://127.0.0.1:${await fleet.start()}`;
});
// Each test's own spies: tests/support/each-test-starts-clean.ts restores every spy after each test.
beforeEach(() => {
  const realFetch = globalThis.fetch;
  const statusUrl = internalReleaseUrl(agent().config);
  // The server's internal status Service, a cluster name: it answers with `served` where the
  // release has one (every release the agent pins), and is refused at once where it has none.
  internalStatus = spyOn(globalThis, "fetch").mockImplementation(((
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const target = input instanceof Request ? input.url : String(input);
    if (target === statusUrl)
      return served
        ? Promise.resolve(Response.json(served))
        : Promise.reject(new TypeError("fetch failed: connection refused"));
    return realFetch(input, init);
  }) as typeof fetch);
  spawn = spyOn(Bun, "spawn");
});
afterEach(() => {
  internalStatus.mockRestore();
  spawn.mockRestore();
  api?.stop();
  fleet.desired = null;
  fleet.signedDesired = undefined;
  served = null;
});
afterAll(() => {
  fleet.stop();
  rmSync(pki.directory, { recursive: true, force: true });
});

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
        verify: null,
      },
      release: {
        serviceAccountName: "openbot-deployer",
        timeout: "15m",
        valuesFrom: [
          { kind: "ConfigMap", name: "openbot-values" },
          { kind: "Secret", name: "openbot-secrets" },
          { kind: "ConfigMap", name: "openbot-agent-pins" },
        ],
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

/**
 * The service signs a desired state once and sends the same one on every reply until it changes
 * or nears expiry, as the real service does (it is not asked to sign every heartbeat).
 */
async function signOnce() {
  const signed = await fleet.signDesired();
  fleet.signedDesired = signed;
  return signed;
}

async function desire() {
  fleet.desired = {
    version: published.version,
    releaseManifestSha256: await releaseManifestDigest(MANIFEST),
    releaseManifest: MANIFEST,
    charts: {
      openbot: {
        ref: "oci://registry.example.test/charts/openbot",
        digest: DIGEST,
      },
      bundle: {
        ref: "oci://registry.example.test/charts/openbot-bundle",
        digest: DIGEST,
      },
    },
  };
  return signOnce();
}

/** A product namespace as a running release leaves it: 12 workloads and their pods. */
function seedProduct(cluster: FakeKubeApi) {
  for (let index = 0; index < 12; index++) {
    const name = index === 0 ? "openbot-server" : `openbot-worker-${index}`;
    const labels = {
      "app.kubernetes.io/instance": "openbot",
      "app.kubernetes.io/component": index === 0 ? "server" : `worker-${index}`,
    };
    cluster.put({
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name, namespace: "openbot", labels },
      spec: { replicas: 2, selector: { matchLabels: labels } },
      status: { readyReplicas: 2 },
    });
    for (const replica of [0, 1])
      cluster.put({
        apiVersion: "v1",
        kind: "Pod",
        metadata: { name: `${name}-${replica}`, namespace: "openbot", labels },
        status: {
          phase: "Running",
          conditions: [{ type: "Ready", status: "True" }],
          containerStatuses: [
            { name: "server", imageID: `ghcr.io/x@sha256:${"c".repeat(64)}` },
          ],
        },
      });
  }
}

/** An install the agent already looks after: release accepted, Flux pinned to it and Ready, and
 * the service's signed desired state already kept. */
function seedManaged(
  cluster: FakeKubeApi,
  ready: ReadyAgent,
  signed: { installId: string; counter: number; signature: string },
) {
  for (const object of productObjects(ready.config)) {
    const spec = { ...object.manifest.spec } as Record<string, unknown>;
    if (object.manifest.kind === "OCIRepository")
      Object.assign(spec, { ref: { digest: DIGEST }, suspend: false });
    else Object.assign(spec, { suspend: false });
    cluster.put({
      ...object.manifest,
      spec,
      status: {
        observedGeneration: 1,
        lastAttemptedRevisionDigest: DIGEST,
        conditions: [{ type: "Ready", status: "True", reason: "Succeeded" }],
        history: [{ chartVersion: "1.1.0", status: "deployed" }],
      },
    } as never);
  }
  cluster.put({
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: "openbot-agent-state", namespace: "openbot-system" },
    data: {
      "state.json": JSON.stringify({
        accepted: {
          version: published.version,
          manifest: MANIFEST,
          digest: DIGEST,
        },
        previous: null,
        paused: false,
        suspendedByAgent: false,
        rolledBackFrom: null,
        firstInstall: null,
        handledCommands: [],
      }),
      "desired.json": JSON.stringify({
        installId: signed.installId,
        counter: signed.counter,
        signature: signed.signature,
      }),
    },
  });
}

async function cluster() {
  api = new FakeKubeApi(pki);
  await api.start();
  return api;
}

function management(ready: ReadyAgent, cluster: FakeKubeApi) {
  return new ManagementAgent(
    ready,
    new Kube(cluster.kubeConfig()),
    new ManagementClient(url, ready.credentials),
    () => {},
  );
}

const describeRequest = (r: KubeRequest) =>
  `${r.verb} ${r.kind ?? r.path} ${r.namespace ?? ""}/${r.name ?? ""}`;

describe("a heartbeat's cost to the cluster", () => {
  test(
    "an hour of heartbeats on a managed install with nothing to do: no process, no write, each object read once per heartbeat",
    async () => {
      const api = await cluster();
      const ready = agent();
      seedProduct(api);
      seedManaged(api, ready, await desire());
      served = SERVED;
      const agentUnderTest = management(ready, api);
      const spawned = spawn.mock.calls.length;

      await agentUnderTest.tick();
      const afterFirst = api.requests.length;
      for (let beat = 1; beat < HOUR_OF_HEARTBEATS; beat++)
        await agentUnderTest.tick();
      await agentUnderTest.settle();

      // Not one process for the whole hour.
      expect(spawn.mock.calls.length).toBe(spawned);
      // Nothing was written: the objects were already at the chart's settings.
      expect(api.writes().map(describeRequest)).toEqual([]);

      // After the first heartbeat (which also asks the API which kinds it serves, once), every
      // heartbeat costs the same handful of reads.
      const steady = api.requests.slice(afterFirst);
      expect(steady.filter((r) => r.verb === "discovery")).toEqual([]);
      const perBeat = steady.length / (HOUR_OF_HEARTBEATS - 1);
      expect(perBeat).toBe(6);
      const count = (verb: string, kind: string, name?: string) =>
        steady.filter(
          (r) =>
            r.verb === verb &&
            r.kind === kind &&
            (name === undefined || r.name === name),
        ).length /
        (HOUR_OF_HEARTBEATS - 1);
      expect(count("get", "HelmRelease", "openbot")).toBe(1);
      expect(count("get", "OCIRepository", "openbot")).toBe(1);
      expect(count("get", "ConfigMap", "openbot-agent-state")).toBe(1);
      expect(count("list", "Deployment")).toBe(1);
      expect(count("list", "StatefulSet")).toBe(1);
      expect(count("list", "Pod")).toBe(1);

      // And the heartbeats still say what they said.
      const last = fleet.heartbeats.at(-1);
      expect(last?.upgrades).toBe("on");
      expect(last?.upgrade.state).toBe("idle");
      expect(last?.flux.helmReleases).toEqual([
        expect.objectContaining({ name: "openbot", ready: true }),
      ]);
      expect(last?.pods).toHaveLength(12);
      expect(Object.keys(last?.openbot.imageDigests ?? {}).length).toBe(12);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "the first heartbeat on an empty cluster creates both Flux objects, and the ones after write nothing",
    async () => {
      const api = await cluster();
      const ready = agent();
      await signOnce();
      const agentUnderTest = management(ready, api);

      await agentUnderTest.tick();
      // Both Flux objects, and the signed desired state the agent now keeps.
      expect(api.writes().map((r) => `${r.verb} ${r.kind}`)).toEqual([
        "create OCIRepository",
        "create HelmRelease",
        "apply ConfigMap",
      ]);
      expect(
        api.object("HelmRelease", "openbot-system", "openbot")?.spec.suspend,
      ).toBe(true);

      const written = api.writes().length;
      for (let beat = 0; beat < 10; beat++) await agentUnderTest.tick();
      expect(api.writes().length).toBe(written);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "a Flux object that drifted from the chart's settings is put back once, its pin and suspension left as they are",
    async () => {
      const api = await cluster();
      const ready = agent();
      seedProduct(api);
      seedManaged(api, ready, await desire());
      served = SERVED;
      const agentUnderTest = management(ready, api);
      await agentUnderTest.tick();
      expect(api.writes()).toEqual([]);

      // A person edits the HelmRelease: another interval, one values source gone, and the release
      // annotations an old chart once rendered.
      const release = api.object("HelmRelease", "openbot-system", "openbot");
      if (!release) throw new Error("no HelmRelease");
      release.spec.interval = "1h";
      release.spec.valuesFrom = release.spec.valuesFrom.slice(0, 1);
      release.metadata.annotations = {
        "meta.helm.sh/release-name": "openbot-agent",
        "kept-by-a-person": "yes",
      };

      await agentUnderTest.tick();
      expect(api.writes().map((r) => `${r.verb} ${r.kind}`)).toEqual([
        "patch HelmRelease",
      ]);
      const after = api.object("HelmRelease", "openbot-system", "openbot");
      expect(after?.spec.interval).toBe("10m");
      expect(after?.spec.valuesFrom).toHaveLength(3);
      expect(after?.spec.suspend).toBe(false);
      expect(after?.metadata.annotations).toEqual({
        "kept-by-a-person": "yes",
      });
      expect(
        api.object("OCIRepository", "openbot-system", "openbot")?.spec.ref
          .digest,
      ).toBe(DIGEST);

      for (let beat = 0; beat < 10; beat++) await agentUnderTest.tick();
      expect(api.writes()).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "a server without an internal status Service is asked from inside its pod, in process",
    async () => {
      const api = await cluster();
      const ready = agent();
      seedProduct(api);
      seedManaged(api, ready, await desire());
      const asked: string[][] = [];
      api.exec = ({ pod, container, command }) => {
        asked.push([pod, container, ...command]);
        return {
          ok: true,
          stdout: `${JSON.stringify({
            version: published.version,
            distributionId: published.distribution.id,
            lastAppliedMigration: { name: "0140_waste_audit" },
          })}\n`,
        };
      };
      const spawned = spawn.mock.calls.length;
      await management(ready, api).tick();

      expect(spawn.mock.calls.length).toBe(spawned);
      expect(asked).toHaveLength(1);
      expect(asked[0]?.slice(0, 3)).toEqual([
        "openbot-server-0",
        "server",
        "bun",
      ]);
      const last = fleet.heartbeats.at(-1);
      expect(last?.openbot.version).toBe(published.version);
      expect(last?.lastAppliedMigration).toBe("0140_waste_audit");
    },
    TEST_TIMEOUT_MS,
  );
});
