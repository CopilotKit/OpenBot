/**
 * WHAT THE AGENT REPORTS FOR A TRIAL LICENCE (src/usage.ts), end to end: heartbeats over real mutual
 * TLS to the fake management service, a cluster whose server pods each answer on an internal status
 * port of their own over real HTTP, and the bytes that arrive.
 *
 * What must not regress:
 * - each server is asked once a heartbeat, for its own series, and the workloads go to one of them,
 *   so nothing is counted once per server;
 * - a server that answers 404 (any licence but a trial, or a server from before this) sends nothing,
 *   and an agent whose chart runs a metrics collector never asks;
 * - a trial that becomes a paid licence stops with the servers' answer alone;
 * - nothing that is slow, broken or unreachable holds up a heartbeat or piles up;
 * - a pod is asked directly, whatever proxy the cluster sets.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  type Mock,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_USAGE_NEXT_PART_HEADER,
  AGENT_USAGE_PATH,
  AgentUsageRequest,
  OTLP_MAX_BYTES,
  OTLP_METRICS_PATH,
} from "../../shared/management-contract";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { ManagementAgent } from "../src/agent";
import { ManagementClient } from "../src/client";
import { AgentConfig, loadAgent, type ReadyAgent } from "../src/config";
import { Kube } from "../src/kube";
import { internalReleaseUrl } from "../src/status";
import { UsageReporter } from "../src/usage";
import { FakeKubeApi } from "./fake-kube-api";
import {
  FakeManagementService,
  makePki,
  type TestPki,
} from "./fake-management-service";

// Starts processes (openssl, a second agent): room for a busy runner.
setDefaultTimeout(60_000);

const installId = "7c1f0b52-93da-4e6b-8f27-5a1d3c9e4b60";
/** A pod named after a person, as a computer's can be: the name must never be passed on. */
const PERSONAL_POD = "computer-ada-secretname";

let pki: TestPki;
let fleet: FakeManagementService;
let url = "";
let internalStatus: Mock<typeof fetch>;

beforeAll(async () => {
  pki = makePki(installId, ["127.0.0.1"]);
  fleet = new FakeManagementService(pki, installId);
  url = `https://127.0.0.1:${await fleet.start()}`;
});
beforeEach(() => {
  fleet.metrics.length = 0;
  // The release's internal status Service is a cluster name: refused at once, as agent-only.test.ts.
  const realFetch = globalThis.fetch;
  const statusUrl = internalReleaseUrl(config());
  internalStatus = spyOn(globalThis, "fetch").mockImplementation(((
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) =>
    String(input) === statusUrl
      ? Promise.reject(new TypeError("fetch failed: connection refused"))
      : realFetch(input, init)) as typeof fetch);
});
afterEach(() => internalStatus.mockRestore());
afterAll(() => {
  fleet.stop();
  rmSync(pki.directory, { recursive: true, force: true });
});

function config() {
  return AgentConfig.parse({
    managementUrl: url || "https://127.0.0.1:1",
    installId,
    managedUpgrades: false,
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
        valuesFrom: [],
      },
    },
    backup: { kind: "none", timeoutSeconds: 900 },
    stateConfigMap: "openbot-agent-state",
    supportBundle: { pvc: "openbot-support-bundles" },
  }) as ReadyAgent["config"];
}

/**
 * One OpenBot server's internal status port. `parts`: what it answers with on a trial licence, one
 * body a part; null: 404, as on any other licence and as a server from before this path.
 */
class ServerPod {
  readonly asked: ReturnType<typeof AgentUsageRequest.parse>[] = [];
  parts: (string | Uint8Array<ArrayBuffer>)[] | null;
  /** While set, an ask is answered only once it settles. */
  held: Promise<void> | null = null;
  private readonly server: ReturnType<typeof Bun.serve>;

  constructor(
    readonly uid: string,
    parts: ServerPod["parts"],
  ) {
    this.parts = parts;
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        if (
          request.method !== "POST" ||
          new URL(request.url).pathname !== AGENT_USAGE_PATH
        )
          return new Response("Not Found", { status: 404 });
        const ask = AgentUsageRequest.parse(await request.json());
        this.asked.push(ask);
        await this.held;
        if (!this.parts) return new Response("Not Found", { status: 404 });
        return new Response(this.parts[ask.part], {
          headers: {
            "content-type": "application/x-protobuf",
            ...(ask.part + 1 < this.parts.length
              ? { [AGENT_USAGE_NEXT_PART_HEADER]: String(ask.part + 1) }
              : {}),
          },
        });
      },
    });
    atTestEnd(() => this.server.stop(true));
  }

  get port() {
    return this.server.port;
  }
}

