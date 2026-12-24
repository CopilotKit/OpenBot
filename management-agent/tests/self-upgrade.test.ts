/**
 * THE AGENT MOVES ITS OWN RELEASE TO THE RELEASE'S AGENT CHART, FIRST.
 *
 * Every release the management service moves an install to names the release's openbot-agent chart
 * too (`charts.agent`). An agent whose chart sets up its own upgrade names its chart on every
 * heartbeat, and only such an agent is signed that chart: one from before it reads `charts` strictly
 * and would refuse the whole desired state. Inside the window, before anything of the product is
 * touched, the agent has Flux pull the agent chart by digest and check its signature, journals the
 * upgrade, and starts the chart's upgrade Job on the archive Flux verified. The agent that runs once
 * the Job has finished reads its verdict: the new agent accepts it and goes on to the product; the
 * agent Helm put back after a failure stops in recovery-required with Helm's reason, which the
 * management service raises as an alert, and nothing else upgrades until a person clears it.
 *
 * The agent runs as it does on a cluster, through real heartbeats over mutual TLS to the fake
 * management service, which signs as the service does. The Kubernetes API is fake-kube-api.ts, with
 * source-controller answering as it does: Ready and SourceVerified for a chart signed with the
 * install's key, its artifact served at the address it gives (fluxcd.io/flux/components/source/
 * ocirepositories). The Job itself is the kind test's: agent-kind.test.ts runs the real Helm upgrade.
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
import { rmSync } from "node:fs";
import { z } from "zod";
import published from "../../shared/fixtures/releases/published-v1.1.0.json";
import {
  type DesiredState,
  forAgent,
  releaseManifestDigest,
} from "../../shared/management-contract";
import { waitUntil } from "../../tests/support/wait-until";
import { ManagementAgent } from "../src/agent";
import { ManagementClient } from "../src/client";
import { AgentConfig, type ReadyAgent, SelfUpgradeConfig } from "../src/config";
import { Kube } from "../src/kube";
import { agentUpgradeTarget } from "../src/self-upgrade";
import { internalReleaseUrl } from "../src/status";
import { FakeKubeApi, type KubeObject } from "./fake-kube-api";
import {
  FakeManagementService,
  makePki,
  type TestPki,
} from "./fake-management-service";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (5,115 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(30_000);

const TEST_TIMEOUT_MS = 60_000;
const installId = "4e2a9c1b-7d3f-4b8e-a6c5-2f1e0d9b8a76";
const NAMESPACE = "openbot-system";
const PRODUCT = `sha256:${"1".repeat(64)}`;
const AGENT_CHART = `sha256:${"a".repeat(64)}`;
const MANIFEST = JSON.stringify(published);
const OLD = "1.2.14";
const NEW = "1.2.15";
const artifactUrl = (digest: string) =>
  `http://source-controller.${NAMESPACE}.svc.cluster.local./ocirepository/${NAMESPACE}/openbot-agent-chart/${digest.slice(7)}.tar.gz`;

/** The chart's upgrade Job, as templates/_agent-upgrade-job.tpl renders it (trimmed). */
const JOB_TEMPLATE = `apiVersion: batch/v1
kind: Job
metadata:
  name: openbot-agent-upgrade-__OPERATION__
  namespace: ${NAMESPACE}
  labels:
    app.kubernetes.io/component: agent-upgrade
spec:
  backoffLimit: 0
  template:
    spec:
      serviceAccountName: openbot-agent-upgrader
      restartPolicy: Never
      containers:
        - name: helm
          image: ghcr.io/copilotkit/openbot-management-agent:v${OLD}
          command:
            - helm
            - upgrade
            - "openbot-agent"
            - "__CHART__"
            - --namespace
            - "${NAMESPACE}"
            - --reset-then-reuse-values
            - --rollback-on-failure
            - --wait=watcher
`;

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
  const statusUrl = internalReleaseUrl(agent(OLD).config);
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

/** A Kubernetes API with source-controller beside it: every chart verifies, and helm-controller
 * fails the product's install (the fake cluster runs no workloads), so an operation ends at once. */
