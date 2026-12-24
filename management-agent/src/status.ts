/**
 * The heartbeat: the fixed list of fields the contract allows, read from the cluster. Versions,
 * digests, readiness counts, Flux's state, the last migration. Never a log line, a name, a secret
 * or anything a person wrote.
 */
import {
  lastMigrationName,
  type ReleaseIdentity,
} from "../../shared/kubernetes-promotion";
import type { Heartbeat, UpgradeState } from "../../shared/management-contract";
import type { AgentCluster } from "./cluster";
import { type AgentConfig, type ReadyAgent, upgradesOn } from "./config";
import { type HelmRelease, ready } from "./flux";
import { DEPLOYMENT, type Kube, POD, STATEFUL_SET } from "./kube";

export const AGENT_VERSION = process.env.OPENBOT_AGENT_VERSION ?? "0.1.0";

export interface Workload {
  metadata: { name: string; labels?: Record<string, string> };
  spec?: { replicas?: number };
  status?: { readyReplicas?: number; availableReplicas?: number };
}
export interface Pod {
  metadata: {
    name: string;
    uid?: string;
    labels?: Record<string, string>;
    deletionTimestamp?: string;
  };
  spec?: {
    containers?: { ports?: { name?: string; containerPort: number }[] }[];
  };
  status?: {
    phase?: string;
    podIP?: string;
    containerStatuses?: {
      name: string;
      imageID?: string;
      ready?: boolean;
      restartCount?: number;
    }[];
  };
}
/** The product's workloads, as one heartbeat read them. */
export interface ProductWorkloads {
  deployments: Workload[];
  statefulSets: Workload[];
  pods: Pod[];
}

const unknown = (value: string | undefined | null) =>
  value?.trim() ? value.trim().slice(0, 512) : "unknown";
const clip = (value: string | undefined, length: number) =>
  (value ?? "").slice(0, length);

export function productTarget(config: AgentConfig) {
  return {
    namespace: config.product.namespace,
    release: config.product.releaseName,
    cwd: "/tmp",
    timeoutSeconds: 600,
  };
}

/** The server's internal status Service, which answers /release to the agent's namespace without
 * pods/exec (the chart's `server.internalStatus`, which the agent's pins switch on). */
export function internalReleaseUrl(config: AgentConfig) {
  return `http://${config.product.releaseName}-server-internal.${config.product.namespace}.svc:9464/release`;
}

/** What the server says on /release over its internal status Service, or null when it does not
 * answer there (a release without one, or no server running). */
export async function internalIdentity(
  config: AgentConfig,
): Promise<ReleaseIdentity | null> {
  try {
    const response = await fetch(internalReleaseUrl(config), {
      signal: AbortSignal.timeout(5_000),
    });
    if (response.ok) return (await response.json()) as ReleaseIdentity;
  } catch {
    // No internal status Service on this release.
  }
  return null;
}

/** What the running server says on /release, or null when there is no server to ask. It asks the
 * internal status Service first, and from inside the server's container where a release has none. */
export async function readIdentity(
  config: AgentConfig,
  cluster: AgentCluster,
): Promise<ReleaseIdentity | null> {
  const internal = await internalIdentity(config);
  if (internal) return internal;
  try {
    const target = productTarget(config);
    const deployment = await cluster.serverDeployment(target);
    if ((deployment.spec.replicas ?? 1) === 0) return null;
    return await cluster.execIdentity(
      target,
      deployment.metadata?.name ?? `${target.release}-server`,
    );
  } catch {
    return null;
  }
}

/**
 * The product chart's version as Helm stamped it on the release's own Deployments: the
 * `helm.sh/chart` label (`openbot-<version>`, or `openbot-bundle-<version>` for the bundle) on a
 * Deployment of this release (`app.kubernetes.io/instance`). For an install whose release Flux does
 * not run (upgrades not set up: the agent the product chart installs, or one beside a release
 * something else deploys, as OpenBot Cloud staging), where there is no HelmRelease history to read.
 * Undefined when no Deployment of the release carries it.
 */
export function chartVersionFromLabels(
  deployments: Workload[],
  config: Pick<AgentConfig, "product">,
): string | undefined {
  const chart =
    config.product.chart === "bundle" ? "openbot-bundle" : "openbot";
  const pattern = new RegExp(
    `^${chart}-(\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.-]+)?)$`,
  );
  for (const deployment of deployments) {
    const labels = deployment.metadata.labels ?? {};
    if (labels["app.kubernetes.io/instance"] !== config.product.releaseName)
      continue;
    const version = pattern.exec(labels["helm.sh/chart"] ?? "")?.[1];
    if (version) return version;
  }
  return undefined;
}

