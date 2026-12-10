/**
 * PLATFORM MODE (design "Intelligence platform: managed updates for the whole install", revision 5:
 * 2.4, 2.5, 3.1, 3.2). Intelligence is the platform and owns management; the agent reads the switch,
 * the opt-out and Intelligence's version from Intelligence's internal status port and reports back.
 *
 * What must hold:
 *  - the switch `off` suspends the product's HelmRelease and stops upgrades; `on` lifts the
 *    suspension the switch made; a person's suspension is never lifted;
 *  - the heartbeat says `upgrades: off` and carries `platform` and `products` only once the service
 *    said it accepts them; before that, it is the shape every service accepts;
 *  - the platform unreachable: the switch last read is used; never read: it is off;
 *  - opted out on the platform: no heartbeat at all, and the platform still hears the report;
 *  - the report carries the level, the install id, the certificate and what was last applied;
 *  - a standalone Intelligence upgrades: backup first when the database changes, then the pin, then
 *    Intelligence's own word that it runs the release and migrated; a failure after the pin is
 *    `recovery-required` and nothing is rolled back.
 *
 * The Kubernetes API is fake-kube-api.ts, CopilotKit's service fake-management-service.ts over real
 * mutual TLS, and Intelligence's internal port a real HTTP server here that checks the agent's
 * bearer token as app-api does.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type DesiredState,
  type PlatformAgentReport,
  type PlatformStatus,
  PlatformAgentReport as ReportSchema,
  releaseManifestDigest,
} from "../../shared/management-contract";
import { ManagementAgent } from "../src/agent";
import { ManagementClient } from "../src/client";
import { AgentConfig, type ReadyAgent } from "../src/config";
import { Kube } from "../src/kube";
import { FakeKubeApi, type KubeObject } from "./fake-kube-api";
import {
  FakeManagementService,
  makePki,
  type TestPki,
} from "./fake-management-service";

const TIMEOUT_MS = 30_000;
const installId = "4e2a7c91-5b3d-4f08-a6e1-2c9d8b7f6a50";
const PROJECTED_TOKEN = "projected-service-account-token";

let pki: TestPki;
let fleet: FakeManagementService;
let url = "";
let tokenFile = "";

/** Intelligence's internal status port, as app-api serves it to the agent. */
class FakePlatform {
  status: PlatformStatus = {
    version: "0.17.0",
    chartVersion: "0.17.0",
    lastAppliedMigration: "0041_learning",
    databaseIdentity: "epoch-1",
    instanceId: null,
    capabilities: [],
    management: {
      upgrades: "on",
      optedOut: false,
      revision: 1,
      installId,
      changedBy: "agent:first-report",
      changedAt: "2026-12-09T14:00:00-08:00",
    },
  };
  down = false;
  readonly reports: PlatformAgentReport[] = [];
  readonly refusedTokens: (string | null)[] = [];
  private server: ReturnType<typeof Bun.serve> | null = null;

  start() {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        if (this.down) return new Response("unavailable", { status: 503 });
        const auth = request.headers.get("authorization");
        if (auth !== `Bearer ${PROJECTED_TOKEN}`) {
          this.refusedTokens.push(auth);
          return new Response("refused", { status: 401 });
        }
        const path = new URL(request.url).pathname;
        if (request.method === "GET" && path === "/platform/status")
          return Response.json(this.status);
        if (request.method === "POST" && path === "/platform/agent-report") {
          const parsed = ReportSchema.safeParse(await request.json());
          if (!parsed.success) return new Response("bad", { status: 400 });
          this.reports.push(parsed.data);
          return new Response(null, { status: 204 });
        }
        return new Response("not found", { status: 404 });
      },
    });
    return `http://127.0.0.1:${this.server.port}`;
  }

  stop() {
    this.server?.stop(true);
  }
}

const apis: FakeKubeApi[] = [];
const platforms: FakePlatform[] = [];

