/**
 * The promotion's cluster steps (shared/kubernetes-promotion.ts) on the agent's in-process client,
 * and the workload rollouts the agent waits for itself. Each wait finishes or fails as kubectl's
 * `wait` and `rollout status` do, polling the object rather than starting a kubectl to watch it.
 */
import {
  type CronJobList,
  type Deployment,
  type PromotionCluster,
  type PromotionTarget,
  RELEASE_FROM_INSIDE,
  type ReleaseIdentity,
  serverSelector,
} from "../../shared/kubernetes-promotion";
import {
  CRON_JOB,
  DEPLOYMENT,
  JOB,
  type Kind,
  type Kube,
  POD,
  STATEFUL_SET,
} from "./kube";

/** How often a wait reads the object again. */
export const POLL_MS = 2_000;

interface Condition {
  type: string;
  status: string;
  reason?: string;
  message?: string;
}
interface Workload {
  metadata: { name: string; generation?: number };
  spec?: {
    replicas?: number;
    selector?: { matchLabels?: Record<string, string> };
    updateStrategy?: {
      type?: string;
      rollingUpdate?: { partition?: number };
    };
  };
  status?: {
    observedGeneration?: number;
    replicas?: number;
    updatedReplicas?: number;
    availableReplicas?: number;
    readyReplicas?: number;
    currentRevision?: string;
    updateRevision?: string;
    conditions?: Condition[];
  };
}
interface Pod {
  metadata: { name: string; deletionTimestamp?: unknown };
  status?: { phase?: string; conditions?: Condition[] };
}
interface JobObject {
  status?: { conditions?: Condition[] };
}

/** Calls `check` every POLL_MS until it returns true; throws `timedOut()` past the deadline. */
async function until(
  timeoutSeconds: number,
  check: () => Promise<boolean>,
  timedOut: () => string,
  pollMs = POLL_MS,
) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    if (await check()) return;
    if (Date.now() >= deadline) throw new Error(timedOut());
    await Bun.sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
  }
}

/**
 * Whether a Deployment's rollout is done, by kubectl's own rule (`kubectl rollout status`):
 * the controller has seen the latest spec, every replica runs the new template and is available,
 * and no old one is left. Throws when the rollout ran past its progress deadline.
 */
export function deploymentRolledOut(deployment: Workload) {
  const status = deployment.status ?? {};
  if ((deployment.metadata.generation ?? 0) > (status.observedGeneration ?? 0))
    return false;
  const progressing = status.conditions?.find((c) => c.type === "Progressing");
  if (progressing?.reason === "ProgressDeadlineExceeded")
    throw new Error(
      `deployment "${deployment.metadata.name}" exceeded its progress deadline`,
    );
  const updated = status.updatedReplicas ?? 0;
  if (
    deployment.spec?.replicas !== undefined &&
    updated < deployment.spec.replicas
  )
    return false;
  if ((status.replicas ?? 0) > updated) return false;
  if ((status.availableReplicas ?? 0) < updated) return false;
  return true;
}

/** Whether a StatefulSet's rollout is done, by kubectl's own rule. */
export function statefulSetRolledOut(set: Workload) {
  const strategy = set.spec?.updateStrategy;
  if (strategy?.type && strategy.type !== "RollingUpdate")
    throw new Error(
      `rollout status is only available for RollingUpdate strategy type (statefulset "${set.metadata.name}")`,
    );
  const status = set.status ?? {};
  if (
    !status.observedGeneration ||
    (set.metadata.generation ?? 0) > status.observedGeneration
  )
    return false;
  if (
    set.spec?.replicas !== undefined &&
    (status.readyReplicas ?? 0) < set.spec.replicas
  )
    return false;
  const partition = strategy?.rollingUpdate?.partition;
  if (partition !== undefined && partition > 0)
    return (
      (status.updatedReplicas ?? 0) >= (set.spec?.replicas ?? 0) - partition
    );
  return status.updateRevision === status.currentRevision;
}

const ready = (pod: Pod) =>
  pod.status?.conditions?.some(
    (c) => c.type === "Ready" && c.status === "True",
  ) ?? false;

export class AgentCluster implements PromotionCluster {
  constructor(
    private readonly kube: Kube,
    /** The server's /release over its internal status Service, when it answers there. */
    private readonly internalIdentity: () => Promise<ReleaseIdentity | null> = async () =>
      null,
    private readonly pollMs = POLL_MS,
  ) {}

  private serverDeployments(target: PromotionTarget) {
    return this.kube.list<Deployment & Workload>(
      target.namespace,
      DEPLOYMENT,
      serverSelector(target.release),
    );
  }

  async serverDeployment(target: PromotionTarget) {
    const items = await this.serverDeployments(target);
    if (items.length !== 1)
      throw new Error(
        "Expected exactly one existing server Deployment for this Helm release",
      );
    return items[0] as Deployment;
  }

  async listCronJobs(target: PromotionTarget): Promise<CronJobList> {
    return {
      items: await this.kube.list(
        target.namespace,
        CRON_JOB,
        `app.kubernetes.io/instance=${target.release}`,
      ),
    };
  }

