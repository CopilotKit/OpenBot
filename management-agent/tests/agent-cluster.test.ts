/**
 * THE PROMOTION'S CLUSTER STEPS, IN PROCESS.
 *
 * The agent used to quiesce, wait, scale, watch a rollout and ask the server who it is by starting
 * kubectl for each step (`kubectl wait`, `kubectl scale`, `kubectl rollout status`, `kubectl exec`).
 * It now does each through its own client (cluster.ts), with kubectl's own rules for when a wait is
 * over. Here a whole maintenance promotion runs that way against a Kubernetes API (fake-kube-api.ts)
 * whose controllers act as Kubernetes' do: a Deployment scaled to zero loses its pods after a
 * moment, a changed Deployment rolls out, a running Job completes. No process is started.
 *
 * The rollout rules are also checked on their own, on statuses as the API server reports them.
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
import published from "../../shared/fixtures/releases/published-v1.1.0.json";
import {
  type PromotionJournal,
  promotionValues,
  RELEASE_FROM_INSIDE,
  runPromotion,
} from "../../shared/kubernetes-promotion";
import { parseReleaseManifest } from "../../shared/release-manifest";
import {
  AgentCluster,
  deploymentRolledOut,
  statefulSetRolledOut,
} from "../src/cluster";
import { DEPLOYMENT, Kube } from "../src/kube";
import { FakeKubeApi, type KubeObject } from "./fake-kube-api";
import { makePki, type TestPki } from "./fake-management-service";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (203 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const NAMESPACE = "openbot";
const SERVER_LABELS = {
  "app.kubernetes.io/instance": "openbot",
  "app.kubernetes.io/component": "server",
};
const manifest = parseReleaseManifest(structuredClone(published));
const IMAGE = manifest.artifacts.images.openbot?.reference ?? "";
const identity = {
  version: manifest.version,
  distributionId: manifest.distribution.id,
  repository: manifest.distribution.repository,
  channel: manifest.distribution.channel,
};

let pki: TestPki;
let spawn: Mock<typeof Bun.spawn>;
const apis: FakeKubeApi[] = [];
beforeAll(() => {
  pki = makePki("4f6e2d1c-0b9a-4c8d-8e7f-6a5b4c3d2e1f", ["127.0.0.1"]);
});
// Each test's own spy: tests/support/each-test-starts-clean.ts restores every spy after each test.
beforeEach(() => {
  spawn = spyOn(Bun, "spawn");
});
afterEach(() => {
  spawn.mockRestore();
  for (const api of apis.splice(0)) api.stop();
});
afterAll(() => {
  rmSync(pki.directory, { recursive: true, force: true });
});

/**
 * Kubernetes' controllers for what the promotion touches, acting a moment after each write: a
 * Deployment's pods are replaced by ones of its current spec (none when scaled to zero) and it
 * reports itself rolled out; a suspended CronJob's running Job completes.
 */
function controllers(api: FakeKubeApi) {
  const later = (work: () => void) => setTimeout(work, 30);
  const rollOut = (deployment: KubeObject) => {
    const replicas = deployment.spec.replicas ?? 1;
    for (const pod of serverPods(api)) api.remove("Pod", NAMESPACE, pod);
    for (let index = 0; index < replicas; index++)
      api.put({
        apiVersion: "v1",
        kind: "Pod",
        metadata: {
          name: `${deployment.metadata.name}-${deployment.metadata.generation}-${index}`,
          namespace: NAMESPACE,
          labels: deployment.spec.selector.matchLabels,
        },
        status: {
          phase: "Running",
          conditions: [{ type: "Ready", status: "True" }],
        },
      });
    deployment.status = {
      observedGeneration: deployment.metadata.generation,
      replicas,
      updatedReplicas: replicas,
      availableReplicas: replicas,
      readyReplicas: replicas,
    };
  };
  api.onWrite = (object) => {
    if (object.kind === "Deployment") later(() => rollOut(object));
    if (object.kind === "CronJob" && object.spec.suspend)
      later(() => {
        const job = api.object("Job", NAMESPACE, "openbot-nightly-1");
        if (job)
          job.status = { conditions: [{ type: "Complete", status: "True" }] };
      });
  };
  return { rollOut };
}