async function cluster() {
  const api = new FakeKubeApi(pki);
  apis.push(api);
  await api.start();
  api.onWrite = (object) => {
    const token =
      object.metadata.annotations?.["reconcile.fluxcd.io/requestedAt"];
    if (!token || object.status?.lastHandledReconcileAt === token) return;
    const generation = object.metadata.generation;
    const at = { observedGeneration: generation };
    if (object.kind === "OCIRepository") {
      if (object.spec.suspend) return;
      const digest = object.spec.ref?.digest ?? "";
      object.status = {
        observedGeneration: generation,
        lastHandledReconcileAt: token,
        artifact: {
          revision: digest,
          digest,
          url:
            object.metadata.name === "openbot-agent-chart"
              ? artifactUrl(digest)
              : `http://source-controller/${digest}.tar.gz`,
        },
        conditions: [
          { type: "Ready", status: "True", reason: "Succeeded", ...at },
          {
            type: "SourceVerified",
            status: "True",
            reason: "Succeeded",
            ...at,
          },
        ],
      };
      return;
    }
    if (object.kind === "HelmRelease")
      object.status = {
        observedGeneration: generation,
        lastHandledReconcileAt: token,
        lastAttemptedRevisionDigest: (
          api.object("OCIRepository", NAMESPACE, "openbot")?.status?.artifact as
            | { digest?: string }
            | undefined
        )?.digest,
        conditions: [
          {
            type: "Ready",
            status: "False",
            reason: "InstallFailed",
            message: "the fake cluster runs no workloads",
            ...at,
          },
        ],
      };
  };
  return {
    api,
    kube: new Kube(api.kubeConfig()),
    source: (name: string) => api.object("OCIRepository", NAMESPACE, name),
    jobs: () =>
      api
        .all("Job", NAMESPACE)
        .filter((job) =>
          job.metadata.name.startsWith("openbot-agent-upgrade-"),
        ) as KubeObject[],
    journal: () => {
      const data = api.object("ConfigMap", NAMESPACE, "openbot-agent-state")
        ?.data as Record<string, string> | undefined;
      return data?.["journal.json"] ? JSON.parse(data["journal.json"]) : null;
    },
  };
}

