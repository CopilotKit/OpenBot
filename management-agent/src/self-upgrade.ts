/**
 * The agent's own upgrade: every release the management service moves an install to names the
 * release's `openbot-agent` chart too (`charts.agent`), and the agent moves its own Helm release to it
 * first, before the product, so the release's agent, its collector and its allowlist run the
 * product's upgrade and read what the new product sends.
 *
 * HOW, and why this way:
 *
 * 1. Flux pulls the agent chart by its exact digest and checks its signature, with the product's
 *    keys, registry and sign-in, on an OCIRepository of its own (`Flux.checkSignature`). A chart that
 *    is unsigned or signed with another key is refused before anything is touched.
 * 2. A Job the chart defines (`agent-upgrade-job.yaml`) runs the command a person runs by hand,
 *    `helm upgrade <release> <chart> --reset-then-reuse-values --rollback-on-failure`, on the archive
 *    Flux verified (source-controller serves it inside the namespace). Helm reads the release's own
 *    record, so the person's values are kept exactly, over the new chart's defaults; the agent reads
 *    no Secret. The Job runs as `openbot-agent-upgrader`, namespace admin in the agent's and the
 *    product's namespaces and nothing cluster-wide.
 * 3. A Job, not helm-controller: helm-controller cannot safely upgrade the release that holds
 *    helm-controller itself (a SIGTERM cancels the action in flight, and its rollback has no target
 *    on the first upgrade of a release the Helm CLI installed). The Job runs apart from the agent and
 *    from Flux, so replacing either never interrupts it.
 * 4. Never without an agent: the agent's Deployment waits 30 seconds before a new pod counts as
 *    ready, so an agent that crash-loops fails Helm's wait, and Helm puts the previous release back.
 *    An agent holds no data, so going back is always safe, unlike the product.
 *
 * The journal records it like a promotion (`component: "agent"`). The agent that runs once the Job
 * has finished, the new one or the one Helm put back, reads the Job's verdict: accepted, or
 * `recovery-required` with Helm's reason, which the management service raises as an alert and which
 * blocks every further upgrade until a person clears it, as a failed product upgrade does.
 */
import type { PromotionJournal } from "../../shared/kubernetes-promotion";
import type { DesiredState } from "../../shared/management-contract";
import type { SelfUpgradeConfig } from "./config";
import { fillJob } from "./jobs";
import { JOB, type Kube, POD } from "./kube";

/** The journal of the agent's own upgrade: a promotion journal that says so. */
export interface AgentJournal extends PromotionJournal {
  component: "agent";
  /** The agent chart it moves to. */
  chart: { version: string; digest: string };
  /** The upgrade Job, once created. */
  job?: string;
  startedAt: string;
}

export function isAgentJournal(
  journal: PromotionJournal | null,
): journal is AgentJournal {
  return (
    journal !== null &&
    (journal as Partial<AgentJournal>).component === "agent" &&
    typeof (journal as Partial<AgentJournal>).chart?.version === "string"
  );
}

const CHART_VERSION =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * The release's agent chart, when the agent should move to it: the desired state names one, this
 * agent's chart sets up its own upgrade, and it is another version than the one this agent runs
 * from. Never an older one: a person who upgraded the agent ahead of the release keeps it.
 */
export function agentUpgradeTarget(
  self: SelfUpgradeConfig | undefined,
  desired: DesiredState,
) {
  const chart = desired.charts.agent;
  if (!self || !chart || chart.version === self.chartVersion) return null;
  if (
    CHART_VERSION.test(chart.version) &&
    CHART_VERSION.test(self.chartVersion) &&
    Bun.semver.order(chart.version, self.chartVersion) < 0
  )
    return null;
  return chart;
}

/** The upgrade Job for `operation`, installing the chart archive at `chartUrl`. */
export function fillAgentUpgradeJob(
  template: string,
  operation: string,
  chartUrl: string,
) {
  if (!/^https?:\/\/[A-Za-z0-9._~:/?#@!$&()*+,;=%-]+$/.test(chartUrl))
    throw new Error(`not a chart archive's address: ${chartUrl.slice(0, 200)}`);
  return fillJob(template.replaceAll("__CHART__", chartUrl), operation);
}

interface Job {
  status?: {
    succeeded?: number;
    failed?: number;
    conditions?: { type: string; status: string; message?: string }[];
  };
}
interface JobPod {
  metadata: { name: string; creationTimestamp?: string };
  status?: {
    containerStatuses?: {
      state?: { terminated?: { exitCode?: number; message?: string } };
    }[];
  };
}

export type JobVerdict =
  | { state: "running" }
  | { state: "succeeded" }
  | { state: "failed"; reason: string }
  | { state: "missing" };

/**
 * Where the upgrade Job is. A failed one says why in Helm's own words: the last lines it printed,
 * which Kubernetes keeps as the container's termination message (`FallbackToLogsOnError`).
 */
export async function jobVerdict(
  kube: Kube,
  namespace: string,
  name: string,
): Promise<JobVerdict> {
  const job = await kube.get<Job>(namespace, JOB, name);
  if (!job) return { state: "missing" };
  if ((job.status?.succeeded ?? 0) > 0) return { state: "succeeded" };
  const failed = job.status?.conditions?.find(
    (condition) => condition.type === "Failed" && condition.status === "True",
  );
  if (!failed && (job.status?.failed ?? 0) === 0) return { state: "running" };
  const pods = await kube
    .list<JobPod>(namespace, POD, `job-name=${name}`)
    .catch(() => [] as JobPod[]);
  const said = pods
    .flatMap((pod) => pod.status?.containerStatuses ?? [])
    .map((status) => status.state?.terminated?.message?.trim())
    .find(Boolean);
  return {
    state: "failed",
    reason: (said ?? failed?.message ?? "the Job failed").slice(-1500),
  };
}