export async function collectHeartbeat(options: {
  config: ReadyAgent["config"];
  kube: Kube;
  cluster: AgentCluster;
  /** The product's HelmRelease as this heartbeat read it; null without upgrades or when absent. */
  helmRelease: HelmRelease | null;
  upgrade: {
    state: UpgradeState;
    targetVersion: string | null;
    journal: string | null;
  };
  acceptedVersion: string | null;
  /** Given the workloads this heartbeat read, so nothing else reads them again (usage.ts). */
  onWorkloads?: (workloads: ProductWorkloads) => void;
  /** Called with what the server says of itself, when it answers. */
  onIdentity?: (identity: ReleaseIdentity) => void;
}): Promise<Heartbeat> {
  const { config, kube } = options;
  const namespace = config.product.namespace;
  const release = upgradesOn(config) ? options.helmRelease : null;
  const [deployments, statefulSets, pods, identity] = await Promise.all([
    kube.list<Workload>(namespace, DEPLOYMENT).catch(() => []),
    kube.list<Workload>(namespace, STATEFUL_SET).catch(() => []),
    kube.list<Pod>(namespace, POD).catch(() => []),
    readIdentity(config, options.cluster),
  ]);
  options.onWorkloads?.({ deployments, statefulSets, pods });
  if (identity) options.onIdentity?.(identity);
  const imageDigests: Record<string, string> = {};
  for (const pod of pods) {
    const workload =
      pod.metadata.labels?.["app.kubernetes.io/component"] ??
      pod.metadata.labels?.["app.kubernetes.io/name"] ??
      pod.metadata.name;
    for (const container of pod.status?.containerStatuses ?? []) {
      const digest = container.imageID?.match(/sha256:[0-9a-f]{64}/)?.[0];
      if (digest && Object.keys(imageDigests).length < 64)
        imageDigests[`${workload}/${container.name}`.slice(0, 253)] = digest;
    }
  }
  const intelligenceChart = deployments
    .map((deployment) => deployment.metadata.labels?.["helm.sh/chart"] ?? "")
    .find((chart) => chart.startsWith("intelligence-"));
  const condition = release ? ready(release) : undefined;
  const history = release?.status?.history?.[0];
  return {
    installId: config.installId,
    agentVersion: AGENT_VERSION,
    cloud: config.cloud,
    openbot: {
      version: unknown(identity?.version ?? options.acceptedVersion),
      // Flux's last release when it runs the release; otherwise the chart Helm stamped on the
      // release's own Deployments.
      chartVersion: unknown(
        history?.chartVersion ??
          (release ? undefined : chartVersionFromLabels(deployments, config)),
      ),
      imageDigests,
    },
    intelligence: {
      chartVersion: intelligenceChart
        ? unknown(intelligenceChart.slice("intelligence-".length))
        : "none",
    },
    lastAppliedMigration: lastMigrationName(identity)
      ? clip(lastMigrationName(identity) ?? "", 512)
      : null,
    flux: {
      helmReleases: release
        ? [
            {
              name: release.metadata.name,
              ready: condition?.status === "True",
              reason: clip(condition?.reason, 512),
              message: clip(condition?.message, 2048),
              // The chart version and OCI digest of the last release Helm deployed. A history
              // entry's own `digest` is the Helm release's, not the chart's, so it is not used.
              lastAppliedRevision: clip(
                history?.status === "deployed" && history.chartVersion
                  ? `${history.chartVersion}${condition?.status === "True" && release.status?.lastAttemptedRevisionDigest ? `@${release.status.lastAttemptedRevisionDigest}` : ""}`
                  : "",
                512,
              ),
            },
          ]
        : [],
    },
    pods: [...deployments, ...statefulSets].slice(0, 64).map((workload) => ({
      workload: workload.metadata.name.slice(0, 512),
      ready: workload.status?.readyReplicas ?? 0,
      desired: workload.spec?.replicas ?? 0,
    })),
    upgrade: options.upgrade,
    // Whether this agent runs upgrades, so CopilotKit's service and OpenBot's screen can tell a
    // connected install with upgrades set up from one without.
    upgrades: upgradesOn(config) ? "on" : "not-set-up",
    sentAt: new Date().toISOString(),
  };
}
