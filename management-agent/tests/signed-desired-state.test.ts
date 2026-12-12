/**
 * What the agent installs comes only from a signed desired state: one that verifies with the command
 * key, names this install, has not expired and was not replayed. The reply's unsigned fields name
 * nothing it installs, and a release older than the accepted one is refused.
 *
 * The agent heartbeats over real mutual TLS to the fake management service, which signs the desired
 * state as the service does. The Kubernetes API is fake-kube-api.ts, holding the agent's ConfigMaps
 * and the product's Flux objects, and no real cluster is reachable from here. A pin is the agent
 * pointing Flux's OCIRepository at a chart digest: that is the agent applying a release. The fake
 * HelmRelease then reports the install failed, so the agent's operation ends at once.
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
  setDefaultTimeout,
} from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  type DesiredState,
  HeartbeatReply,
  releaseManifestDigest,
  type SignedDesiredState,
} from "../../shared/management-contract";
import { ManagementAgent, olderRelease } from "../src/agent";
import { ManagementClient } from "../src/client";
import { AgentConfig, type ReadyAgent } from "../src/config";
import { Kube, OCI_REPOSITORY as OCI } from "../src/kube";
import { internalReleaseUrl } from "../src/status";
import { FakeKubeApi } from "./fake-kube-api";
import {
  FakeManagementService,
  makePki,
  type TestPki,
} from "./fake-management-service";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (40 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const TIMEOUT_MS = 60_000;
const installId = "9c4e1f7a-2b3d-4e5f-8a6b-1c2d3e4f5a6b";
const otherInstall = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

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
  fleet.stop();
  rmSync(pki.directory, { recursive: true, force: true });
});
beforeEach(() => {
  fleet.desired = null;
  fleet.unsignedDesired = undefined;
  fleet.signedDesired = undefined;
  fleet.tamper = null;
  fleet.paused = false;
  fleet.window = { weekday: 0, startUtc: "00:00", hours: 168 };
});

function agent(): ReadyAgent {
  const config = AgentConfig.parse({
    managementUrl: url || "https://127.0.0.1:1",
    installId,
    cloud: "other",
    commandPublicKey:
      fleet?.publicKey || Buffer.alloc(32, 7).toString("base64"),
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
    credentials: { cert: pki?.client.cert, key: pki?.client.key, ca: pki?.ca },
    jobs: { backup: "kind: Job\n", supportBundle: "kind: Job\n" },
  };
}

type Data = Record<string, string>;
interface FluxObject {
  metadata: { name: string; generation?: number; annotations?: Data };
  spec: Record<string, unknown> & { ref?: { digest?: string } };
  status?: Record<string, unknown>;
}

const apis: FakeKubeApi[] = [];
afterAll(() => {
  for (const api of apis) api.stop();
});

/** A Kubernetes API (fake-kube-api.ts) holding the agent's ConfigMaps and the two Flux objects. */
async function scriptedCluster(initial: Data | null = null) {
  const api = new FakeKubeApi(pki);
  apis.push(api);
  await api.start();
  if (initial)
    api.put({
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "openbot-agent-state", namespace: "openbot-system" },
      data: { ...initial },
    });
  const pins: string[] = [];
  // Every chart digest the agent points the product's source at.
  api.intercept = (request) => {
    const digest = (request.body as FluxObject | undefined)?.spec?.ref?.digest;
    if (
      request.verb === "patch" &&
      request.kind === "OCIRepository" &&
      request.name === "openbot" &&
      digest
    )
      pins.push(digest);
    return undefined;
  };
  // helm-controller acts on a request, and the install fails: no cluster here runs it.
  api.onWrite = (object) => {
    const token =
      object.metadata.annotations?.["reconcile.fluxcd.io/requestedAt"];
    if (
      object.kind !== "HelmRelease" ||
      !token ||
      object.status?.lastHandledReconcileAt === token
    )
      return;
    object.status = {
      observedGeneration: object.metadata.generation,
      lastHandledReconcileAt: token,
      lastAttemptedRevisionDigest: api.object(
        "OCIRepository",
        "openbot-system",
        "openbot",
      )?.spec.ref?.digest,
      conditions: [
        {
          type: "Ready",
          status: "False",
          reason: "InstallFailed",
          message: "no workloads run on this fake cluster",
        },
      ],
    };
  };
  const configMap = (name: string) =>
    api.object("ConfigMap", "openbot-system", name)?.data as Data | undefined;
  return {
    kube: new Kube(api.kubeConfig()),
    configMaps: { get: configMap },
    /** Every chart digest the agent pinned Flux to, in order. */
    pins,
    pinnedImage: () => configMap("openbot-agent-pins")?.["values.yaml"] ?? "",
  };
}