beforeAll(async () => {
  pki = makePki(installId, ["127.0.0.1"]);
  fleet = new FakeManagementService(pki, installId);
  url = `https://127.0.0.1:${await fleet.start()}`;
  tokenFile = join(pki.directory, "projected-token");
  writeFileSync(tokenFile, `${PROJECTED_TOKEN}\n`);
});
afterAll(() => {
  for (const api of apis) api.stop();
  for (const platform of platforms) platform.stop();
  fleet.stop();
  rmSync(pki.directory, { recursive: true, force: true });
});

function agent(
  statusUrl: string,
  chart: "bundle" | "intelligence",
  activation?: "always" | "when-product-is-platform",
): ReadyAgent {
  const config = AgentConfig.parse({
    managementUrl: url,
    installId,
    managedUpgrades: true,
    cloud: "other",
    commandPublicKey: fleet.publicKey,
    window: null,
    agentNamespace: "openbot-system",
    platform: { statusUrl, tokenFile, ...(activation ? { activation } : {}) },
    product: {
      chart,
      releaseName: chart === "intelligence" ? "intelligence" : "openbot",
      namespace: chart === "intelligence" ? "intelligence" : "openbot",
      helmRelease: "product",
      ociRepository: "product",
      pinsConfigMap: "openbot-agent-pins",
      source: {
        url: "oci://registry.example.test/charts/product",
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
    backup: { kind: "command", timeoutSeconds: 900 },
    stateConfigMap: "openbot-agent-state",
    supportBundle: { pvc: "openbot-support-bundles" },
  }) as ReadyAgent["config"];
  return {
    config,
    credentials: { cert: pki.client.cert, key: pki.client.key, ca: pki.ca },
    jobs: {
      backup:
        "apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: backup-__OPERATION__\n  namespace: openbot-system\nspec: {}\n",
      supportBundle: "kind: Job\n",
    },
  };
}

/**
 * A cluster whose helm-controller installs whatever the source is pinned to (or fails, when
 * `failRelease`), whose Jobs succeed, and whose Intelligence reaches the pinned release (`onRelease`).
 */
async function cluster(
  options: {
    failRelease?: boolean;
    onRelease?: (digest: string | undefined) => void;
  } = {},
) {
  const api = new FakeKubeApi(pki);
  apis.push(api);
  await api.start();
  const order: string[] = [];
  api.onWrite = (object: KubeObject, request) => {
    if (object.kind === "Job" && request.verb === "create") {
      order.push(`job:${object.metadata.name}`);
      object.status = { succeeded: 1 };
    }
    if (object.kind === "OCIRepository" && request.verb === "patch") {
      const digest = (object.spec as { ref?: { digest?: string } }).ref?.digest;
      if (
        digest &&
        !digest.startsWith("sha256:000") &&
        order.at(-1) !== `pin:${digest}`
      )
        order.push(`pin:${digest}`);
    }
    const token =
      object.metadata.annotations?.["reconcile.fluxcd.io/requestedAt"];
    if (
      object.kind !== "HelmRelease" ||
      !token ||
      object.status?.lastHandledReconcileAt === token
    )
      return;
    const digest = (
      api.object("OCIRepository", "openbot-system", "product")?.spec as {
        ref?: { digest?: string };
      }
    )?.ref?.digest;
    object.status = {
      observedGeneration: object.metadata.generation,
      lastHandledReconcileAt: token,
      lastAttemptedRevisionDigest: digest,
      conditions: [
        options.failRelease
          ? {
              type: "Ready",
              status: "False",
              reason: "UpgradeFailed",
              message: "migration job failed",
            }
          : { type: "Ready", status: "True", reason: "UpgradeSucceeded" },
      ],
    };
    if (!options.failRelease) options.onRelease?.(digest);
  };
  return { api, kube: new Kube(api.kubeConfig()), order };
}

function platform() {
  const fake = new FakePlatform();
  platforms.push(fake);
  return { fake, statusUrl: fake.start() };
}

function managed(
  kube: Kube,
  statusUrl: string,
  chart: "bundle" | "intelligence" = "bundle",
) {
  const logs: { message: string; fields?: Record<string, unknown> }[] = [];
  const ready = agent(statusUrl, chart);
  const client = new ManagementClient(url, ready.credentials);
  const management = new ManagementAgent(
    ready,
    kube,
    client,
    (message, fields) => logs.push({ message, fields }),
  );
  management.intelligencePollMs = 20;
  return { management, client, logs };
}

const helmRelease = (api: FakeKubeApi) =>
  api.object("HelmRelease", "openbot-system", "product");
const stateOf = (api: FakeKubeApi) =>
  JSON.parse(
    api.object("ConfigMap", "openbot-system", "openbot-agent-state")?.data?.[
      "state.json"
    ] ?? "{}",
  );

describe("the platform's update switch", () => {
  test(
    "off suspends the product and stops upgrades; on lifts the suspension it made",
    async () => {
      fleet.platformHeartbeat = true;
      fleet.desired = null;
      const { api, kube } = await cluster();
      const { fake, statusUrl } = platform();
      const { management, logs } = managed(kube, statusUrl);
      // The first tick creates the Flux objects; give the source a real pin, as after an upgrade.
      await management.tick();
      api.object("OCIRepository", "openbot-system", "product")!.spec.ref = {
        digest: `sha256:${"a".repeat(64)}`,
      };
      helmRelease(api)!.spec.suspend = false;

      fake.status.management = {
        ...fake.status.management,
        upgrades: "off",
        revision: 2,
        changedBy: "admin@example.test",
        changedAt: "2026-12-09T14:30:00-08:00",
      };
      await management.tick();
      expect(helmRelease(api)?.spec.suspend).toBe(true);
      expect(stateOf(api).suspendedBySwitch).toBe(true);
      const off = fleet.heartbeats.at(-1);
      expect(off?.upgrades).toBe("off");
      expect(off?.platform?.upgrades).toBe("off");
      expect(off?.platform?.upgradesOffBy).toBe("admin@example.test");
      expect(off?.products?.map((product) => product.product)).toEqual([
        "openbot",
        "intelligence",
      ]);
      expect(off?.upgrade.journal).toContain("switch is off");
      expect(
        logs.some(
          (entry) =>
            entry.message ===
            "suspended the product: the platform's update switch is off",
        ),
      ).toBe(true);

      fake.status.management = {
        ...fake.status.management,
        upgrades: "on",
        revision: 3,
      };
      await management.tick();
      expect(helmRelease(api)?.spec.suspend).toBe(false);
      expect(stateOf(api).suspendedBySwitch).toBe(false);
      expect(fleet.heartbeats.at(-1)?.upgrades).toBe("on");
      // The report says what was applied, for the platform's restore re-sync.
      const report = fake.reports.at(-1);
      expect(report).toEqual({
        level: "managed",
        installId,
        paused: false,
        optedOut: false,
        certificate: "ok",
        databaseIdentity: "epoch-1",
        revision: 3,
        upgrades: "on",
      });
      // The agent proved itself with its projected token on every call.
      expect(fake.refusedTokens).toEqual([]);
    },
    TIMEOUT_MS,
  );

  test(
    "a person's suspension is theirs: the switch neither marks nor lifts it",
    async () => {
      fleet.platformHeartbeat = true;
      const { api, kube } = await cluster();
      const { fake, statusUrl } = platform();
      const { management } = managed(kube, statusUrl);
      await management.tick();
      api.object("OCIRepository", "openbot-system", "product")!.spec.ref = {
        digest: `sha256:${"a".repeat(64)}`,
      };
      helmRelease(api)!.spec.suspend = true;
      fake.status.management.upgrades = "off";
      await management.tick();
      fake.status.management.upgrades = "on";
      await management.tick();
      expect(helmRelease(api)?.spec.suspend).toBe(true);
      expect(stateOf(api).suspendedBySwitch ?? false).toBe(false);
    },
    TIMEOUT_MS,
  );

  test(
    "unreachable: the switch last read is used; never read, it is off",
    async () => {
      fleet.platformHeartbeat = true;
      fleet.desired = null;
      const { api, kube } = await cluster();
      const { fake, statusUrl } = platform();
      const { management } = managed(kube, statusUrl);
      fake.down = true;
      // The first reply teaches the agent that the service takes the platform heartbeat.
      await management.tick();
      await management.tick();
      // Never read: off, and the heartbeat says so.
      expect(fleet.heartbeats.at(-1)?.upgrades).toBe("off");

      fake.down = false;
      await management.tick();
      expect(fleet.heartbeats.at(-1)?.upgrades).toBe("on");
      expect(
        JSON.parse(
          api.object("ConfigMap", "openbot-system", "openbot-agent-state")
            ?.data?.["platform.json"] ?? "{}",
        ).upgrades,
      ).toBe("on");

      fake.down = true;
      await management.tick();
      // The kept `on` holds while Intelligence is down, so a fix can still install.
      expect(fleet.heartbeats.at(-1)?.upgrades).toBe("on");
    },
    TIMEOUT_MS,
  );

  test(
    "the platform heartbeat goes only to a service that said it accepts it",
    async () => {
      fleet.platformHeartbeat = false;
      fleet.desired = null;
      const { kube } = await cluster();
      const { fake, statusUrl } = platform();
      const { management, client } = managed(kube, statusUrl);
      fake.status.management.upgrades = "off";
      const fresh = new ManagementAgent(
        agent(statusUrl, "bundle"),
        kube,
        new ManagementClient(url, agent(statusUrl, "bundle").credentials),
        () => {},
      );
      await fresh.tick();
      const legacy = fleet.heartbeats.at(-1);
      expect(legacy?.platform).toBeUndefined();
      expect(legacy?.products).toBeUndefined();
      expect(legacy?.upgrades).toBe("on");
      expect(legacy?.openbot).toBeDefined();
      // Every heartbeat names the product chart (the service records the install's shape).
      expect(fleet.products.at(-1)).toBe("bundle");

      fleet.platformHeartbeat = true;
      await management.tick();
      expect(client.platformHeartbeat).toBe(true);
      await management.tick();
      expect(fleet.heartbeats.at(-1)?.platform?.upgrades).toBe("off");
    },
    TIMEOUT_MS,
  );
});

describe("opted out on the platform", () => {
  test(
    "no heartbeat at all, and the platform still hears the agent",
    async () => {
      fleet.platformHeartbeat = true;
      const { kube } = await cluster();
      const { fake, statusUrl } = platform();
      const { management, logs } = managed(kube, statusUrl);
      fake.status.management.optedOut = true;
      const before = fleet.heartbeats.length;
      await management.tick();
      await management.tick();
      expect(fleet.heartbeats.length).toBe(before);
      expect(fake.reports.at(-1)?.optedOut).toBe(true);
      expect(
        logs.filter((entry) => entry.message.includes("opted this install out"))
          .length,
      ).toBe(1);
    },
    TIMEOUT_MS,
  );
});

/** The Intelligence upgrade manifest as the Intelligence release publishes it. */
async function intelligenceRelease(
  version: string,
  options: {
    from: string[];
    migration: string;
    fromMigrations: string[];
    chart: string;
  },
): Promise<DesiredState> {
  const releaseManifest = JSON.stringify({
    schemaVersion: 1,
    product: "intelligence",
    version,
    compatibility: {
      database: {
        from: options.fromMigrations,
        to: options.migration,
        rollbackCompatible: false,
      },
    },
    upgrade: {
      fromVersions: options.from,
      requiresDowntime: false,
      recovery: "restore-backup",
    },
    capabilities: ["projects.v2"],
  });
  return {
    version,
    releaseManifestSha256: await releaseManifestDigest(releaseManifest),
    releaseManifest,
    charts: {
      intelligence: {
        ref: "oci://registry.example.test/charts/intelligence",
        digest: `sha256:${options.chart.repeat(64)}`,
      },
    },
  };
}

describe("a standalone Intelligence", () => {
  test(
    "takes over the running release, then upgrades: backup, pin, Intelligence's word",
    async () => {
      fleet.platformHeartbeat = true;
      fleet.unsignedDesired = null;
      const { fake, statusUrl } = platform();
      let target: { version: string; migration: string } | null = null;
      const { api, kube, order } = await cluster({
        onRelease: () => {
          if (target) {
            fake.status.version = target.version;
            fake.status.lastAppliedMigration = target.migration;
          }
        },
      });
      const { management, logs } = managed(kube, statusUrl, "intelligence");

      // 1. The running Intelligence is 0.17.0: taken over without a backup.
      fleet.desired = await intelligenceRelease("0.17.0", {
        from: [],
        migration: "0041_learning",
        fromMigrations: [],
        chart: "1",
      });
      target = { version: "0.17.0", migration: "0041_learning" };
      await management.tick();
      await management.settle();
      expect(fleet.products.at(-1)).toBe("intelligence");
      expect(stateOf(api).accepted?.version).toBe("0.17.0");
      expect(order).toEqual([`pin:sha256:${"1".repeat(64)}`]);

      // 2. 0.18.0 migrates the database: backup first, then the pin, then the check.
      fleet.desired = await intelligenceRelease("0.18.0", {
        from: ["0.17.0"],
        migration: "0042_platform_management",
        fromMigrations: ["0041_learning"],
        chart: "2",
      });
      target = { version: "0.18.0", migration: "0042_platform_management" };
      await management.tick();
      await management.settle();
      expect(order.slice(1)).toEqual([
        expect.stringMatching(/^job:backup-/),
        `pin:sha256:${"2".repeat(64)}`,
      ]);
      expect(stateOf(api).accepted?.version).toBe("0.18.0");
      const messages = logs.map((entry) => entry.message);
      expect(messages).toContain("backup started");
      expect(messages).toContain("backup done");
      expect(messages).toContain("pinned Intelligence");
      expect(messages).toContain("Intelligence promotion check passed");

      // The heartbeat is the platform's: no OpenBot, Intelligence as the product.
      await management.tick();
      const last = fleet.heartbeats.at(-1);
      expect(last?.openbot).toBeUndefined();
      expect(last?.platform?.version).toBe("0.18.0");
      expect(last?.lastAppliedMigration).toBe("0042_platform_management");
      expect(last?.products).toEqual([
        { product: "intelligence", version: "0.18.0", chartVersion: "0.17.0" },
      ]);
    },
    TIMEOUT_MS,
  );

  test(
    "a failed upgrade is recovery-required, and nothing is rolled back",
    async () => {
      fleet.platformHeartbeat = true;
      fleet.unsignedDesired = null;
      const { fake, statusUrl } = platform();
      const { api, kube, order } = await cluster();
      const { management, logs } = managed(kube, statusUrl, "intelligence");
      fleet.desired = await intelligenceRelease("0.17.0", {
        from: [],
        migration: "0041_learning",
        fromMigrations: [],
        chart: "1",
      });
      await management.tick();
      await management.settle();
      expect(stateOf(api).accepted?.version).toBe("0.17.0");

      // 0.18.0's migration fails under helm-controller.
      const failing = await cluster({ failRelease: true });
      const again = managed(failing.kube, statusUrl, "intelligence");
      failing.api.put({
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: "openbot-agent-state", namespace: "openbot-system" },
        data: {
          ...api.object("ConfigMap", "openbot-system", "openbot-agent-state")
            ?.data,
        },
      });
      fleet.desired = await intelligenceRelease("0.18.0", {
        from: ["0.17.0"],
        migration: "0042_platform_management",
        fromMigrations: ["0041_learning"],
        chart: "2",
      });
      await again.management.tick();
      await again.management.settle();
      const journal = JSON.parse(
        failing.api.object("ConfigMap", "openbot-system", "openbot-agent-state")
          ?.data?.["journal.json"] ?? "{}",
      );
      expect(journal.phase).toBe("recovery-required");
      expect(journal.error).toContain("Flux could not apply the release");
      expect(journal.recovery).toContain("No automatic rollback");
      // Backed up, pinned to 0.18.0, and never pinned back to 0.17.0.
      expect(failing.order).toEqual([
        expect.stringMatching(/^job:backup-/),
        `pin:sha256:${"2".repeat(64)}`,
      ]);
      expect(stateOf(failing.api).accepted?.version).toBe("0.17.0");
      expect(
        again.logs.some(
          (entry) =>
            entry.message === "recovery-required" &&
            String(entry.fields?.reason).includes("Flux could not apply"),
        ),
      ).toBe(true);
      // The next heartbeat says so, and nothing more is tried.
      await again.management.tick();
      expect(fleet.heartbeats.at(-1)?.upgrade.state).toBe("recovery-required");
      expect(order.length).toBe(1);
      void fake;
      void logs;
    },
    TIMEOUT_MS,
  );
});

describe("the managed agent beside a bundle turns platform mode on by itself", () => {
  test(
    "only once the bundle renders in platform mode, never before, and says so",
    async () => {
      fleet.platformHeartbeat = true;
      fleet.desired = null;
      fleet.unsignedDesired = undefined;
      const { api, kube } = await cluster();
      const { fake, statusUrl } = platform();
      fake.status.management.upgrades = "off";
      const server = (env: { name: string; value: string }[]) =>
        api.put({
          apiVersion: "apps/v1",
          kind: "Deployment",
          metadata: {
            name: "openbot-server",
            namespace: "openbot",
            labels: {
              "app.kubernetes.io/instance": "openbot",
              "app.kubernetes.io/component": "server",
            },
          },
          spec: {
            replicas: 1,
            template: { spec: { containers: [{ name: "server", env }] } },
          },
        });
      server([{ name: "OPENBOT_MANAGEMENT_ENABLED", value: "true" }]);
      const logs: { message: string }[] = [];
      const ready = agent(statusUrl, "bundle", "when-product-is-platform");
      const management = new ManagementAgent(
        ready,
        kube,
        new ManagementClient(url, ready.credentials),
        (message) => logs.push({ message }),
      );
      await management.tick();
      await management.tick();
      // The bundle before the platform: no switch read, so not off; nothing reported to Intelligence.
      expect(fleet.heartbeats.at(-1)?.upgrades).toBe("on");
      expect(fleet.heartbeats.at(-1)?.platform).toBeUndefined();
      expect(fake.reports).toEqual([]);
      expect(helmRelease(api)?.spec.suspend).not.toBe(false);

      // The bundle now renders in platform mode.
      server([
        { name: "OPENBOT_MANAGEMENT_ENABLED", value: "true" },
        { name: "OPENBOT_MANAGEMENT_AGENT", value: "platform" },
      ]);
      await management.tick();
      expect(fleet.heartbeats.at(-1)?.upgrades).toBe("off");
      expect(fake.reports.length).toBeGreaterThan(0);
      expect(logs.map((entry) => entry.message)).toEqual(
        expect.arrayContaining([
          "platform mode waits: the product release does not render in platform mode yet",
          "platform mode on: the product release renders in platform mode",
        ]),
      );
      // Said once each, not every minute.
      expect(
        logs.filter((entry) => entry.message.startsWith("platform mode waits")),
      ).toHaveLength(1);
    },
    TIMEOUT_MS,
  );
});
