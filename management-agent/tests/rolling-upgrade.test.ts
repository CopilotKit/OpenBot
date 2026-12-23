/**
 * AN UPGRADE THAT MIGRATES ROLLS: THE SERVER NEVER STOPS UNLESS THE RELEASE DECLARES DOWNTIME.
 *
 * Every OpenBot Cloud upgrade of 1.2.7 and 1.2.8 was a full outage: the agent scaled the server to
 * zero, backed up, then let Flux apply the release, and the ALB answered 503 for minutes until the
 * new pods passed its health check. The release said `requiresDowntime: false`; the agent stopped
 * the server because the database changed and `rollbackCompatible` was false.
 *
 * `rollbackCompatible` says whether the previous release may be returned to as the recovery
 * (`restart-previous`); false means recovery is restoring the backup. Whether the previous release
 * keeps working while the new one migrates is `requiresDowntime` (docs/api-and-migrations.md, rules
 * 1, 7 and 9). So an upgrade without downtime takes its backup with the server serving and leaves
 * the release to the chart's rolling update; only one that declares downtime stops the server.
 *
 * The agent runs as it does on a cluster: a heartbeat over mutual TLS to the fake management
 * service, which signs the desired release; the Kubernetes API is fake-kube-api.ts, with the
 * controllers this upgrade touches acting as Kubernetes', Flux's and Helm's do. The Deployment
 * controller rolls: new pods are ready before old ones go, so a template change never leaves the
 * server with none; scaled to zero, every pod goes. helm-controller, asked to reconcile the pinned
 * chart, applies the release (the server's image and identity, and its replicas as the chart
 * declares them) and reports Ready. The backup Job completes once created.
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
import published from "../../shared/fixtures/releases/published-v1.2.0.json";
import { promotionValues } from "../../shared/kubernetes-promotion";
import { releaseManifestDigest } from "../../shared/management-contract";
import { parseReleaseManifest } from "../../shared/release-manifest";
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
const installId = "3e8a1b6c-5d2f-4a7e-9c1b-0f6d2e8a4b71";
const SYSTEM = "openbot-system";
const PRODUCT = "openbot";
const SERVER_LABELS = {
  "app.kubernetes.io/instance": "openbot",
  "app.kubernetes.io/component": "server",
};
/** The replicas the chart declares for the server, as OpenBot Cloud runs it. */
const REPLICAS = 3;
const FROM_CHART = `sha256:${"1".repeat(64)}`;
const TO_CHART = `sha256:${"2".repeat(64)}`;

/** v1.2.0 as published: no downtime, `rollbackCompatible: false`, recovery by restoring a backup. */
const FROM = JSON.stringify(published);
/** The next release, shaped as 1.2.8's policy was: a migration, no downtime, restore-backup. */
function next(requiresDowntime: boolean) {
  const manifest = structuredClone(published);
  manifest.version = "v1.2.1";
  manifest.source.commit = "8".repeat(40);
  manifest.upgrade.fromVersions = ["v1.2.0"];
  manifest.upgrade.requiresDowntime = requiresDowntime;
  manifest.compatibility.database.from = [published.compatibility.database.to];
  manifest.compatibility.database.to = "0188_audit_events_redacted_index";
  manifest.artifacts.images.openbot.reference = `ghcr.io/copilotkit/openbot@sha256:${"9".repeat(64)}`;
  return manifest;
}

let pki: TestPki;
let fleet: FakeManagementService;
let url = "";
let internalStatus: Mock<typeof fetch>;
const apis: FakeKubeApi[] = [];
/** The cluster the internal status Service answers from: the release its server pods run. */
let answering: FakeKubeApi | null = null;

beforeAll(async () => {
  pki = makePki(installId, ["127.0.0.1"]);
  fleet = new FakeManagementService(pki, installId);
  url = `https://127.0.0.1:${await fleet.start()}`;
});
// Each test's own spy: tests/support/each-test-starts-clean.ts restores every spy after each test.
beforeEach(() => {
  const realFetch = globalThis.fetch;
  const statusUrl = internalReleaseUrl(agent().config);
  // The server's internal status Service: /release names the release its pods run, while any run.
  internalStatus = spyOn(globalThis, "fetch").mockImplementation(((
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const target = input instanceof Request ? input.url : String(input);
    if (target !== statusUrl) return realFetch(input, init);
    const server = answering?.object("Deployment", PRODUCT, "openbot-server");
    if (!answering || !serverPods(answering).length || !server)
      return Promise.reject(new TypeError("fetch failed: connection refused"));
    return Promise.resolve(
      Response.json({
        version:
          server.spec.template.metadata.annotations["openbot.ai/release"],
        distributionId: published.distribution.id,
        repository: published.distribution.repository,
        channel: published.distribution.channel,
      }),
    );
  }) as typeof fetch);
});
afterEach(() => internalStatus.mockRestore());
afterAll(() => {
  for (const api of apis) api.stop();
  fleet.stop();
  rmSync(pki.directory, { recursive: true, force: true });
});