const PUBLISHED = readFileSync(
  join(import.meta.dir, "../../shared/fixtures/releases/published-v1.1.0.json"),
  "utf8",
);
/** A release as CopilotKit publishes it: `version`, upgradable from `from`, with its own image. */
async function release(
  version: string,
  options: { from?: string[]; image: string; chart: string },
): Promise<DesiredState> {
  const manifest = JSON.parse(PUBLISHED);
  manifest.version = version;
  manifest.upgrade.fromVersions = options.from ?? [];
  manifest.upgrade.recovery = "restart-previous";
  manifest.compatibility.database.rollbackCompatible = true;
  manifest.compatibility.database.from = [manifest.compatibility.database.to];
  manifest.artifacts.images.openbot.reference = `ghcr.io/copilotkit/openbot@sha256:${options.image.repeat(64)}`;
  const releaseManifest = JSON.stringify(manifest);
  return {
    version,
    releaseManifestSha256: await releaseManifestDigest(releaseManifest),
    releaseManifest,
    charts: {
      openbot: {
        ref: "oci://registry.example.test/charts/openbot",
        digest: `sha256:${options.chart.repeat(64)}`,
      },
      bundle: {
        ref: "oci://registry.example.test/charts/openbot-bundle",
        digest: `sha256:${options.chart.repeat(64)}`,
      },
    },
  };
}

function managed(cluster: Awaited<ReturnType<typeof scriptedCluster>>) {
  const logs: { message: string; fields?: Record<string, unknown> }[] = [];
  const ready = agent();
  const management = new ManagementAgent(
    ready,
    cluster.kube,
    new ManagementClient(url, ready.credentials),
    (message, fields) => logs.push({ message, fields }),
  );
  return { management, logs };
}

/** A tick, then the operation it started (if any) to its end, then one more heartbeat to read. */
async function tickAndReport(management: ManagementAgent) {
  await management.tick();
  await management.settle();
  await management.tick();
  return fleet.heartbeats.at(-1);
}

const refusals = (
  logs: { message: string; fields?: Record<string, unknown> }[],
) => logs.filter((entry) => entry.message === "desired state refused");