  setCronJobSuspended(target: PromotionTarget, name: string, suspend: boolean) {
    return this.kube.patch(target.namespace, CRON_JOB, name, {
      spec: { suspend },
    });
  }

  async scaleServer(target: PromotionTarget, replicas: number) {
    const deployments = await this.serverDeployments(target);
    if (!deployments.length)
      throw new Error(
        `no server Deployment of release ${target.release} to scale`,
      );
    for (const deployment of deployments)
      await this.kube.patch(
        target.namespace,
        DEPLOYMENT,
        deployment.metadata.name,
        { spec: { replicas } },
      );
  }

  async waitForJob(
    target: PromotionTarget,
    job: string,
    timeoutSeconds: number,
  ) {
    await until(
      timeoutSeconds,
      async () => {
        const status = (
          await this.kube.get<JobObject>(target.namespace, JOB, job)
        )?.status;
        // A Job already gone (cleaned up after it finished) runs nothing any more.
        if (status === undefined) return true;
        const done = (type: string) =>
          status.conditions?.find(
            (c) => c.type === type && c.status === "True",
          );
        if (done("Complete")) return true;
        const failed = done("Failed");
        if (failed)
          throw new Error(
            `job "${job}" failed${failed.message ? `: ${failed.message}` : ""}`,
          );
        return false;
      },
      () => `timed out waiting for job "${job}" to complete`,
      this.pollMs,
    );
  }

  async waitForServerStopped(target: PromotionTarget, timeoutSeconds: number) {
    await until(
      timeoutSeconds,
      async () =>
        (
          await this.kube.list<Pod>(
            target.namespace,
            POD,
            serverSelector(target.release),
          )
        ).length === 0,
      () => `timed out waiting for the server's pods to be deleted`,
      this.pollMs,
    );
  }

  async waitForServerRollout(target: PromotionTarget, timeoutSeconds: number) {
    const deployments = await this.serverDeployments(target);
    if (!deployments.length)
      throw new Error(`no server Deployment of release ${target.release}`);
    for (const deployment of deployments)
      await this.waitForRollout(
        target.namespace,
        DEPLOYMENT,
        deployment.metadata.name,
        timeoutSeconds,
      );
  }

  /** Whether the server's rollout is done now, by the same rule, with at least one server to serve. */
  async serverRolledOut(target: PromotionTarget) {
    const [deployment, ...others] = await this.serverDeployments(target);
    return (
      deployment !== undefined &&
      others.length === 0 &&
      deploymentRolledOut(deployment) &&
      (deployment.status?.availableReplicas ?? 0) > 0
    );
  }

  /** Waits for a Deployment's or StatefulSet's rollout (`kubectl rollout status`). */
  async waitForRollout(
    namespace: string,
    kind: Kind,
    name: string,
    timeoutSeconds: number,
  ) {
    await until(
      timeoutSeconds,
      async () => {
        const workload = await this.kube.get<Workload>(namespace, kind, name);
        if (!workload) throw new Error(`${kind.kind} "${name}" not found`);
        return kind.kind === STATEFUL_SET.kind
          ? statefulSetRolledOut(workload)
          : deploymentRolledOut(workload);
      },
      () => `timed out waiting for the rollout of ${kind.kind} "${name}"`,
      this.pollMs,
    );
  }

  /** Restarts a workload's pods, as `kubectl rollout restart` does: a new template annotation. */
  restart(namespace: string, kind: Kind, name: string, now = new Date()) {
    return this.kube.patch(namespace, kind, name, {
      spec: {
        template: {
          metadata: {
            annotations: {
              "kubectl.kubernetes.io/restartedAt": now.toISOString(),
            },
          },
        },
      },
    });
  }

  /**
   * What the running server says on /release: over its internal status Service when it answers
   * there, else from inside one of its running pods, as `kubectl exec deployment/<name>` does.
   */
  async runningIdentity(
    target: PromotionTarget,
    deploymentName: string,
  ): Promise<ReleaseIdentity> {
    const internal = await this.internalIdentity();
    if (internal) return internal;
    return this.execIdentity(target, deploymentName);
  }

  /** /release from inside one of the server's running pods. */
  async execIdentity(
    target: PromotionTarget,
    deploymentName: string,
  ): Promise<ReleaseIdentity> {
    const deployment = await this.kube.get<Workload>(
      target.namespace,
      DEPLOYMENT,
      deploymentName,
    );
    const labels = Object.entries(
      deployment?.spec?.selector?.matchLabels ?? {},
    );
    if (!deployment || !labels.length)
      throw new Error(`no server Deployment ${deploymentName} to ask`);
    const pods = (
      await this.kube.list<Pod>(
        target.namespace,
        POD,
        labels.map(([key, value]) => `${key}=${value}`).join(","),
      )
    ).filter(
      (pod) =>
        !pod.metadata.deletionTimestamp && pod.status?.phase === "Running",
    );
    const pod = pods.find(ready) ?? pods[0];
    if (!pod) throw new Error(`no running pod of ${deploymentName} to ask`);
    return JSON.parse(
      await this.kube.exec(target.namespace, pod.metadata.name, "server", [
        ...RELEASE_FROM_INSIDE,
      ]),
    ) as ReleaseIdentity;
  }
}
