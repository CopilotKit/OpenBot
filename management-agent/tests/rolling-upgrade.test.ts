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
 *
 * AND ONE THAT STOPPED, THEN FINISHED WITHOUT THE AGENT, is recorded as accepted by itself, so that the
 * upgrade after it goes through. helm-controller fails as v1.7.1 does with no retries
 * (internal/reconcile/upgrade.go, atomic_release.go): a render that fails stores no Helm release, so it
 * tries again by itself; an upgrade that was applied and then not waited out stores a failed one, and it
 * tries no more until it is asked to reset. The agent asks once, when every server runs that release and
 * is healthy.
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
const AFTER_CHART = `sha256:${"3".repeat(64)}`;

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
/** The release after that one, which upgrades from it alone. */
function afterNext() {
  const manifest = next(false);
  manifest.version = "v1.2.2";
  manifest.source.commit = "7".repeat(40);
  manifest.upgrade.fromVersions = ["v1.2.1"];
  manifest.compatibility.database.from = [
    manifest.compatibility.database.to as never,
  ];
  manifest.artifacts.images.openbot.reference = `ghcr.io/copilotkit/openbot@sha256:${"a".repeat(64)}`;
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

function agent(window: AgentConfig["window"] = null): ReadyAgent {
  const config = AgentConfig.parse({
    managementUrl: url || "https://127.0.0.1:1",
    installId,
    cloud: "other",
    commandPublicKey:
      fleet?.publicKey || Buffer.alloc(32, 7).toString("base64"),
    window,
    agentNamespace: SYSTEM,
    product: {
      chart: "openbot",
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
async function cluster(candidate: ReturnType<typeof next>) {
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

  const fromManifest = JSON.parse(FROM);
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
        accepted: { version: "v1.2.0", manifest: FROM, digest: FROM_CHART },
        previous: null,
        paused: false,
        suspendedByAgent: false,
        rolledBackFrom: null,
        firstInstall: null,
        handledCommands: [],
      }),
    },
  });

  const charts = new Map<string, ReturnType<typeof next>>([
    [TO_CHART, candidate],
    [AFTER_CHART, afterNext()],
  ]);
  /** What helm-controller meets, and what it holds of its last attempt. */
  const flux = {
    /** The chart's render fails: nothing is applied and nothing stored. */
    refuses: false,
    /** Applied, and the servers come up only after Helm gave up waiting: a failed release is stored. */
    givesUp: false,
    /** The Helm releases it stored, newest first. */
    history: [] as {
      status: string;
      ociDigest: string;
      configDigest: string;
    }[],
    upgradeFailures: 0,
    /** Helm upgrades run. */
    attempts: 0,
    /** Every reset it acted on. */
    resets: [] as string[],
  };
  /** The pinned chart's release goes on, as the chart declares it. */
  const apply = (manifest: ReturnType<typeof next>) => {
    seen.order.push("release");
    const deployment = api.object("Deployment", PRODUCT, "openbot-server");
    if (!deployment) throw new Error("no server Deployment");
    const [repository = "", imageDigest = ""] =
      manifest.artifacts.images.openbot.reference.split("@");
    const template = JSON.stringify(deployment.spec.template);
    deployment.spec.replicas = REPLICAS;
    deployment.spec.template.metadata.annotations = promotionValues(
      parseReleaseManifest(structuredClone(manifest)),
      { repository, tag: manifest.version, digest: imageDigest },
    ).server.podAnnotations;
    deployment.spec.template.spec.containers = [
      {
        name: "server",
        image: `${repository}:${manifest.version}@${imageDigest}`,
      },
    ];
    if (JSON.stringify(deployment.spec.template) !== template)
      deployment.metadata.generation =
        (deployment.metadata.generation ?? 1) + 1;
    seen.replicas.push(REPLICAS);
    rollOut(deployment);
  };
  /** One reconcile by helm-controller, asked for with `token` or its own. */
  const helm = (release: KubeObject, token?: string, reset?: string) => {
    const digest: string | undefined = api.object(
      "OCIRepository",
      SYSTEM,
      "openbot",
    )?.spec.ref?.digest;
    const manifest = charts.get(digest ?? "");
    /** The digest of the values it composes: here, the agent's pins alone. */
    const configDigest = `sha256:${new Bun.CryptoHasher("sha256")
      .update(
        api.object("ConfigMap", SYSTEM, "openbot-agent-pins")?.data[
          "values.yaml"
        ] ?? "",
      )
      .digest("hex")}`;
    const [stored] = flux.history;
    const same =
      stored?.ociDigest === digest && stored?.configDigest === configDigest;
    const say = (status: string, reason: string, message: string) => {
      release.status = {
        ...release.status,
        observedGeneration: release.metadata.generation,
        ...(token ? { lastHandledReconcileAt: token } : {}),
        ...(reset ? { lastHandledResetAt: reset } : {}),
        lastAttemptedRevisionDigest: digest,
        lastAttemptedConfigDigest: configDigest,
        upgradeFailures: flux.upgradeFailures,
        history: structuredClone(flux.history),
        conditions: [
          { type: "Ready", status, reason, message },
          ...(flux.upgradeFailures > 0
            ? [
                {
                  type: "Stalled",
                  status: "True",
                  reason: "RetriesExceeded",
                  message: "Failed to upgrade after 1 attempt(s)",
                },
              ]
            : []),
        ],
      };
    };
    // Another chart, other values or a reset asked for, and the failures counted before no longer count.
    if (reset) flux.resets.push(reset);
    if (
      reset ||
      release.status?.lastAttemptedRevisionDigest !== digest ||
      release.status?.lastAttemptedConfigDigest !== configDigest
    )
      flux.upgradeFailures = 0;
    if (same && stored?.status === "deployed")
      return say("True", "UpgradeSucceeded", "Helm upgrade succeeded");
    if (flux.upgradeFailures > 0)
      return say(
        "False",
        "UpgradeFailed",
        "Helm upgrade failed: context deadline exceeded",
      );
    flux.attempts++;
    if (manifest && flux.refuses)
      return say(
        "False",
        "UpgradeFailed",
        "Helm upgrade failed: execution error at (openbot/templates/validation.yaml): upgrade the openbot-agent release first",
      );
    if (manifest) apply(manifest);
    const failed = manifest !== undefined && flux.givesUp;
    if (failed) flux.upgradeFailures++;
    flux.history.unshift({
      status: failed ? "failed" : "deployed",
      ociDigest: digest ?? "",
      configDigest,
    });
    return failed
      ? say(
          "False",
          "UpgradeFailed",
          "Helm upgrade failed: context deadline exceeded",
        )
      : say("True", "UpgradeSucceeded", "Helm upgrade succeeded");
  };
  /** helm-controller's own next look at the release, with nobody asking. */
  const fluxLooksAgain = () => {
    const release = api.object("HelmRelease", SYSTEM, "openbot");
    if (!release) throw new Error("no HelmRelease");
    helm(release);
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
        helm(
          object,
          token,
          object.metadata.annotations?.["reconcile.fluxcd.io/resetAt"] === token
            ? token
            : undefined,
        );
    }
  };
  return { api, kube: new Kube(api.kubeConfig()), seen, flux, fluxLooksAgain };
}

