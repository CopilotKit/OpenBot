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
import { readFileSync, rmSync, writeFileSync } from "node:fs";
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
  backupKind: "command" | "rds-snapshot" = "command",
  set = false,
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
    backup: { kind: backupKind, timeoutSeconds: 900 },
    stateConfigMap: "openbot-agent-state",
    ...(set
      ? {
          set: {
            products: [
              {
                name: "openbot",
                releaseName: "openbot",
                namespace: "openbot",
                helmRelease: "openbot-member",
                ociRepository: "openbot-member",
                pinsConfigMap: "openbot-member-pins",
                valuesConfigMap: "openbot-agent-openbot-values",
                valuesFrom: [
                  {
                    kind: "Secret",
                    name: "openbot-openbot-values",
                    valuesKey: "values.yaml",
                  },
                ],
              },
            ],
          },
        }
      : {}),
    supportBundle: { pvc: "openbot-support-bundles" },
  }) as ReadyAgent["config"];
  return {
    config,
    credentials: { cert: pki.client.cert, key: pki.client.key, ca: pki.ca },
    jobs: {
      backup:
        "apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: backup-__OPERATION__\n  namespace: openbot-system\nspec: {}\n",
      supportBundle: "kind: Job\n",
      ...(backupTargetEndpoint
        ? {
            backupTarget:
              "apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: backup-target-__OPERATION__\n  namespace: openbot-system\nspec: {}\n",
          }
        : {}),
    },
  };
}

/** What the cloud says the backup target (backup.rdsSnapshot.instance) answers on; null: no Job. */
let backupTargetEndpoint: string | null = null;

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
      // The backup-target Job writes what the cloud describes to its termination message.
      if (
        object.metadata.name.startsWith("backup-target-") &&
        backupTargetEndpoint
      )
        api.put({
          apiVersion: "v1",
          kind: "Pod",
          metadata: {
            name: `${object.metadata.name}-pod`,
            namespace: "openbot-system",
            labels: { "batch.kubernetes.io/job-name": object.metadata.name },
          },
          status: {
            containerStatuses: [
              {
                name: "describe",
                state: {
                  terminated: {
                    message: JSON.stringify({
                      kind: "rds-snapshot",
                      describe: {
                        id: "intelligence-db",
                        endpoint: backupTargetEndpoint,
                      },
                    }),
                  },
                },
              },
            ],
          },
        });
    }
    if (
      object.kind === "HelmRelease" &&
      request.verb === "patch" &&
      (request.body as { spec?: { suspend?: boolean } })?.spec?.suspend ===
        true &&
      object.metadata.name !== "product"
    )
      order.push(`hold:${object.metadata.name}`);
    if (object.kind === "OCIRepository" && request.verb === "patch") {
      // A pin: the patch itself names a digest (bringing the settings back does not).
      const digest = (request.body as { spec?: { ref?: { digest?: string } } })
        ?.spec?.ref?.digest;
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
      api.object("OCIRepository", "openbot-system", object.metadata.name)
        ?.spec as {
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
  backupKind: "command" | "rds-snapshot" = "command",
) {
  const logs: { message: string; fields?: Record<string, unknown> }[] = [];
  const ready = agent(statusUrl, chart, undefined, backupKind);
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
      // The platform's settings page shows where the agent is moving the install.
      expect(fake.reports.at(-1)?.targetVersion).toBe("0.18.0");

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

      // The bundle now renders in platform mode, but its Intelligence does not serve the platform
      // yet (one from before it): still not platform mode, so the switch is not read as off.
      server([
        { name: "OPENBOT_MANAGEMENT_ENABLED", value: "true" },
        { name: "OPENBOT_MANAGEMENT_AGENT", value: "platform" },
      ]);
      fake.down = true;
      await management.tick();
      await management.tick();
      expect(fleet.heartbeats.at(-1)?.upgrades).toBe("on");
      expect(fleet.heartbeats.at(-1)?.platform).toBeUndefined();
      // Then the platform answers: platform mode, and its switch applies.
      fake.down = false;
      await management.tick();
      expect(fleet.heartbeats.at(-1)?.upgrades).toBe("off");
      expect(fake.reports.length).toBeGreaterThan(0);
      expect(logs.map((entry) => entry.message)).toEqual(
        expect.arrayContaining([
          "platform mode waits: the product release does not render in platform mode yet",
          "platform mode waits: the product release renders in platform mode, but the platform does not answer yet",
          "platform mode on: the product release renders in platform mode, and the platform answers",
        ]),
      );
      // Each said once, not every minute.
      expect(
        logs.filter((entry) => entry.message.startsWith("platform mode waits")),
      ).toHaveLength(2);
    },
    TIMEOUT_MS,
  );
});