describe("the desired state the agent acts on", () => {
  test(
    "a properly signed upgrade is applied: Flux is pinned to the signed chart, with the signed image",
    async () => {
      const cluster = await scriptedCluster();
      const { management } = managed(cluster);
      fleet.desired = await release("v1.2.0", { image: "1", chart: "a" });
      // Only the signed form names it: the reply's unsigned field says nothing.
      fleet.unsignedDesired = null;
      await tickAndReport(management);
      expect(cluster.pins).toEqual([`sha256:${"a".repeat(64)}`]);
      expect(cluster.pinnedImage()).toContain(`sha256:${"1".repeat(64)}`);
    },
    TIMEOUT_MS,
  );

  test(
    "a tampered reply naming another version or image is refused, and nothing is pinned",
    async () => {
      const cluster = await scriptedCluster();
      const { management, logs } = managed(cluster);
      fleet.desired = await release("v1.2.0", { image: "1", chart: "a" });
      const forged = await release("v6.6.6", { image: "6", chart: "6" });
      // Something between the service and the agent rewrites the reply: the unsigned field, and the
      // signed desired state's release, keeping its signature.
      fleet.tamper = (reply) => {
        reply.desired = forged;
        for (const entry of reply.commands as {
          kind?: string;
          desired?: unknown;
        }[])
          if (entry.kind === "desired-state") entry.desired = forged;
      };
      const last = await tickAndReport(management);
      expect(cluster.pins).toEqual([]);
      expect(cluster.pinnedImage()).toBe("");
      expect(last?.upgrade.journal).toContain(
        "desired state refused: signature does not verify",
      );
      expect(refusals(logs)[0]?.fields?.reason).toBe(
        "signature does not verify",
      );
    },
    TIMEOUT_MS,
  );

  test(
    "an unsigned desired state is refused: the reply's own fields install nothing",
    async () => {
      const cluster = await scriptedCluster();
      const { management } = managed(cluster);
      fleet.desired = await release("v1.2.0", { image: "1", chart: "a" });
      fleet.signedDesired = null;
      const last = await tickAndReport(management);
      expect(cluster.pins).toEqual([]);
      expect(last?.upgrade.journal).toContain(
        "desired state refused: the reply carries no signed desired state",
      );
    },
    TIMEOUT_MS,
  );

  test(
    "an expired desired state is refused",
    async () => {
      const cluster = await scriptedCluster();
      const { management } = managed(cluster);
      fleet.desired = await release("v1.2.0", { image: "1", chart: "a" });
      fleet.signedDesired = await fleet.signDesired({
        issuedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        expiresAt: new Date(Date.now() - 3_600_000).toISOString(),
      });
      const last = await tickAndReport(management);
      expect(cluster.pins).toEqual([]);
      expect(last?.upgrade.journal).toContain(
        "desired state refused: expired at",
      );
    },
    TIMEOUT_MS,
  );

  test(
    "a replayed desired state is refused, also after the agent restarts",
    async () => {
      const cluster = await scriptedCluster();
      // Signed earlier, naming a release: what someone in the path kept to send again later.
      fleet.desired = await release("v1.2.0", { image: "1", chart: "a" });
      const kept = await fleet.signDesired();
      // Since then the service has signed newer ones naming nothing, and the agent accepted one.
      fleet.desired = null;
      const first = managed(cluster);
      await first.management.tick();
      const accepted = JSON.parse(
        cluster.configMaps.get("openbot-agent-state")?.["desired.json"] ?? "{}",
      );
      expect(accepted).toEqual({
        installId,
        counter: fleet.counter,
        signature: expect.any(String),
      });
      // The old one comes back, with the unsigned field to match. The agent is a new process: the
      // counter it accepted is read back from its state ConfigMap.
      fleet.signedDesired = kept;
      fleet.unsignedDesired = kept.desired;
      const { management, logs } = managed(cluster);
      const last = await tickAndReport(management);
      expect(cluster.pins).toEqual([]);
      expect(last?.upgrade.journal).toContain(
        `desired state refused: replayed: counter ${kept.counter} is below ${accepted.counter}`,
      );
      expect(refusals(logs).length).toBeGreaterThan(0);
    },
    TIMEOUT_MS,
  );

  test(
    "the same signed desired state sent again is the one already accepted, not a replay",
    async () => {
      const cluster = await scriptedCluster();
      const { management } = managed(cluster);
      fleet.signedDesired = await fleet.signDesired();
      await management.tick();
      const last = await tickAndReport(management);
      expect(last?.upgrade.journal ?? "").not.toContain("refused");
    },
    TIMEOUT_MS,
  );

  test(
    "one signed for another install is refused",
    async () => {
      const cluster = await scriptedCluster();
      const { management } = managed(cluster);
      fleet.desired = await release("v1.2.0", { image: "1", chart: "a" });
      fleet.signedDesired = await fleet.signDesired({
        installId: otherInstall,
      });
      const last = await tickAndReport(management);
      expect(cluster.pins).toEqual([]);
      expect(last?.upgrade.journal).toContain(
        `desired state refused: signed for another install (${otherInstall})`,
      );
    },
    TIMEOUT_MS,
  );
});