/** `candidate` as the management service names it, on chart `digest`. */
async function named(candidate: ReturnType<typeof next>, digest: string) {
  const manifest = JSON.stringify(candidate);
  return {
    version: candidate.version,
    releaseManifestSha256: await releaseManifestDigest(manifest),
    releaseManifest: manifest,
    charts: {
      openbot: { ref: "oci://registry.example.test/charts/openbot", digest },
      bundle: {
        ref: "oci://registry.example.test/charts/openbot-bundle",
        digest,
      },
    },
  };
}
/** What the agent keeps, as it stands. */
function kept(api: FakeKubeApi) {
  const data = api.object("ConfigMap", SYSTEM, "openbot-agent-state")?.data;
  return {
    journal: JSON.parse(data?.["journal.json"] ?? "null"),
    state: JSON.parse(data?.["state.json"] ?? "{}"),
  };
}
/** An agent on that cluster; `checksIn` is one heartbeat and whatever it starts, to its end. */
function agentOn(
  c: Awaited<ReturnType<typeof cluster>>,
  window?: AgentConfig["window"],
) {
  const ready = agent(window);
  const logs: { message: string; fields?: Record<string, unknown> }[] = [];
  const management = new ManagementAgent(
    ready,
    c.kube,
    new ManagementClient(url, ready.credentials),
    (message, fields) => logs.push({ message, fields }),
  );
  return {
    logs,
    checksIn: async () => {
      await management.tick();
      await management.settle();
    },
  };
}