/** An agent running from agent chart `chartVersion`; null: a chart from before its own upgrade. */
function agent(chartVersion: string | null): ReadyAgent {
  const config = AgentConfig.parse({
    managementUrl: url || "https://127.0.0.1:1",
    installId,
    cloud: "other",
    commandPublicKey:
      fleet?.publicKey || Buffer.alloc(32, 7).toString("base64"),
    window: null,
    agentNamespace: NAMESPACE,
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
    credentials: { cert: pki?.client.cert, key: pki?.client.key, ca: pki?.ca },
    jobs: { backup: "kind: Job\n", supportBundle: "kind: Job\n" },
    ...(chartVersion
      ? {
          selfUpgrade: {
            config: SelfUpgradeConfig.parse({
              releaseName: "openbot-agent",
              chartVersion,
              url: "oci://registry.example.test/charts/openbot-agent",
              ociRepository: "openbot-agent-chart",
              timeoutSeconds: 600,
            }),
            job: JOB_TEMPLATE,
          },
        }
      : {}),
  };
}

async function desire() {
  fleet.desired = {
    version: published.version,
    releaseManifestSha256: await releaseManifestDigest(MANIFEST),
    releaseManifest: MANIFEST,
    charts: {
      openbot: {
        ref: "oci://registry.example.test/charts/openbot",
        digest: PRODUCT,
      },
      bundle: {
        ref: "oci://registry.example.test/charts/openbot-bundle",
        digest: PRODUCT,
      },
      agent: {
        ref: "oci://registry.example.test/charts/openbot-agent",
        digest: AGENT_CHART,
        version: NEW,
      },
    },
  };
}

const managementAgent = (ready: ReadyAgent, kube: Kube) =>
  new ManagementAgent(
    ready,
    kube,
    new ManagementClient(url, ready.credentials),
    () => {},
  );

describe("the agent's own upgrade, before the product's", () => {
  test(
    "inside the window: Flux pulls and checks the agent chart, then the upgrade Job runs on what Flux verified; a failed Job stops in recovery-required with Helm's reason, the product untouched",
    async () => {
      const c = await cluster();
      const ready = agent(OLD);
      const management = managementAgent(ready, c.kube);
      await desire();
      await management.tick();
      await waitUntil(() => c.jobs().length === 1, "the agent's upgrade Job", {
        every: 100,
      });

      // The heartbeat named the agent's chart, so the agent chart was signed to it.
      expect(fleet.agentCharts.at(-1)).toBe(OLD);
      // Flux was asked for exactly that chart, from the product's registry, with the install's key.
      const source = c.source("openbot-agent-chart");
      expect(source?.spec.url).toBe(
        "oci://registry.example.test/charts/openbot-agent",
      );
      expect(source?.spec.ref?.digest).toBe(AGENT_CHART);
      expect(source?.spec.verify).toEqual({
        provider: "cosign",
        secretRef: { name: "openbot-agent-cosign" },
      });
      // The Job upgrades the agent's own release from the archive Flux verified.
      const job = c.jobs()[0] as KubeObject;
      const command = job.spec.template.spec.containers[0].command as string[];
      expect(command.slice(0, 4)).toEqual([
        "helm",
        "upgrade",
        "openbot-agent",
        artifactUrl(AGENT_CHART),
      ]);
      expect(command).toContain("--reset-then-reuse-values");
      expect(command).toContain("--rollback-on-failure");
      // Journaled before the Job, so whichever agent runs next waits for it.
      const journal = c.journal();
      expect(journal.component).toBe("agent");
      expect(journal.phase).toBe("promoting");
      expect(journal.job).toBe(job.metadata.name);
      expect(journal.chart).toEqual({ version: NEW, digest: AGENT_CHART });
      // Nothing of the product was touched: its chart not checked, its source not pinned.
      expect(c.source("openbot-signature-check")).toBeUndefined();
      expect(c.source("openbot")?.spec.ref?.digest).not.toBe(PRODUCT);

      // Helm failed and put the previous release back; its last lines are the pod's message.
      c.api.put({
        apiVersion: "v1",
        kind: "Pod",
        metadata: {
          name: `${job.metadata.name}-x7k2p`,
          namespace: NAMESPACE,
          labels: { "job-name": job.metadata.name },
        },
        status: {
          containerStatuses: [
            {
              state: {
                terminated: {
                  exitCode: 1,
                  message:
                    "Error: UPGRADE FAILED: release openbot-agent failed, and has been rolled back due to rollback-on-failure being set: context deadline exceeded",
                },
              },
            },
          ],
        },
      });
      const stored = c.api.object("Job", NAMESPACE, job.metadata.name);
      if (!stored) throw new Error("the Job is gone");
      stored.status = {
        failed: 1,
        conditions: [
          { type: "Failed", status: "True", message: "BackoffLimitExceeded" },
        ],
      };
      await waitUntil(
        () => c.journal()?.phase === "recovery-required",
        "the failed Job journaled as recovery-required",
        { every: 100 },
      );
      await management.settle();

      const stopped = c.journal();
      expect(stopped.error).toContain("Helm put the previous agent back");
      expect(stopped.error).toContain("has been rolled back");
      expect(stopped.recovery).toContain("remove journal.json");

      // The heartbeat says recovery-required, which the service raises as its alert, and nothing
      // more runs: no second Job, the product still untouched.
      await management.tick();
      await management.settle();
      const last = fleet.heartbeats.at(-1);
      expect(last?.upgrade.state).toBe("recovery-required");
      expect(last?.upgrade.journal).toContain("has been rolled back");
      expect(c.jobs()).toHaveLength(1);
      expect(c.source("openbot-signature-check")).toBeUndefined();
      fleet.desired = null;
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "the new agent finds the Job succeeded, accepts its own upgrade and goes on to the product",
    async () => {
      const c = await cluster();
      const name = "openbot-agent-upgrade-261208120000-abc123";
      c.api.put({
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: "openbot-agent-state", namespace: NAMESPACE },
        data: {
          "journal.json": JSON.stringify({
            operation: crypto.randomUUID(),
            phase: "promoting",
            fromVersion: `agent chart ${OLD}`,
            toVersion: `agent chart ${NEW}`,
            namespace: NAMESPACE,
            release: "openbot-agent",
            backupReference: "none",
            databaseMayHaveChanged: false,
            recovery: "remove journal.json",
            component: "agent",
            chart: { version: NEW, digest: AGENT_CHART },
            job: name,
            startedAt: new Date().toISOString(),
          }),
        },
      });
      c.api.put({
        apiVersion: "batch/v1",
        kind: "Job",
        metadata: { name, namespace: NAMESPACE },
        status: { succeeded: 1 },
      });
      const ready = agent(NEW);
      const management = managementAgent(ready, c.kube);
      await desire();
      await management.tick();
      await waitUntil(
        () => c.journal()?.phase === "accepted",
        "the agent's own upgrade accepted",
        { every: 100 },
      );
      await management.settle();
      expect(fleet.agentCharts.at(-1)).toBe(NEW);
      expect(fleet.heartbeats.at(-1)?.upgrade.state).not.toBe(
        "recovery-required",
      );

      // On its chart now, the agent moves on to the product: its chart is the one checked next.
      await management.tick();
      await waitUntil(
        () => c.source("openbot-signature-check")?.spec.ref?.digest === PRODUCT,
        "the product's chart checked next",
        { every: 100 },
      );
      await management.settle();
      // No second upgrade of the agent: only the Job that finished.
      expect(c.jobs().map((job) => job.metadata.name)).toEqual([name]);
      fleet.desired = null;
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "an agent from before it names no chart, is never sent the agent chart, and goes straight to the product",
    async () => {
      const c = await cluster();
      const management = managementAgent(agent(null), c.kube);
      await desire();
      await management.tick();
      await waitUntil(
        () => c.source("openbot-signature-check")?.spec.ref?.digest === PRODUCT,
        "the product's chart checked",
        { every: 100 },
      );
      await management.settle();
      expect(fleet.agentCharts.at(-1)).toBeNull();
      expect(c.source("openbot-agent-chart")).toBeUndefined();
      expect(c.jobs()).toHaveLength(0);
      fleet.desired = null;
    },
    TEST_TIMEOUT_MS,
  );
});

describe("what an agent from before it reads", () => {
  // `charts` as every released agent parses it: strictly, the product's two charts and nothing more.
  const ChartRef = z.strictObject({ ref: z.string(), digest: z.string() });
  const OldCharts = z.strictObject({ openbot: ChartRef, bundle: ChartRef });

  test("the desired state it is sent has no agent chart, so it still parses", async () => {
    await desire();
    const desired = fleet.desired as DesiredState;
    expect(OldCharts.safeParse(desired.charts).success).toBe(false);
    expect(OldCharts.safeParse(forAgent(desired, null).charts).success).toBe(
      true,
    );
    expect(forAgent(desired, NEW).charts.agent?.version).toBe(NEW);
    expect(forAgent(null, null)).toBeNull();
    fleet.desired = null;
  });

  test("an agent moves only to another, newer agent chart", async () => {
    await desire();
    const desired = fleet.desired as DesiredState;
    const self = (chartVersion: string) =>
      SelfUpgradeConfig.parse({
        releaseName: "openbot-agent",
        chartVersion,
        url: "oci://registry.example.test/charts/openbot-agent",
        ociRepository: "openbot-agent-chart",
        timeoutSeconds: 600,
      });
    expect(agentUpgradeTarget(self(OLD), desired)?.version).toBe(NEW);
    expect(agentUpgradeTarget(self(NEW), desired)).toBeNull();
    // A person who upgraded the agent ahead of the release keeps it.
    expect(agentUpgradeTarget(self("1.3.0"), desired)).toBeNull();
    expect(agentUpgradeTarget(undefined, desired)).toBeNull();
    expect(agentUpgradeTarget(self(OLD), forAgent(desired, null))).toBeNull();
    fleet.desired = null;
  });
});
