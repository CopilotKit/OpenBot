/**
 * What an install on a trial licence reports beside its heartbeat: usage counts, token counts and
 * health metrics, the ones docs/managed-upgrades.md lists. The agent makes none of them and decides
 * nothing. After a heartbeat the service answered, it asks each of OpenBot's servers for its report
 * (`AGENT_USAGE_PATH`, on the internal status port the agent already reads `/release` from), and
 * passes on what they answer with the install's own certificate.
 *
 * THE SERVER DECIDES, because it has read the licence. On any other licence it answers 404, as a
 * server from before this path does, and nothing is sent. So a trial that becomes a paid licence
 * stops with the new licence key alone.
 *
 * EVERY SERVER IS ASKED, at its own pod's address: each counts its own requests. What comes from the
 * database only the server leading the scheduled work answers with, and how the workloads stand goes
 * to one server alone, so neither grows with the number of servers.
 *
 * IT NEVER GETS IN THE WAY. `report` is not waited for, a round still running when the next heartbeat
 * comes is left to finish and that heartbeat's is skipped, and every call has a time limit. Nothing is
 * queued or written down: one part of one report is held at a time, and one that can't be sent is
 * dropped. The next minute's says the same and more: counters are running totals, and the day's
 * counts are for today and yesterday, whole.
 */
import { request } from "node:http";
import {
  AGENT_USAGE_MAX_PARTS,
  AGENT_USAGE_MAX_PODS,
  AGENT_USAGE_NEXT_PART_HEADER,
  AGENT_USAGE_PATH,
  type AgentUsageRequest,
  type AgentUsageWorkloads,
  OTLP_MAX_BYTES,
} from "../../shared/management-contract";
import type { ManagementClient } from "./client";
import type { ReadyAgent, UsageConfig } from "./config";
import type { Pod, ProductWorkloads } from "./status";

type Log = (message: string, fields?: Record<string, unknown>) => void;

/** How long one server has to answer for one part of its report. */
const ASK_TIMEOUT_MS = 15_000;
const PHASES = ["Pending", "Running", "Succeeded", "Failed"] as const;

/** Where one server answers, and the uid its own series are told apart by. */
interface ServerAddress {
  uid: string;
  host: string;
  port: number;
}

/** The product's running servers, each at its own pod's internal status port. */
export function serverAddresses(
  pods: Pod[],
  release: string,
  portName: string,
): ServerAddress[] {
  return pods.flatMap((pod) => {
    const labels = pod.metadata.labels ?? {};
    const port = pod.spec?.containers
      ?.flatMap((container) => container.ports ?? [])
      .find((candidate) => candidate.name === portName)?.containerPort;
    if (
      labels["app.kubernetes.io/instance"] !== release ||
      labels["app.kubernetes.io/component"] !== "server" ||
      pod.status?.phase !== "Running" ||
      pod.metadata.deletionTimestamp ||
      !pod.metadata.uid ||
      !pod.status.podIP ||
      !port
    )
      return [];
    return [{ uid: pod.metadata.uid, host: pod.status.podIP, port }];
  });
}

/** How the workloads stand, as the contract says it: a pod by its uid, never by its name. */
export function workloadsSummary(
  namespace: string,
  read: ProductWorkloads,
): AgentUsageWorkloads {
  return {
    namespace,
    deployments: read.deployments.slice(0, 500).map((deployment) => ({
      name: deployment.metadata.name,
      available: deployment.status?.availableReplicas ?? 0,
      desired: deployment.spec?.replicas ?? 0,
    })),
    statefulSets: read.statefulSets.slice(0, 500).map((statefulSet) => ({
      name: statefulSet.metadata.name,
      ready: statefulSet.status?.readyReplicas ?? 0,
      desired: statefulSet.spec?.replicas ?? 0,
    })),
    pods: read.pods
      .filter((pod) => pod.metadata.uid)
      .slice(0, AGENT_USAGE_MAX_PODS)
      .map((pod) => ({
        uid: pod.metadata.uid ?? "",
        phase:
          PHASES.find((phase) => phase === pod.status?.phase) ??
          ("Unknown" as const),
        containers: (pod.status?.containerStatuses ?? [])
          .slice(0, 32)
          .map((container) => ({
            name: container.name,
            ready: container.ready === true,
            restarts: container.restartCount ?? 0,
          })),
      })),
  };
}