/** The names of the server's pods: the ones its selector finds. */
const serverPods = (api: FakeKubeApi) =>
  api
    .all("Pod", NAMESPACE)
    .filter(
      (pod) =>
        pod.metadata.labels?.["app.kubernetes.io/component"] === "server",
    )
    .map((pod) => pod.metadata.name);

async function cluster() {
  const api = new FakeKubeApi(pki);
  apis.push(api);
  await api.start();
  const { rollOut } = controllers(api);
  const values = promotionValues(manifest, {
    repository: "ghcr.io/copilotkit/openbot",
    tag: manifest.version,
    digest: IMAGE.split("@")[1] ?? "",
  });
  const server = api.put({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: {
      name: "openbot-server",
      namespace: NAMESPACE,
      labels: SERVER_LABELS,
    },
    spec: {
      replicas: 3,
      selector: { matchLabels: SERVER_LABELS },
      template: {
        metadata: { labels: SERVER_LABELS, annotations: {} },
        spec: {
          containers: [
            { name: "server", image: "ghcr.io/copilotkit/openbot@sha256:old" },
          ],
        },
      },
    },
  });
  rollOut(server);
  api.put({
    apiVersion: "batch/v1",
    kind: "CronJob",
    metadata: {
      name: "openbot-nightly",
      namespace: NAMESPACE,
      labels: { "app.kubernetes.io/instance": "openbot" },
    },
    spec: { suspend: false },
    status: { active: [{ name: "openbot-nightly-1" }] },
  });
  api.put({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name: "openbot-nightly-1", namespace: NAMESPACE },
    status: {},
  });
  const kube = new Kube(api.kubeConfig());
  /** What Flux and Helm do for the agent: the server Deployment moves to the release. */
  const apply = () =>
    kube.patch(NAMESPACE, DEPLOYMENT, "openbot-server", {
      spec: {
        template: {
          metadata: { annotations: values.server.podAnnotations },
          spec: { containers: [{ name: "server", image: IMAGE }] },
        },
      },
    });
  return { api, kube, apply };
}

describe("a promotion through the agent's own client", () => {
  test("quiesces, waits, scales, rolls out and verifies in process, then puts everything back", async () => {
    const { api, kube, apply } = await cluster();
    const asked: string[][] = [];
    api.exec = ({ pod, container, command }) => {
      asked.push([pod, container, ...command]);
      return { ok: true, stdout: JSON.stringify(identity) };
    };
    const target = {
      namespace: NAMESPACE,
      release: "openbot",
      cwd: "/tmp",
      timeoutSeconds: 20,
    };
    const agentCluster = new AgentCluster(kube, async () => null, 20);
    const phases: string[] = [];
    let backedUpWith: number[] = [];
    const spawned = spawn.mock.calls.length;
    const journal: PromotionJournal = {
      operation: "op-1",
      phase: "prepared",
      fromVersion: "v1.0.3",
      toVersion: manifest.version,
      namespace: NAMESPACE,
      release: "openbot",
      backupReference: "openbot-op-1",
      databaseMayHaveChanged: false,
      recovery: "",
    };
    const result = await runPromotion({
      target,
      cluster: agentCluster,
      candidate: manifest,
      journal,
      save: (entry) => {
        phases.push(entry.phase);
      },
      before: await agentCluster.serverDeployment(target),
      quiesce: true,
      backup: async () => {
        // Taken with writes stopped: no server pod left, the CronJob suspended.
        backedUpWith = [serverPods(api).length];
        expect(
          api.object("CronJob", NAMESPACE, "openbot-nightly")?.spec.suspend,
        ).toBe(true);
      },
      apply: async () => {
        await apply();
      },
      declaredSuspension: async () => new Set(),
    });

    expect(result.phase).toBe("accepted");
    expect(phases).toEqual([
      "prepared",
      "quiescing",
      "backing-up",
      "promoting",
      "verifying",
      "accepted",
    ]);
    expect(backedUpWith).toEqual([0]);
    // Scaled back to what it was, the CronJob running again, and the server asked who it is
    // from inside a running pod.
    expect(
      api.object("Deployment", NAMESPACE, "openbot-server")?.spec.replicas,
    ).toBe(3);
    expect(
      api.object("CronJob", NAMESPACE, "openbot-nightly")?.spec.suspend,
    ).toBe(false);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.slice(1)).toEqual(["server", ...RELEASE_FROM_INSIDE]);
    expect(spawn.mock.calls.length).toBe(spawned);
  }, 60_000);

  test("the server's /release comes from its internal status Service when it answers, with no exec", async () => {
    const { api, kube } = await cluster();
    const agentCluster = new AgentCluster(kube, async () => identity, 20);
    const target = {
      namespace: NAMESPACE,
      release: "openbot",
      cwd: "/tmp",
      timeoutSeconds: 5,
    };
    expect(
      await agentCluster.runningIdentity(target, "openbot-server"),
    ).toEqual(identity);
    expect(api.requests.filter((r) => r.verb === "exec")).toEqual([]);
  });

  test("a wait that never ends fails at its timeout, as kubectl's does", async () => {
    const { api, kube } = await cluster();
    api.onWrite = undefined;
    const agentCluster = new AgentCluster(kube, async () => null, 20);
    await expect(
      agentCluster.waitForServerStopped(
        {
          namespace: NAMESPACE,
          release: "openbot",
          cwd: "/tmp",
          timeoutSeconds: 0.2,
        },
        0.2,
      ),
    ).rejects.toThrow("timed out waiting for the server's pods to be deleted");
  });
});