function agent(chart: "openbot" | "bundle" = "openbot"): ReadyAgent {
  const config = AgentConfig.parse({
    managementUrl: url || "https://127.0.0.1:1",
    installId,
    cloud: "other",
    commandPublicKey:
      fleet?.publicKey || Buffer.alloc(32, 7).toString("base64"),
    window: null,
    agentNamespace: SYSTEM,
    product: {
      chart,
      releaseName: "openbot",
      namespace: PRODUCT,
      helmRelease: "openbot",
      ociRepository: "openbot",
      pinsConfigMap: "openbot-agent-pins",
      source: {
        url: "oci://registry.example.test/charts/openbot",
        digest: FROM_CHART,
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
    backup: { kind: "command", timeoutSeconds: 900 },
    stateConfigMap: "openbot-agent-state",
    supportBundle: { pvc: "openbot-support-bundles" },
  }) as ReadyAgent["config"];
  return {
    config,
    credentials: { cert: pki?.client.cert, key: pki?.client.key, ca: pki?.ca },
    jobs: {
      backup: `apiVersion: batch/v1
kind: Job
metadata:
  name: openbot-backup-__OPERATION__
  namespace: ${SYSTEM}
spec:
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: backup
          image: postgres:17
          command: ["pg_dump"]
`,
      supportBundle: "kind: Job\n",
    },
  };
}

/** The names of the server's pods. */
const serverPods = (api: FakeKubeApi) =>
  api
    .all("Pod", PRODUCT)
    .filter(
      (pod) =>
        pod.metadata.labels?.["app.kubernetes.io/component"] === "server",
    )
    .map((pod) => pod.metadata.name);

/**
 * A cluster running v1.2.0 with the agent having accepted it, and the controllers beside it. What
 * happened is recorded: the server's ready pods after every change, every replica count the server
 * Deployment was set to, how many server pods ran while the backup ran, and the order of the backup
 * and the release.
 */
async function cluster(candidate: ReturnType<typeof next>, from = FROM) {
  const api = new FakeKubeApi(pki);
  apis.push(api);
  await api.start();
  answering = api;
  const seen = {
    /** Ready server pods after each change the controllers made. */
    serving: [] as number[],
    /** Every `spec.replicas` the server Deployment was written with. */
    replicas: [] as number[],
    /** Server pods running when the backup Job was created. */
    servingAtBackup: null as number | null,
    /** "backup" and "release", in the order they happened. */
    order: [] as string[],
  };

  /** The Deployment controller, rolling: new pods are ready before old ones go. */
  let podCount = 0;
  const rollOut = (deployment: KubeObject) => {
    const replicas = deployment.spec.replicas ?? 1;
    const template = JSON.stringify(deployment.spec.template);
    const current = (pod: KubeObject) =>
      pod.metadata.annotations?.template === template;
    const pods = api
      .all("Pod", PRODUCT)
      .filter(
        (pod) =>
          pod.metadata.labels?.["app.kubernetes.io/component"] === "server",
      );
    const keep = pods.filter(current).slice(0, replicas);
    for (let index = keep.length; index < replicas; index++)
      api.put({
        apiVersion: "v1",
        kind: "Pod",
        metadata: {
          name: `openbot-server-${++podCount}`,
          namespace: PRODUCT,
          labels: SERVER_LABELS,
          annotations: { template },
        },
        status: {
          phase: "Running",
          conditions: [{ type: "Ready", status: "True" }],
        },
      });
    for (const pod of pods)
      if (!keep.includes(pod)) api.remove("Pod", PRODUCT, pod.metadata.name);
    deployment.status = {
      observedGeneration: deployment.metadata.generation,
      replicas,
      updatedReplicas: replicas,
      availableReplicas: replicas,
      readyReplicas: replicas,
    };
    seen.serving.push(serverPods(api).length);
  };

  const fromManifest = JSON.parse(from);
  const server = api.put({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: {
      name: "openbot-server",
      namespace: PRODUCT,
      labels: SERVER_LABELS,
    },
    spec: {
      replicas: REPLICAS,
      selector: { matchLabels: SERVER_LABELS },
      template: {
        metadata: {
          labels: SERVER_LABELS,
          annotations: promotionValues(fromManifest, {
            repository: "ghcr.io/copilotkit/openbot",
            tag: fromManifest.version,
            digest: "",
          }).server.podAnnotations,
        },
        spec: {
          containers: [
            {
              name: "server",
              image: `ghcr.io/copilotkit/openbot:v1.2.0@${fromManifest.artifacts.images.openbot.reference.split("@")[1]}`,
            },
          ],
        },
      },
    },
  });
  rollOut(server);
  api.put({
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: "openbot-agent-state", namespace: SYSTEM },
    data: {
      "state.json": JSON.stringify({
        accepted: { version: "v1.2.0", manifest: from, digest: FROM_CHART },
        previous: null,
        paused: false,
        suspendedByAgent: false,
        rolledBackFrom: null,
        firstInstall: null,
        handledCommands: [],
      }),
    },
  });

  /** helm-controller: the pinned chart's release goes on, as the chart declares it. */
  const helm = (release: KubeObject, token: string) => {
    const digest = api.object("OCIRepository", SYSTEM, "openbot")?.spec.ref
      ?.digest;
    if (digest === TO_CHART) {
      seen.order.push("release");
      const deployment = api.object("Deployment", PRODUCT, "openbot-server");
      if (!deployment) throw new Error("no server Deployment");
      const [repository = "", imageDigest = ""] =
        candidate.artifacts.images.openbot.reference.split("@");
      deployment.spec.replicas = REPLICAS;
      deployment.spec.template.metadata.annotations = promotionValues(
        parseReleaseManifest(structuredClone(candidate)),
        { repository, tag: candidate.version, digest: imageDigest },
      ).server.podAnnotations;
      deployment.spec.template.spec.containers = [
        {
          name: "server",
          image: `${repository}:${candidate.version}@${imageDigest}`,
        },
      ];
      deployment.metadata.generation =
        (deployment.metadata.generation ?? 1) + 1;
      seen.replicas.push(REPLICAS);
      rollOut(deployment);
    }
    release.status = {
      observedGeneration: release.metadata.generation,
      lastHandledReconcileAt: token,
      lastAttemptedRevisionDigest: digest,
      conditions: [
        {
          type: "Ready",
          status: "True",
          reason: "UpgradeSucceeded",
          message: "Helm upgrade succeeded",
        },
      ],
    };
  };

  api.onWrite = (object) => {
    if (object.kind === "Deployment") {
      seen.replicas.push(object.spec.replicas ?? 1);
      rollOut(object);
    }
    if (
      object.kind === "Job" &&
      object.metadata.name.startsWith("openbot-backup-")
    ) {
      seen.order.push("backup");
      seen.servingAtBackup = serverPods(api).length;
      object.status = { succeeded: 1 };
    }
    if (object.kind === "HelmRelease") {
      const token =
        object.metadata.annotations?.["reconcile.fluxcd.io/requestedAt"];
      if (token && object.status?.lastHandledReconcileAt !== token)
        helm(object, token);
    }
  };
  return { api, kube: new Kube(api.kubeConfig()), seen };
}

async function upgradeTo(candidate: ReturnType<typeof next>) {
  return upgradeFrom(FROM, candidate, "openbot");
}

/** The upgrade from the accepted release `from` (its manifest, as JSON), with the product chart. */
async function upgradeFrom(
  from: string,
  candidate: ReturnType<typeof next>,
  chart: "openbot" | "bundle",
) {
  const c = await cluster(candidate, from);
  const manifest = JSON.stringify(candidate);
  fleet.desired = {
    version: candidate.version,
    releaseManifestSha256: await releaseManifestDigest(manifest),
    releaseManifest: manifest,
    charts: {
      openbot: {
        ref: "oci://registry.example.test/charts/openbot",
        digest: TO_CHART,
      },
      bundle: {
        ref: "oci://registry.example.test/charts/openbot-bundle",
        digest: TO_CHART,
      },
    },
  };
  const ready = agent(chart);
  const logs: { message: string; fields?: Record<string, unknown> }[] = [];
  const management = new ManagementAgent(
    ready,
    c.kube,
    new ManagementClient(url, ready.credentials),
    (message, fields) => logs.push({ message, fields }),
  );
  await management.tick();
  await management.settle();
  fleet.desired = null;
  const state = c.api.object("ConfigMap", SYSTEM, "openbot-agent-state")?.data;
  return {
    ...c,
    journal: JSON.parse(state?.["journal.json"] ?? "{}"),
    accepted: JSON.parse(state?.["state.json"] ?? "{}").accepted,
    phases: logs
      .filter((entry) => entry.message === "promotion")
      .map((entry) => entry.fields?.phase),
  };
}

describe("an upgrade whose release migrates the database", () => {
  test(
    "without downtime: the backup is taken with the server serving, the release rolls, and the server never stops",
    async () => {
      const candidate = next(false);
      // The shape that took OpenBot Cloud down on 1.2.7 and 1.2.8.
      expect(candidate.compatibility.database.rollbackCompatible).toBe(false);
      expect(candidate.compatibility.database.to).not.toBe(
        published.compatibility.database.to,
      );
      const upgrade = await upgradeTo(candidate);

      expect(upgrade.journal.phase).toBe("accepted");
      expect(upgrade.accepted?.version).toBe(candidate.version);
      // The backup was taken, and first.
      expect(upgrade.journal.backupReference).toMatch(/^openbot-/);
      expect(upgrade.seen.order).toEqual(["backup", "release"]);
      // With every server still serving.
      expect(upgrade.seen.servingAtBackup).toBe(REPLICAS);
      expect(upgrade.phases).not.toContain("quiescing");
      // Never scaled to zero, and never a moment with no server pod.
      expect(upgrade.seen.replicas).not.toContain(0);
      expect(Math.min(...upgrade.seen.serving)).toBeGreaterThan(0);
      expect(upgrade.journal.previousReplicas).toBeUndefined();
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "with downtime declared: the server stops before the backup, then comes back on the new release",
    async () => {
      const upgrade = await upgradeTo(next(true));

      expect(upgrade.journal.phase).toBe("accepted");
      expect(upgrade.phases).toContain("quiescing");
      expect(upgrade.seen.order).toEqual(["backup", "release"]);
      // Stopped, and the backup ran with no server pod left.
      expect(upgrade.seen.replicas).toContain(0);
      expect(upgrade.seen.servingAtBackup).toBe(0);
      expect(upgrade.journal.previousReplicas).toBe(REPLICAS);
      // Then back at its replicas, on the new release.
      const server = upgrade.api.object(
        "Deployment",
        PRODUCT,
        "openbot-server",
      );
      expect(server?.spec.replicas).toBe(REPLICAS);
      expect(serverPods(upgrade.api)).toHaveLength(REPLICAS);
    },
    TEST_TIMEOUT_MS,
  );
});

/**
 * THE BUNDLE INSTALLS INTELLIGENCE TOO, ON THE SAME SERVER, AND AN UPGRADE MOVES BOTH. A bundle
 * release whose OpenBot database is unchanged can still migrate Intelligence's, so the agent backs up
 * when either database changes. A manifest that does not say what Intelligence's database becomes
 * (`compatibility.intelligenceDatabase`, every release before it) is read as changing it.
 */
describe("a bundle upgrade whose OpenBot database does not change", () => {
  /** OpenBot's database exactly as v1.2.0 left it, and nothing that would ask for a backup. */
  function unchanged(intelligence?: { from: string; to: string }) {
    const from = structuredClone(published) as typeof published & {
      compatibility: { intelligenceDatabase?: { to: string } };
    };
    const candidate = next(false) as typeof from;
    candidate.compatibility.database.to = published.compatibility.database.to;
    candidate.compatibility.database.rollbackCompatible = true;
    candidate.upgrade.recovery = "restart-previous";
    if (intelligence) {
      from.compatibility.intelligenceDatabase = { to: intelligence.from };
      candidate.compatibility.intelligenceDatabase = { to: intelligence.to };
    }
    return { from: JSON.stringify(from), candidate };
  }

  test(
    "Intelligence's database changes: the bundle takes a backup first",
    async () => {
      const { from, candidate } = unchanged({
        from: "intelligence-0017",
        to: "intelligence-0018",
      });
      const upgrade = await upgradeFrom(from, candidate, "bundle");
      expect(upgrade.journal.phase).toBe("accepted");
      expect(upgrade.journal.backupReference).toMatch(/^openbot-/);
      expect(upgrade.seen.order).toEqual(["backup", "release"]);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "the manifest does not say what Intelligence's database becomes: the bundle takes a backup",
    async () => {
      const { from, candidate } = unchanged();
      const upgrade = await upgradeFrom(from, candidate, "bundle");
      expect(upgrade.journal.phase).toBe("accepted");
      expect(upgrade.journal.backupReference).toMatch(/^openbot-/);
      expect(upgrade.seen.order).toEqual(["backup", "release"]);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "neither database changes: no backup",
    async () => {
      const { from, candidate } = unchanged({
        from: "intelligence-0018",
        to: "intelligence-0018",
      });
      const upgrade = await upgradeFrom(from, candidate, "bundle");
      expect(upgrade.journal.phase).toBe("accepted");
      expect(upgrade.journal.backupReference).toBe("none");
      expect(upgrade.seen.order).toEqual(["release"]);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "the openbot chart installs no Intelligence: no backup",
    async () => {
      const { from, candidate } = unchanged();
      const upgrade = await upgradeFrom(from, candidate, "openbot");
      expect(upgrade.journal.phase).toBe("accepted");
      expect(upgrade.journal.backupReference).toBe("none");
      expect(upgrade.seen.order).toEqual(["release"]);
    },
    TEST_TIMEOUT_MS,
  );
});