describe("the release manifest crosses once, not with every heartbeat", () => {
  test(
    "once the agent holds the manifest, replies leave its text out, and the agent still applies the release",
    async () => {
      const cluster = await scriptedCluster();
      const { management } = managed(cluster);
      const wanted = await release("v1.2.0", { image: "1", chart: "a" });
      fleet.desired = wanted;
      // Paused at first, so the first reply's release waits and the second one's is applied.
      fleet.paused = true;
      await management.tick();
      fleet.paused = false;
      await management.tick();
      await management.settle();
      // The first heartbeat names no manifest and its reply carries it twice (the signed desired
      // state and the unsigned field older agents read); the second names the one it holds, and
      // its reply carries neither copy.
      expect(fleet.held.slice(-2)).toEqual([
        null,
        wanted.releaseManifestSha256,
      ]);
      const [first = 0, second = 0] = fleet.replyBytes.slice(-2);
      expect(first - second).toBeGreaterThan(2 * wanted.releaseManifest.length);
      expect(cluster.pins).toEqual([`sha256:${"a".repeat(64)}`]);
      expect(cluster.pinnedImage()).toContain(`sha256:${"1".repeat(64)}`);
    },
    TIMEOUT_MS,
  );

  test(
    "a changed release manifest is sent in full, and the agent holds the new one from then on",
    async () => {
      const cluster = await scriptedCluster();
      const { management } = managed(cluster);
      fleet.paused = true;
      const before = await release("v1.2.0", { image: "1", chart: "a" });
      fleet.desired = before;
      await management.tick();
      await management.tick();
      const after = await release("v1.3.0", { image: "3", chart: "c" });
      fleet.desired = after;
      await management.tick();
      await management.tick();
      expect(fleet.held.slice(-4)).toEqual([
        null,
        before.releaseManifestSha256,
        before.releaseManifestSha256,
        after.releaseManifestSha256,
      ]);
      const [, lean = 0, changed = 0, leanAgain = 0] =
        fleet.replyBytes.slice(-4);
      // The changed manifest comes once, in the signed desired state: an agent that names a held
      // manifest reads no unsigned copy, so none is sent.
      expect(changed - lean).toBeGreaterThan(after.releaseManifest.length);
      expect(changed - leanAgain).toBeGreaterThan(after.releaseManifest.length);
      expect(last(fleet.heartbeats)?.upgrade.journal ?? "").not.toContain(
        "refused",
      );
    },
    TIMEOUT_MS,
  );

  test(
    "a heartbeat that names no held manifest, as every older agent sends, gets it in every reply, as their contract reads it",
    async () => {
      const wanted = await release("v1.2.0", { image: "1", chart: "a" });
      fleet.desired = wanted;
      const client = new ManagementClient(url, agent().credentials);
      const cluster = await scriptedCluster();
      const { management } = managed(cluster);
      await management.tick();
      const heartbeat = last(fleet.heartbeats);
      if (!heartbeat) throw new Error("no heartbeat sent");
      for (let beat = 0; beat < 3; beat++) {
        const reply = await client.heartbeat(heartbeat);
        // An older agent reads the reply strictly, with the manifest required in both places.
        const strict = HeartbeatReply.parse(reply);
        expect(strict.desired?.releaseManifest).toBe(wanted.releaseManifest);
        const signed = strict.commands.find(
          (entry) => entry.kind === "desired-state",
        ) as SignedDesiredState | undefined;
        expect(signed?.desired?.releaseManifest).toBe(wanted.releaseManifest);
      }
    },
    TIMEOUT_MS,
  );

  test(
    "a reply that leaves out a manifest the agent does not hold is refused, and the next heartbeat names none",
    async () => {
      const cluster = await scriptedCluster();
      const { management, logs } = managed(cluster);
      const wanted = await release("v1.2.0", { image: "1", chart: "a" });
      fleet.desired = wanted;
      fleet.tamper = (reply) => {
        for (const entry of reply.commands as {
          kind?: string;
          desired?: { releaseManifest?: string };
        }[])
          if (entry.kind === "desired-state")
            delete entry.desired?.releaseManifest;
      };
      await management.tick();
      expect(refusals(logs)[0]?.fields?.reason).toBe(
        "the reply leaves out a release manifest this agent does not hold",
      );
      expect(cluster.pins).toEqual([]);
      fleet.tamper = null;
      await tickAndReport(management);
      expect(fleet.held.slice(-3)).toEqual([
        null,
        null,
        wanted.releaseManifestSha256,
      ]);
      expect(cluster.pins).toEqual([`sha256:${"a".repeat(64)}`]);
    },
    TIMEOUT_MS,
  );
});