async function upgradeTo(candidate: ReturnType<typeof next>) {
  const c = await cluster(candidate);
  fleet.desired = await named(candidate, TO_CHART);
  const { logs, checksIn } = agentOn(c);
  await checksIn();
  fleet.desired = null;
  const { journal, state } = kept(c.api);
  return {
    ...c,
    journal: journal ?? {},
    accepted: state.accepted,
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

describe("an upgrade that stopped and then finished without the agent", () => {
  afterEach(() => {
    fleet.desired = null;
    fleet.signedDesired = undefined;
    fleet.paused = false;
  });

  /** v1.2.1's chart refused at render, then taken by Flux's own next try: running, Ready, not recorded. */
  async function finishedByFlux() {
    const candidate = next(false);
    const c = await cluster(candidate);
    fleet.desired = await named(candidate, TO_CHART);
    c.flux.refuses = true;
    await agentOn(c).checksIn();
    expect(kept(c.api).journal.phase).toBe("recovery-required");
    expect(c.flux.history).toEqual([]);
    c.flux.refuses = false;
    c.fluxLooksAgain();
    expect(
      c.api.object("HelmRelease", SYSTEM, "openbot")?.status.conditions[0]
        .status,
    ).toBe("True");
    return c;
  }
  const status = () => fleet.heartbeats.at(-1)?.upgrade;

  for (const cleared of [false, true])
    test(
      `is recorded as accepted after two healthy check-ins, and the next upgrade goes through${cleared ? ", where a person had removed journal.json" : ""}`,
      async () => {
        const c = await finishedByFlux();
        const backup = kept(c.api).journal.backupReference;
        if (cleared)
          delete c.api.object("ConfigMap", SYSTEM, "openbot-agent-state")?.data[
            "journal.json"
          ];
        // The agent's own release upgraded: a new agent. All it writes meanwhile is its own record.
        const { checksIn, logs } = agentOn(c);
        const written: string[] = [];
        c.api.intercept = (request) => {
          if (!["get", "list", "watch"].includes(request.verb))
            written.push(`${request.kind}/${request.name}`);
          return undefined;
        };
        await checksIn();
        expect(kept(c.api).state.accepted.version).toBe("v1.2.0");
        await checksIn();
        const { state, journal } = kept(c.api);
        expect(state.accepted.version).toBe("v1.2.1");
        // As any accepted upgrade leaves it.
        expect(state.previous.version).toBe("v1.2.0");
        expect(state.rolledBackFrom).toBeNull();
        expect(journal.phase).toBe("accepted");
        expect(journal.backupReference).toBe(cleared ? "none" : backup);
        expect([...new Set(written)]).toEqual([
          "ConfigMap/openbot-agent-state",
        ]);
        // And told apart from one: in the log, and in what the console shows.
        expect(logs.map((entry) => entry.message)).toContain(
          "recorded a release that was already running as accepted",
        );
        await checksIn();
        expect(status()?.state).toBe("idle");
        expect(status()?.journal).toContain(
          "v1.2.1 was already running and healthy, so the agent recorded it as accepted",
        );

        fleet.desired = await named(afterNext(), AFTER_CHART);
        await checksIn();
        expect(kept(c.api).state.accepted.version).toBe("v1.2.2");
        expect(kept(c.api).state.previous.version).toBe("v1.2.1");
        expect(kept(c.api).journal.phase).toBe("accepted");
      },
      TEST_TIMEOUT_MS,
    );

  test(
    "is recorded in a journal of its own when the upgrade that stopped was to another release",
    async () => {
      const candidate = next(false);
      const c = await cluster(candidate);
      fleet.desired = await named(candidate, TO_CHART);
      c.flux.refuses = true;
      await agentOn(c).checksIn();
      const stopped = kept(c.api).journal;
      expect(stopped.toVersion).toBe("v1.2.1");
      // A person moves Flux on to v1.2.2, which upgrades from v1.2.0 too, and it is signed for now.
      const later = afterNext();
      later.upgrade.fromVersions = ["v1.2.0", "v1.2.1"];
      later.compatibility.database.from = [
        published.compatibility.database.to as never,
        candidate.compatibility.database.to as never,
      ];
      fleet.desired = await named(later, AFTER_CHART);
      c.flux.refuses = false;
      const source = c.api.object("OCIRepository", SYSTEM, "openbot");
      if (source) source.spec.ref.digest = AFTER_CHART;
      c.fluxLooksAgain();
      const { checksIn } = agentOn(c);
      for (let i = 0; i < 3; i++) await checksIn();
      const { state, journal } = kept(c.api);
      expect(state.accepted.version).toBe("v1.2.2");
      expect(state.previous.version).toBe("v1.2.0");
      expect(journal).toMatchObject({
        phase: "accepted",
        fromVersion: "v1.2.0",
        toVersion: "v1.2.2",
        backupReference: "none",
      });
      expect(journal.operation).not.toBe(stopped.operation);
      expect(journal.error).toBeUndefined();
      // What stopped is still told, and named.
      expect(status()?.journal).toContain(
        "The upgrade to v1.2.1 had stopped: ",
      );
      expect(status()?.journal).toContain("execution error");
    },
    TEST_TIMEOUT_MS,
  );

  type Cluster = Awaited<ReturnType<typeof finishedByFlux>>;
  const server = (c: Cluster) => {
    const deployment = c.api.object("Deployment", PRODUCT, "openbot-server");
    if (!deployment) throw new Error("no server Deployment");
    return deployment;
  };
  const changeState = (c: Cluster, change: Record<string, unknown>) => {
    const data = c.api.object("ConfigMap", SYSTEM, "openbot-agent-state")?.data;
    data["state.json"] = JSON.stringify({
      ...JSON.parse(data["state.json"]),
      ...change,
    });
  };
  const NOT_TAKEN: {
    what: string;
    make: (c: Cluster) => unknown;
    says?: string;
  }[] = [
    {
      what: "another image digest",
      make: (c) => {
        server(c).spec.template.spec.containers[0].image =
          `ghcr.io/copilotkit/openbot:v1.2.1@sha256:${"b".repeat(64)}`;
      },
      says: "Server Deployment image does not match the declared release artifact",
    },
    {
      what: "a release nobody signed",
      make: () => {
        fleet.signedDesired = null;
      },
      says: "the reply carries no signed desired state",
    },
    {
      what: "a release a newer signed one has replaced",
      make: async () => {
        fleet.desired = await named(afterNext(), AFTER_CHART);
      },
      says: "Flux isn't on v1.2.2",
    },
    {
      what: "a paused agent",
      make: (c) => changeState(c, { paused: true }),
    },
    {
      what: "a pause in the signed desired state",
      make: () => {
        fleet.paused = true;
      },
    },
    {
      what: "a HelmRelease a person suspended",
      make: (c) => {
        const release = c.api.object("HelmRelease", SYSTEM, "openbot");
        if (release) release.spec.suspend = true;
      },
    },
    {
      what: "a rollout still going",
      make: (c) => {
        server(c).status.updatedReplicas = 1;
      },
      says: "the server's rollout isn't finished",
    },
    {
      what: "a release rolled back from",
      make: (c) => changeState(c, { rolledBackFrom: "v1.2.1" }),
    },
    {
      what: "a release Flux doesn't call Ready",
      make: (c) => {
        const release = c.api.object("HelmRelease", SYSTEM, "openbot");
        if (release) release.status.conditions[0].status = "Unknown";
      },
      says: "Flux doesn't say it is Ready",
    },
    {
      what: "a Flux that can't be read",
      make: (c) => {
        c.api.intercept = (request) =>
          request.kind === "HelmRelease"
            ? Response.json(
                {
                  kind: "Status",
                  apiVersion: "v1",
                  status: "Failure",
                  message: "etcdserver: request timed out",
                  reason: "InternalError",
                  code: 500,
                },
                { status: 500 },
              )
            : undefined;
      },
      says: "could not be read from Flux",
    },
  ];
  for (const { what, make, says } of NOT_TAKEN)
    test(
      `is not recorded: ${what}`,
      async () => {
        const c = await finishedByFlux();
        await make(c);
        const { checksIn } = agentOn(c);
        for (let i = 0; i < 4; i++) await checksIn();
        const { state, journal } = kept(c.api);
        expect(state.accepted.version).toBe("v1.2.0");
        expect(journal.phase).toBe("recovery-required");
        expect(status()?.state).toBe("recovery-required");
        if (says) expect(status()?.journal).toContain(says);
      },
      TEST_TIMEOUT_MS,
    );

  test(
    "is not recorded on two healthy check-ins with an unhealthy one between them",
    async () => {
      const c = await finishedByFlux();
      const { checksIn } = agentOn(c);
      await checksIn();
      server(c).status.availableReplicas = 0;
      await checksIn();
      server(c).status.availableReplicas = REPLICAS;
      await checksIn();
      expect(kept(c.api).state.accepted.version).toBe("v1.2.0");
      await checksIn();
      expect(kept(c.api).state.accepted.version).toBe("v1.2.1");
    },
    TEST_TIMEOUT_MS,
  );

  /**
   * v1.2.1 applied, its servers up only after Flux gave up on them (slow, or refusing to start until the
   * agent's own release was upgraded): every server runs it and is healthy, and Flux says it failed and
   * tries no more, however often it looks.
   */
  async function fluxGaveUp() {
    const candidate = next(false);
    const c = await cluster(candidate);
    fleet.desired = await named(candidate, TO_CHART);
    c.flux.givesUp = true;
    await agentOn(c).checksIn();
    expect(kept(c.api).journal.phase).toBe("recovery-required");
    c.flux.givesUp = false;
    c.fluxLooksAgain();
    expect(c.flux.attempts).toBe(1);
    expect(
      c.api
        .object("HelmRelease", SYSTEM, "openbot")
        ?.status.conditions.map(
          (condition: { reason: string }) => condition.reason,
        ),
    ).toEqual(["UpgradeFailed", "RetriesExceeded"]);
    return c;
  }
  const BY_HAND =
    "flux reconcile helmrelease openbot -n openbot-system --reset";

  for (const cleared of [false, true])
    test(
      `asks Flux once to run a release it gave up on, records it once Flux says Ready, and the next upgrade goes through${cleared ? ", where a person had removed journal.json" : ""}`,
      async () => {
        const c = await fluxGaveUp();
        if (cleared)
          delete c.api.object("ConfigMap", SYSTEM, "openbot-agent-state")?.data[
            "journal.json"
          ];
        const pods = serverPods(c.api);
        const generation = server(c).metadata.generation;
        const { checksIn } = agentOn(c);
        const written: string[] = [];
        c.api.intercept = (request) => {
          if (!["get", "list", "watch"].includes(request.verb))
            written.push(`${request.kind}/${request.name}`);
          return undefined;
        };
        await checksIn();
        expect(c.flux.resets).toHaveLength(1);
        // Asked, and nothing recorded on the strength of it: Flux Ready and two check-ins come first.
        expect(kept(c.api).state.accepted.version).toBe("v1.2.0");
        await checksIn();
        expect(kept(c.api).state.accepted.version).toBe("v1.2.0");
        await checksIn();
        expect(kept(c.api).state.accepted.version).toBe("v1.2.1");
        expect(kept(c.api).state.previous.version).toBe("v1.2.0");
        await checksIn();
        expect(status()?.state).toBe("idle");
        // One request, one more Helm upgrade, no server touched, and nothing else written.
        expect(c.flux.resets).toHaveLength(1);
        expect(c.flux.attempts).toBe(2);
        expect(serverPods(c.api)).toEqual(pods);
        expect(server(c).metadata.generation).toBe(generation);
        expect([...new Set(written)].sort()).toEqual([
          "ConfigMap/openbot-agent-state",
          "HelmRelease/openbot",
        ]);

        fleet.desired = await named(afterNext(), AFTER_CHART);
        await checksIn();
        expect(kept(c.api).state.accepted.version).toBe("v1.2.2");
        expect(kept(c.api).state.previous.version).toBe("v1.2.1");
      },
      TEST_TIMEOUT_MS,
    );

  for (const cleared of [false, true])
    test(
      `asks Flux no second time when the one try fails too, across restarts of the agent${cleared ? " and with journal.json removed" : ""}, and says what to do`,
      async () => {
        const c = await fluxGaveUp();
        c.flux.givesUp = true;
        for (let i = 0; i < 4; i++) {
          // A new agent each time.
          await agentOn(c).checksIn();
          if (cleared)
            delete c.api.object("ConfigMap", SYSTEM, "openbot-agent-state")
              ?.data["journal.json"];
        }
        expect(c.flux.resets).toHaveLength(1);
        expect(c.flux.attempts).toBe(2);
        expect(kept(c.api).state.accepted.version).toBe("v1.2.0");
        // A check-in reports what the one before it found.
        const { checksIn } = agentOn(c);
        await checksIn();
        await checksIn();
        const said = JSON.stringify(status());
        if (!cleared) {
          expect(status()?.state).toBe("recovery-required");
          expect(said).toContain("It won't ask again");
          expect(said).toContain("context deadline exceeded");
        }
        expect(c.flux.resets).toHaveLength(1);
        expect(said).toContain(BY_HAND);
      },
      TEST_TIMEOUT_MS,
    );

  test(
    "an agent stopped between writing the request down and sending it sends that one, and no other",
    async () => {
      const c = await fluxGaveUp();
      c.api.intercept = (request) =>
        request.kind === "HelmRelease" && request.verb === "patch"
          ? Response.json(
              {
                kind: "Status",
                apiVersion: "v1",
                status: "Failure",
                message: "etcdserver: request timed out",
                reason: "InternalError",
                code: 500,
              },
              { status: 500 },
            )
          : undefined;
      await agentOn(c).checksIn();
      expect(c.flux.resets).toEqual([]);
      const { token } = kept(c.api).journal.fluxReset;
      c.api.intercept = undefined;
      const { checksIn } = agentOn(c);
      for (let i = 0; i < 4; i++) await checksIn();
      expect(c.flux.resets).toEqual([token]);
      expect(kept(c.api).state.accepted.version).toBe("v1.2.1");
    },
    TEST_TIMEOUT_MS,
  );

  /** A window three days from now. */
  const closed = () => ({
    weekday: (new Date().getUTCDay() + 3) % 7,
    startUtc: "00:00",
    hours: 4,
  });
  const NOT_ASKED: {
    what: string;
    make?: (c: Cluster) => unknown;
    window?: () => AgentConfig["window"];
    says?: string;
  }[] = [
    { what: "a paused agent", make: (c) => changeState(c, { paused: true }) },
    {
      what: "a pause in the signed desired state",
      make: () => {
        fleet.paused = true;
      },
    },
    {
      what: "a HelmRelease a person suspended",
      make: (c) => {
        const release = c.api.object("HelmRelease", SYSTEM, "openbot");
        if (release) release.spec.suspend = true;
      },
    },
    {
      what: "a release rolled back from",
      make: (c) => changeState(c, { rolledBackFrom: "v1.2.1" }),
    },
    {
      what: "outside the maintenance window",
      window: closed,
      says: "when the maintenance window opens",
    },
    {
      what: "a value changed since the attempt",
      make: (c) => {
        const pins = c.api.object("ConfigMap", SYSTEM, "openbot-agent-pins");
        const values = JSON.parse(pins?.data["values.yaml"]);
        if (pins)
          pins.data["values.yaml"] = JSON.stringify({
            ...values,
            replicaCount: 7,
          });
      },
      says: "the values Flux reads aren't the ones the agent gave it",
    },
    {
      what: "a failure with other values than the ones last attempted",
      make: (c) => {
        const release = c.api.object("HelmRelease", SYSTEM, "openbot");
        if (release)
          release.status.history[0].configDigest = `sha256:${"c".repeat(64)}`;
      },
      says: BY_HAND,
    },
    {
      what: "a failure of another release",
      make: (c) => {
        const release = c.api.object("HelmRelease", SYSTEM, "openbot");
        if (release)
          release.status.history[0].ociDigest = `sha256:${"d".repeat(64)}`;
      },
      says: BY_HAND,
    },
    {
      what: "an upgrade the journal isn't about",
      make: (c) => {
        const data = c.api.object(
          "ConfigMap",
          SYSTEM,
          "openbot-agent-state",
        )?.data;
        data["journal.json"] = JSON.stringify({
          ...JSON.parse(data["journal.json"]),
          toVersion: "v1.1.9",
        });
      },
      says: "the upgrade that stopped was another one",
    },
    {
      what: "a server that isn't healthy",
      make: (c) => {
        server(c).status.availableReplicas = REPLICAS - 1;
      },
      says: "the server's rollout isn't finished",
    },
    {
      what: "a release a newer signed one has replaced",
      make: async () => {
        fleet.desired = await named(afterNext(), AFTER_CHART);
      },
      says: "Flux isn't on v1.2.2",
    },
  ];
  for (const { what, make, window, says } of NOT_ASKED)
    test(
      `asks Flux nothing: ${what}`,
      async () => {
        const c = await fluxGaveUp();
        await make?.(c);
        const { checksIn } = agentOn(c, window?.());
        for (let i = 0; i < 4; i++) await checksIn();
        expect(c.flux.resets).toEqual([]);
        expect(c.flux.attempts).toBe(1);
        expect(kept(c.api).state.accepted.version).toBe("v1.2.0");
        expect(status()?.state).toBe("recovery-required");
        if (says) expect(status()?.journal).toContain(says);
      },
      TEST_TIMEOUT_MS,
    );
});