describe("when a rollout is done, by kubectl's rule", () => {
  const deployment = (status: Record<string, unknown>, generation = 4) => ({
    metadata: { name: "openbot-server", generation },
    spec: { replicas: 3 },
    status,
  });

  test("a Deployment", () => {
    const done = {
      observedGeneration: 4,
      replicas: 3,
      updatedReplicas: 3,
      availableReplicas: 3,
    };
    expect(deploymentRolledOut(deployment(done))).toBe(true);
    // The controller has not seen the new spec yet.
    expect(
      deploymentRolledOut(deployment({ ...done, observedGeneration: 3 })),
    ).toBe(false);
    // Two of three replicas on the new template.
    expect(
      deploymentRolledOut(deployment({ ...done, updatedReplicas: 2 })),
    ).toBe(false);
    // An old replica still running beside the new ones (surge).
    expect(deploymentRolledOut(deployment({ ...done, replicas: 4 }))).toBe(
      false,
    );
    // New replicas not available yet.
    expect(
      deploymentRolledOut(deployment({ ...done, availableReplicas: 2 })),
    ).toBe(false);
    expect(() =>
      deploymentRolledOut(
        deployment({
          ...done,
          updatedReplicas: 1,
          conditions: [
            {
              type: "Progressing",
              status: "False",
              reason: "ProgressDeadlineExceeded",
            },
          ],
        }),
      ),
    ).toThrow("exceeded its progress deadline");
  });

  test("a StatefulSet", () => {
    const set = (
      status: Record<string, unknown>,
      extra: Record<string, unknown> = {},
    ) => ({
      metadata: { name: "openbot-postgresql", generation: 2 },
      spec: {
        replicas: 1,
        updateStrategy: { type: "RollingUpdate" },
        ...extra,
      },
      status,
    });
    const done = {
      observedGeneration: 2,
      readyReplicas: 1,
      updatedReplicas: 1,
      currentRevision: "openbot-postgresql-7d9f",
      updateRevision: "openbot-postgresql-7d9f",
    };
    expect(statefulSetRolledOut(set(done))).toBe(true);
    expect(statefulSetRolledOut(set({ ...done, readyReplicas: 0 }))).toBe(
      false,
    );
    expect(
      statefulSetRolledOut(
        set({ ...done, updateRevision: "openbot-postgresql-8a1c" }),
      ),
    ).toBe(false);
    expect(statefulSetRolledOut(set({ ...done, observedGeneration: 1 }))).toBe(
      false,
    );
    expect(() =>
      statefulSetRolledOut(set(done, { updateStrategy: { type: "OnDelete" } })),
    ).toThrow("only available for RollingUpdate");
  });
});