function last<T>(items: T[]) {
  return items.at(-1);
}

describe("downgrades", () => {
  /** The agent has accepted v1.2.0, and Flux is pinned to it. */
  async function acceptedCluster(extra: Record<string, unknown> = {}) {
    const accepted = await release("v1.2.0", {
      from: ["v1.1.0"],
      image: "2",
      chart: "b",
    });
    const cluster = await scriptedCluster({
      "state.json": JSON.stringify({
        accepted: {
          version: accepted.version,
          manifest: accepted.releaseManifest,
          digest: accepted.charts.openbot.digest,
        },
        previous: null,
        paused: false,
        suspendedByAgent: false,
        rolledBackFrom: null,
        firstInstall: null,
        handledCommands: [],
        ...extra,
      }),
    });
    return { cluster, accepted };
  }

  test("older means an older release version; a main build's name is not one", () => {
    // Release tags as published, release candidates, and the broken builds the kind test makes.
    expect(olderRelease("v1.1.0", "v1.2.0")).toBe(true);
    expect(olderRelease("v1.2.0-rc.3", "v1.2.0")).toBe(true);
    expect(olderRelease("v1.9.0", "v1.10.0")).toBe(true);
    expect(olderRelease("v1.2.0", "v1.1.0")).toBe(false);
    expect(olderRelease("v1.2.0", "v1.2.0")).toBe(false);
    expect(olderRelease("v1.1.1-rc.1-broken", "v1.1.1-rc.1")).toBe(false);
    // A main build (main-<date>-<run>) has no release version to order by: its signed manifest's
    // upgrade path decides, as for any move.
    expect(olderRelease("main-20261119-219", "v1.2.0")).toBe(false);
    expect(olderRelease("v1.2.0", "main-20261119-219")).toBe(false);
  });

  test(
    "a signed release older than the accepted one is refused, logged and reported",
    async () => {
      const { cluster } = await acceptedCluster();
      const { management, logs } = managed(cluster);
      // Signed, and its manifest even lists the installed version as one it upgrades from.
      fleet.desired = await release("v1.1.0", {
        from: ["v1.2.0"],
        image: "1",
        chart: "a",
      });
      const last = await tickAndReport(management);
      expect(cluster.pins).toEqual([]);
      expect(logs.some((entry) => entry.message === "operation failed")).toBe(
        false,
      );
      expect(last?.upgrade.state).toBe("idle");
      expect(last?.upgrade.journal).toContain(
        "downgrade to v1.1.0 refused: v1.2.0 is installed",
      );
      expect(logs.some((entry) => entry.message === "downgrade refused")).toBe(
        true,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "after a signed rollback, the release rolled back to is no downgrade and the one rolled back from waits",
    async () => {
      const { cluster, accepted } = await acceptedCluster({
        rolledBackFrom: "v1.3.0",
      });
      // Flux is on the accepted release: a desired state naming it changes nothing.
      const { management } = managed(cluster);
      await management.tick();
      const oci = await cluster.kube.get<FluxObject>(
        "openbot-system",
        OCI,
        "openbot",
      );
      expect(oci).not.toBeNull();
      await cluster.kube.patch("openbot-system", OCI, "openbot", {
        spec: { ref: { digest: accepted.charts.openbot.digest } },
      });
      cluster.pins.length = 0;
      fleet.desired = accepted;
      let last = await tickAndReport(management);
      expect(last?.upgrade.journal ?? "").not.toContain("refused");
      expect(cluster.pins).toEqual([]);
      // The release it was rolled back from is not moved to again.
      fleet.desired = await release("v1.3.0", {
        from: ["v1.2.0"],
        image: "3",
        chart: "c",
      });
      last = await tickAndReport(management);
      expect(last?.upgrade.journal ?? "").not.toContain("refused");
      expect(cluster.pins).toEqual([]);
    },
    TIMEOUT_MS,
  );
});