/** One part of a server's report, or null when it has none to give (any licence but a trial). */
type Part = { body: Uint8Array<ArrayBuffer>; next: number | null } | null;

/**
 * Asks one server for one part. On node:http rather than fetch, which sends a request for a pod's
 * address to HTTP_PROXY where a cluster sets one, and a corporate proxy reaches no pod.
 */
export function askServer(
  server: ServerAddress,
  ask: AgentUsageRequest,
  timeoutMs = ASK_TIMEOUT_MS,
): Promise<Part> {
  const body = JSON.stringify(ask);
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: server.host,
        port: server.port,
        path: AGENT_USAGE_PATH,
        method: "POST",
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (response) => {
        const refuse = (why: string) => {
          response.destroy();
          reject(new Error(`the server's usage report ${why}`));
        };
        if (response.statusCode === 404) {
          response.destroy();
          resolve(null);
          return;
        }
        if (response.statusCode !== 200)
          return refuse(`was answered ${response.statusCode}`);
        if (response.headers["content-type"] !== "application/x-protobuf")
          return refuse("is not OTLP metrics");
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.byteLength;
          if (size > OTLP_MAX_BYTES)
            refuse(`is larger than ${OTLP_MAX_BYTES} bytes`);
          else chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => {
          const next = Number(response.headers[AGENT_USAGE_NEXT_PART_HEADER]);
          resolve({
            body: new Uint8Array(Buffer.concat(chunks)),
            next: Number.isInteger(next) && next > 0 ? next : null,
          });
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

export class UsageReporter {
  private round: Promise<void> | null = null;
  /** What the last round came to, logged when it changes and not every minute. */
  private state: "none" | "reporting" | "failing" = "none";

  constructor(
    private readonly config: ReadyAgent["config"],
    private readonly usage: UsageConfig,
    private readonly client: Pick<ManagementClient, "metrics">,
    private readonly log: Log,
  ) {}

  /** Starts a round unless one is still running. Never throws; resolves when the round is over. */
  report(read: ProductWorkloads): Promise<void> {
    this.round ??= this.run(read).finally(() => {
      this.round = null;
    });
    return this.round;
  }

  private async run(read: ProductWorkloads) {
    try {
      const { sent, error } = await this.send(read);
      if (error) this.became("failing", { error });
      else this.became(sent > 0 ? "reporting" : "none");
    } catch (error) {
      this.became("failing", { error: String(error) });
    }
  }

  /** Each server's report, part by part. A server that can't be asked is passed over; a report the
   * service doesn't take ends the round, as the next one would go the same way. */
  private async send(read: ProductWorkloads) {
    const { namespace, releaseName } = this.config.product;
    const servers = serverAddresses(
      read.pods,
      releaseName,
      this.usage.serverPort,
    );
    let workloads: AgentUsageWorkloads | undefined = workloadsSummary(
      namespace,
      read,
    );
    let sent = 0;
    let error: string | undefined;
    for (const server of servers) {
      let part: number | null = 0;
      while (part !== null && part < AGENT_USAGE_MAX_PARTS) {
        let answer: Part;
        try {
          answer = await askServer(server, {
            podUid: server.uid,
            part,
            ...(workloads ? { workloads } : {}),
          });
        } catch (failure) {
          error = String(failure);
          break;
        }
        if (!answer) break;
        workloads = undefined;
        await this.client.metrics(answer.body);
        sent += 1;
        part = answer.next !== null && answer.next > part ? answer.next : null;
      }
    }
    return { sent, error };
  }

  private became(
    state: UsageReporter["state"],
    fields?: Record<string, unknown>,
  ) {
    if (state === this.state) return;
    const before = this.state;
    this.state = state;
    if (state === "reporting")
      this.log("reporting usage and health for a trial licence");
    else if (state === "failing")
      this.log(
        "a usage report did not get through; OpenBot runs on, and the next one goes with the next heartbeat",
        fields,
      );
    else if (before !== "none")
      this.log("the server has no usage to report on this licence");
  }
}