async function cluster(servers: ServerPod[]) {
  const api = new FakeKubeApi(pki);
  api.flux = false;
  await api.start();
  atTestEnd(() => api.stop());
  const labels = {
    "app.kubernetes.io/instance": "openbot",
    "app.kubernetes.io/component": "server",
  };
  api.put({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: "openbot-server", namespace: "openbot", labels },
    spec: { replicas: servers.length, selector: { matchLabels: labels } },
    status: {
      readyReplicas: servers.length,
      availableReplicas: servers.length,
    },
  });
  for (const [index, server] of servers.entries())
    api.put({
      apiVersion: "v1",
      kind: "Pod",
      metadata: {
        name: `openbot-server-${index}`,
        namespace: "openbot",
        uid: server.uid,
        labels,
      },
      spec: {
        containers: [
          {
            name: "server",
            ports: [
              { name: "http", containerPort: 3000 },
              { name: "internal-status", containerPort: server.port },
            ],
          },
        ],
      },
      status: {
        phase: "Running",
        podIP: "127.0.0.1",
        containerStatuses: [{ name: "server", ready: true, restartCount: 2 }],
      },
    } as never);
  api.put({
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name: PERSONAL_POD, namespace: "openbot", uid: "uid-computer" },
    status: { phase: "Pending", containerStatuses: [] },
  } as never);
  return api;
}

/** The agent as main.ts puts it together; `reports`: whether its chart wrote usage.json. */
function agentOn(
  api: FakeKubeApi,
  { reports = true, managementUrl = url } = {},
) {
  const lines: string[] = [];
  const log = (message: string) => void lines.push(message);
  const ready: ReadyAgent = {
    config: config(),
    credentials: { cert: pki.client.cert, key: pki.client.key, ca: pki.ca },
    jobs: { backup: "kind: Job\n", supportBundle: "kind: Job\n" },
  };
  const client = new ManagementClient(managementUrl, ready.credentials, 5_000);
  const management = new ManagementAgent(
    ready,
    new Kube(api.kubeConfig()),
    client,
    log,
  );
  if (reports)
    management.usage = new UsageReporter(
      ready.config,
      { serverPort: "internal-status" },
      client,
      log,
    );
  return { management, lines };
}

const arrived = () =>
  fleet.metrics.map(({ path, encoding, body }) => {
    expect(path).toBe(OTLP_METRICS_PATH);
    expect(encoding).toBe("gzip");
    return new TextDecoder().decode(Bun.gunzipSync(body));
  });