describe("Intelligence's backup target", () => {
  async function migrating(
    database: PlatformStatus["database"] | undefined,
    endpoint: string | null = null,
  ) {
    fleet.platformHeartbeat = true;
    fleet.unsignedDesired = null;
    backupTargetEndpoint = endpoint;
    const { fake, statusUrl } = platform();
    if (database) fake.status.database = database;
    const { api, kube, order } = await cluster({
      onRelease: () => {
        fake.status.version = "0.18.0";
        fake.status.lastAppliedMigration = "0042_platform_management";
      },
    });
    // 0.17.0 accepted already, so 0.18.0 migrates and needs a backup.
    api.put({
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "openbot-agent-state", namespace: "openbot-system" },
      data: {
        "state.json": JSON.stringify({
          accepted: {
            version: "0.17.0",
            manifest: (
              await intelligenceRelease("0.17.0", {
                from: [],
                migration: "0041_learning",
                fromMigrations: [],
                chart: "1",
              })
            ).releaseManifest,
            digest: `sha256:${"1".repeat(64)}`,
          },
          previous: null,
          paused: false,
          suspendedByAgent: false,
          rolledBackFrom: null,
          firstInstall: null,
          handledCommands: [],
        }),
      },
    });
    const { management, logs } = managed(
      kube,
      statusUrl,
      "intelligence",
      "rds-snapshot",
    );
    fleet.desired = await intelligenceRelease("0.18.0", {
      from: ["0.17.0"],
      migration: "0042_platform_management",
      fromMigrations: ["0041_learning"],
      chart: "2",
    });
    await management.tick();
    await management.settle();
    const journal = JSON.parse(
      api.object("ConfigMap", "openbot-system", "openbot-agent-state")?.data?.[
        "journal.json"
      ] ?? "{}",
    );
    backupTargetEndpoint = null;
    return { journal, order, logs, api, fake };
  }

  test(
    "an Intelligence that does not report its database is not backed up or upgraded",
    async () => {
      const { journal, order, logs } = await migrating(undefined);
      expect(journal.phase).toBe("recovery-required");
      expect(journal.error).toContain(
        "Intelligence (0.17.0) does not report its database",
      );
      expect(journal.recovery).toContain("Nothing was changed");
      // No backup Job, no pin.
      expect(order).toEqual([]);
      expect(logs.some((entry) => entry.message === "recovery-required")).toBe(
        true,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "one that does is checked against the cloud's description of the backup target",
    async () => {
      const { journal, order } = await migrating({
        host: "intelligence-db.example.internal",
        instanceConnectionName: null,
      });
      // This agent's chart gives it no backup-target Job: the check is reached and refuses, again
      // before anything is touched.
      expect(journal.phase).toBe("recovery-required");
      expect(journal.error).toContain("no backup-target Job");
      expect(order).toEqual([]);
    },
    TIMEOUT_MS,
  );

  test(
    "Intelligence's reported database is the backup target: backed up, then upgraded",
    async () => {
      const host = "intelligence-db.abc123.us-east-2.rds.amazonaws.com";
      const { journal, order, logs, api } = await migrating(
        { host, instanceConnectionName: null },
        host,
      );
      expect(journal.phase).toBe("accepted");
      expect(order).toEqual([
        expect.stringMatching(/^job:backup-target-/),
        expect.stringMatching(/^job:backup-\d/),
        `pin:sha256:${"2".repeat(64)}`,
      ]);
      expect(stateOf(api).accepted.version).toBe("0.18.0");
      expect(
        logs.some(
          (entry) =>
            entry.message === "backup target confirmed" &&
            entry.fields?.product === "intelligence",
        ),
      ).toBe(true);
    },
    TIMEOUT_MS,
  );

  test(
    "a backup target that is not Intelligence's database is refused before anything is touched",
    async () => {
      const { journal, order } = await migrating(
        {
          host: "intelligence-db.abc123.us-east-2.rds.amazonaws.com",
          instanceConnectionName: null,
        },
        "old-intelligence-db.abc123.us-east-2.rds.amazonaws.com",
      );
      expect(journal.phase).toBe("recovery-required");
      // Neither name resolves here, so the agent cannot match them: refused, never passed.
      expect(journal.error).toContain("cannot be confirmed as its database");
      expect(journal.recovery).toContain("Nothing was changed");
      expect(order).toEqual([expect.stringMatching(/^job:backup-target-/)]);
    },
    TIMEOUT_MS,
  );
});

describe("a set: Intelligence and OpenBot, two releases, moved together", () => {
  const PUBLISHED = readFileSync(
    join(
      import.meta.dir,
      "../../shared/fixtures/releases/published-v1.1.0.json",
    ),
    "utf8",
  );
  function openbotManifest(version: string, migration: string) {
    const manifest = JSON.parse(PUBLISHED);
    manifest.version = version;
    manifest.compatibility.database.to = migration;
    return JSON.stringify(manifest);
  }

  async function setUp(failIntelligence: boolean) {
    fleet.platformHeartbeat = true;
    fleet.unsignedDesired = null;
    const { fake, statusUrl } = platform();
    let target: { version: string; migration: string } | null = null;
    const { api, kube, order } = await cluster({
      onRelease: () => {
        if (target && !failIntelligence) {
          fake.status.version = target.version;
          fake.status.lastAppliedMigration = target.migration;
        }
      },
    });
    const old = await intelligenceRelease("0.17.0", {
      from: [],
      migration: "0041_learning",
      fromMigrations: [],
      chart: "1",
    });
    const openbotOld = openbotManifest("1.1.0", "0200_old");
    // OpenBot runs, installed by the set before: its Flux objects at the old chart, not suspended.
    api.put({
      apiVersion: "source.toolkit.fluxcd.io/v1",
      kind: "OCIRepository",
      metadata: { name: "openbot-member", namespace: "openbot-system" },
      spec: { ref: { digest: `sha256:${"a".repeat(64)}` }, suspend: false },
    });
    api.put({
      apiVersion: "helm.toolkit.fluxcd.io/v2",
      kind: "HelmRelease",
      metadata: { name: "openbot-member", namespace: "openbot-system" },
      spec: { suspend: false },
    });
    api.put({
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "openbot-agent-state", namespace: "openbot-system" },
      data: {
        "state.json": JSON.stringify({
          accepted: {
            version: "0.17.0",
            manifest: old.releaseManifest,
            digest: `sha256:${"1".repeat(64)}`,
          },
          previous: null,
          paused: false,
          suspendedByAgent: false,
          rolledBackFrom: null,
          firstInstall: null,
          setAccepted: {
            openbot: {
              version: "1.1.0",
              manifest: openbotOld,
              digest: `sha256:${"a".repeat(64)}`,
            },
          },
          handledCommands: [],
        }),
      },
    });
    const logs: { message: string; fields?: Record<string, unknown> }[] = [];
    const ready = agent(statusUrl, "intelligence", undefined, "command", true);
    const management = new ManagementAgent(
      ready,
      kube,
      new ManagementClient(url, ready.credentials),
      (message, fields) => logs.push({ message, fields }),
    );
    management.intelligencePollMs = 20;
    const next = await intelligenceRelease("0.18.0", {
      from: ["0.17.0"],
      migration: "0042_platform_management",
      fromMigrations: ["0041_learning"],
      chart: "2",
    });
    const openbotNext = openbotManifest("1.2.0", "0201_new");
    fleet.desired = {
      ...next,
      members: [
        {
          product: "openbot",
          name: "openbot",
          version: "1.2.0",
          releaseManifestSha256: await releaseManifestDigest(openbotNext),
          releaseManifest: openbotNext,
          chart: {
            ref: "oci://registry.example.test/charts/openbot",
            digest: `sha256:${"b".repeat(64)}`,
          },
        },
      ],
    };
    target = { version: "0.18.0", migration: "0042_platform_management" };
    if (failIntelligence) management.intelligencePollMs = 20;
    return { api, management, order, logs, fake };
  }

  test(
    "one backup, OpenBot held, Intelligence first and waited for, then OpenBot released",
    async () => {
      const { api, management, order, logs } = await setUp(false);
      await management.tick();
      await management.settle();
      expect(fleet.products.at(-1)).toBe("set");
      expect(order).toEqual([
        expect.stringMatching(/^job:backup-/),
        "hold:openbot-member",
        `pin:sha256:${"2".repeat(64)}`,
        `pin:sha256:${"b".repeat(64)}`,
      ]);
      const state = stateOf(api);
      expect(state.accepted.version).toBe("0.18.0");
      expect(state.setAccepted.openbot.version).toBe("1.2.0");
      // The next heartbeat reports OpenBot as it runs, for the service's N/N-1 check.
      await management.tick();
      expect(fleet.heartbeats.at(-1)?.products).toEqual([
        expect.objectContaining({ product: "intelligence", version: "0.18.0" }),
        { product: "openbot", version: "1.2.0", chartVersion: "unknown" },
      ]);
      // OpenBot's release reads the person's values for it first (its database, its Intelligence:
      // without them Flux's upgrade of it renders nothing it can run), then its own product
      // values, then its pins, which carry its image.
      expect(
        api.object("HelmRelease", "openbot-system", "openbot-member")?.spec
          .valuesFrom,
      ).toEqual([
        {
          kind: "Secret",
          name: "openbot-openbot-values",
          valuesKey: "values.yaml",
        },
        {
          kind: "ConfigMap",
          name: "openbot-agent-openbot-values",
          valuesKey: "values.yaml",
        },
        {
          kind: "ConfigMap",
          name: "openbot-member-pins",
          valuesKey: "values.yaml",
          optional: true,
        },
      ]);
      expect(
        api.object("ConfigMap", "openbot-system", "openbot-member-pins")
          ?.data?.["values.yaml"],
      ).toContain("ghcr.io/copilotkit/openbot");
      const messages = logs.map((entry) => entry.message);
      expect(messages).toEqual(
        expect.arrayContaining([
          "backup started",
          "pin held: product suspended at its old digest",
          "pinned Intelligence",
          "Intelligence promotion check passed",
          "pin released: product resumed at the set's digest",
          "set accepted",
        ]),
      );
    },
    TIMEOUT_MS,
  );

  test(
    "Intelligence never reports the target: recovery-required, OpenBot still held at its old chart",
    async () => {
      const { api, management, order } = await setUp(true);
      const waiting = management.waitForIntelligence.bind(management);
      // Intelligence's wait, cut short for the test: it never reaches the target.
      management.waitForIntelligence = (manifest) => waiting(manifest, 1);
      await management.tick();
      await management.settle();
      const journal = JSON.parse(
        api.object("ConfigMap", "openbot-system", "openbot-agent-state")
          ?.data?.["journal.json"] ?? "{}",
      );
      expect(journal.phase).toBe("recovery-required");
      expect(journal.error).toContain("intelligence:");
      expect(journal.warnings.at(-1)).toContain("held openbot");
      expect(order).not.toContain(`pin:sha256:${"b".repeat(64)}`);
      expect(
        api.object("HelmRelease", "openbot-system", "openbot-member")?.spec
          .suspend,
      ).toBe(true);
      expect(stateOf(api).setAccepted.openbot.version).toBe("1.1.0");
    },
    TIMEOUT_MS,
  );
});