describe("the agent's report for a trial licence", () => {
  test("asks every server for its own series, gives the workloads to one, and passes on every part as it came", async () => {
    const pods = [
      new ServerPod("uid-a", ["a-health", "a-days-1", "a-days-2"]),
      new ServerPod("uid-b", ["b-health"]),
      new ServerPod("uid-c", ["c-health"]),
    ];
    const { management, lines } = agentOn(await cluster(pods));
    await management.tick();
    await waitUntil(() => fleet.metrics.length === 5, "every part arrive");

    expect(arrived().sort()).toEqual([
      "a-days-1",
      "a-days-2",
      "a-health",
      "b-health",
      "c-health",
    ]);
    expect(pods.map((pod) => pod.asked.map((ask) => ask.part))).toEqual([
      [0, 1, 2],
      [0],
      [0],
    ]);
    for (const pod of pods)
      expect(new Set(pod.asked.map((ask) => ask.podUid))).toEqual(
        new Set([pod.uid]),
      );
    const withWorkloads = pods
      .flatMap((pod) => pod.asked)
      .filter((ask) => ask.workloads);
    expect(withWorkloads).toHaveLength(1);
    expect(withWorkloads[0]?.workloads?.deployments).toEqual([
      { name: "openbot-server", available: 3, desired: 3 },
    ]);
    expect(withWorkloads[0]?.workloads?.pods).toContainEqual({
      uid: "uid-a",
      phase: "Running",
      containers: [{ name: "server", ready: true, restarts: 2 }],
    });
    expect(JSON.stringify(pods.map((pod) => pod.asked))).not.toContain(
      PERSONAL_POD,
    );
    expect(lines.filter((line) => line.includes("trial"))).toHaveLength(1);
  });

  test("sends nothing where the servers answer 404, asks the cluster for nothing more, and stops when a trial becomes paid", async () => {
    const pod = new ServerPod("uid-a", null);
    const api = await cluster([pod]);
    // What a heartbeat asks the cluster for from an agent that has no usage to report.
    const without = agentOn(api, { reports: false }).management;
    await without.tick();
    const settled = api.requests.length;
    await without.tick();
    const plain = api.requests.length - settled;
    expect(pod.asked).toEqual([]);

    const { management } = agentOn(api);
    const heartbeats = fleet.heartbeats.length;
    await management.tick();
    await waitUntil(() => pod.asked.length === 1, "the server asked");
    const firstCost = api.requests.length;
    await management.tick();
    await waitUntil(() => pod.asked.length === 2, "the server asked again");
    expect(api.requests.length - firstCost).toBe(plain);
    expect(fleet.heartbeats.length).toBe(heartbeats + 2);
    expect(fleet.metrics).toEqual([]);

    // The trial, then the paid licence's key: the server's answer is all that changes.
    pod.parts = ["trial"];
    await management.tick();
    await waitUntil(() => fleet.metrics.length === 1, "the trial's report");
    pod.parts = null;
    await management.tick();
    await waitUntil(() => pod.asked.length === 4, "the paid server asked");
    await management.tick();
    await waitUntil(() => pod.asked.length === 5, "and asked again");
    expect(fleet.metrics).toHaveLength(1);
  });

  test("an agent whose chart runs a collector, or is from before this, never asks a server", async () => {
    const directory = join(pki.directory, "agent-config");
    const { installId: _, ...rest } = config();
    mkdirSync(directory);
    const file = (name: string, text: string) =>
      writeFileSync(join(directory, name), text);
    file("config.json", JSON.stringify({ ...rest, installId }));
    file("backup-job.yaml", "kind: Job\n");
    file("support-bundle-job.yaml", "kind: Job\n");
    file("tls.crt", pki.client.cert);
    file("tls.key", pki.client.key);
    expect(loadAgent(directory, directory).usage).toBeUndefined();
    file("usage.json", JSON.stringify({ serverPort: "internal-status" }));
    expect(loadAgent(directory, directory).usage).toEqual({
      serverPort: "internal-status",
    });

    const pod = new ServerPod("uid-a", ["trial"]);
    const { management } = agentOn(await cluster([pod]), { reports: false });
    await management.tick();
    await management.tick();
    expect(pod.asked).toEqual([]);
    expect(fleet.metrics).toEqual([]);
  });

  test("a server that hangs or answers too much never holds up a heartbeat, and rounds never pile up", async () => {
    const release = Promise.withResolvers<void>();
    const stuck = new ServerPod("uid-a", ["late"]);
    stuck.held = release.promise;
    const { management, lines } = agentOn(await cluster([stuck]));
    const heartbeats = fleet.heartbeats.length;
    for (let beat = 0; beat < 5; beat++) await management.tick();
    expect(fleet.heartbeats.length).toBe(heartbeats + 5);
    await waitUntil(() => stuck.asked.length === 1, "the one ask");
    expect(stuck.asked).toHaveLength(1);
    release.resolve();
    await waitUntil(() => fleet.metrics.length === 1, "the held report");

    // More than the service takes: refused while it is read, said once, and nothing sent.
    stuck.held = null;
    stuck.parts = [new Uint8Array(OTLP_MAX_BYTES + 1)];
    const failed = () =>
      lines.filter((line) => line.includes("did not get through")).length;
    await management.tick();
    await waitUntil(() => failed() === 1, "the oversized report refused");
    await management.tick();
    await waitUntil(() => stuck.asked.length === 3, "another try");
    expect(failed()).toBe(1);
    expect(fleet.metrics).toHaveLength(1);
  });

  test("with the management service out of reach, no server is asked at all", async () => {
    const pod = new ServerPod("uid-a", ["trial"]);
    const { management } = agentOn(await cluster([pod]), {
      managementUrl: "https://127.0.0.1:1",
    });
    await expect(management.tick()).rejects.toThrow();
    expect(pod.asked).toEqual([]);
  });

  test("a pod is asked directly where the cluster sets a proxy", async () => {
    const pod = new ServerPod("uid-a", ["direct"]);
    let proxied = 0;
    const proxy = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        proxied += 1;
        return new Response("Not Found", { status: 404 });
      },
    });
    atTestEnd(() => proxy.stop(true));
    const source = join(import.meta.dir, "../src/usage.ts");
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { askServer } = await import(${JSON.stringify(source)});
         const part = await askServer({ uid: "uid-a", host: "127.0.0.1", port: ${pod.port} }, { podUid: "uid-a" });
         console.log(new TextDecoder().decode(part.body));`,
      ],
      {
        env: {
          PATH: process.env.PATH ?? "",
          HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
          http_proxy: `http://127.0.0.1:${proxy.port}`,
        },
        stdout: "pipe",
        stderr: "inherit",
      },
    );
    expect((await new Response(child.stdout).text()).trim()).toBe("direct");
    expect(proxied).toBe(0);
  }, 15_000);
});
