/**
 * What the agent is told by the `openbot-agent` chart: a JSON file rendered from the chart's values
 * and mounted from a ConfigMap, the install's client certificate mounted from the customer's
 * Secret (or, with `enrollment`, read from the agent's own Secret once it has enrolled: enroll.ts),
 * and its own namespace from the downward API.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  CLOUDS,
  CommandKey,
  HEARTBEAT_INTERVAL_SECONDS,
  MaintenanceWindow,
} from "../../shared/management-contract";

const name = z
  .string()
  .regex(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/)
  .max(63);

/** Self-serve enrollment (enroll.ts): how an agent with no certificate yet gets one. */
export const EnrollmentConfig = z.strictObject({
  /** OpenBot's internal status port, where the agent collects the enrollment token. */
  serverUrl: z.url({ protocol: /^https?$/ }),
  /** CopilotKit's enrollment API. */
  url: z.url({ protocol: /^https?$/ }),
  /** The agent's own Secret in its namespace: tls.crt and tls.key once enrolled. */
  credentialsSecret: name,
  /** The projected service account token the agent proves itself to OpenBot with. */
  tokenFile: z.string().startsWith("/"),
  /** PEM of a private CA the services' own certificates are checked against. Only for a test
   * management service; null trusts the public authorities. */
  trustCa: z.string().includes("-----BEGIN CERTIFICATE-----").nullable(),
});
export type EnrollmentConfig = z.infer<typeof EnrollmentConfig>;

export const AgentConfig = z
  .strictObject({
    /** The agent authenticates with a client certificate; over http:// none is presented. */
    managementUrl: z.url({ protocol: /^https$/ }),
    /**
     * Whether the agent runs the product's upgrades, with Flux beside it (the `openbot-agent` release).
     * false: the agent the product chart installs by default, connected and reporting, running restart
     * and support-bundle commands, with no Flux and no upgrades, until a person sets upgrades up.
     * Absent: true, as every agent before this setting ran.
     */
    managedUpgrades: z.boolean().optional(),
    /** null only with `enrollment`: the id then comes from the certificate the agent enrolls for. */
    installId: z.uuid().nullable(),
    /** Absent or null: the certificate is mounted from the customer's Secret, as before enrollment. */
    enrollment: EnrollmentConfig.nullable().optional(),
    cloud: z.enum(CLOUDS),
    /**
     * Base64 of the raw 32-byte Ed25519 key the management service signs commands with: trusted as
     * a set of one, under its own id. Absent when `commandPublicKeys` names the keys.
     */
    commandPublicKey: z.base64().optional(),
    /**
     * The command keys the agent trusts, each with its id (`commandKeyId`). With `commandPublicKey`,
     * both are trusted. Keys the service stages in a signed desired state are added to these, and
     * ids it revokes are removed from them, in the agent's state (command-keys.ts).
     */
    commandPublicKeys: z.array(CommandKey).min(1).max(8).optional(),
    /**
     * Whether a command or desired state that names no signing key (from a service before key ids)
     * is accepted when a trusted key verifies it. Absent: true, as every agent before key ids
     * accepted them. Set false once the service names its key in all it signs.
     */
    acceptUnkeyedSignatures: z.boolean().optional(),
    /** The customer's own weekly window. Upgrades run only inside it and inside the service's. */
    window: MaintenanceWindow.nullable(),
    agentNamespace: name,
    /** Seconds between heartbeats, before jitter. Absent: HEARTBEAT_INTERVAL_SECONDS (60). A test
     * cluster sets a few seconds so each step it waits on comes round sooner. */
    heartbeatIntervalSeconds: z.number().int().min(1).max(3600).optional(),
    product: z.strictObject({
      chart: z.enum(["bundle", "openbot"]),
      releaseName: name,
      namespace: name,
      helmRelease: name,
      ociRepository: name,
      pinsConfigMap: name,
      /** Where Flux pulls the product's chart from: the OCIRepository the agent creates. */
      source: z.strictObject({
        url: z.string().regex(/^oci:\/\/\S+$/),
        /** The first pin. null waits, suspended, for the management service to name a version. */
        digest: z
          .string()
          .regex(/^sha256:[0-9a-f]{64}$/)
          .nullable(),
        insecure: z.boolean(),
        pullSecret: name.nullable(),
        /**
         * How Flux signs in to the registry: `aws`, `azure` or `gcp` with source-controller's own
         * workload identity, for a mirror in the cloud's registry (ECR, ACR, Artifact Registry),
         * whose short-lived tokens a pull secret can't hold. Absent: `pullSecret`, or none.
         */
        provider: z.enum(["aws", "azure", "gcp"]).optional(),
        verify: z
          .strictObject({
            provider: z.enum(["cosign", "notation"]),
            secretRef: name,
          })
          .nullable(),
      }),
      /** How Flux installs it: the HelmRelease the agent creates. */
      release: z.strictObject({
        serviceAccountName: name,
        timeout: z.string().regex(/^([0-9]+(\.[0-9]+)?(ms|s|m|h))+$/),
        valuesFrom: z.array(
          z.strictObject({
            kind: z.enum(["Secret", "ConfigMap"]),
            name,
            valuesKey: z.string().optional(),
            targetPath: z.string().optional(),
            optional: z.boolean().optional(),
          }),
        ),
      }),
    }),
    backup: z.strictObject({
      kind: z.enum([
        "rds-snapshot",
        "aurora-snapshot",
        "azure-pg-backup",
        "cloudsql-backup",
        "alloydb-backup",
        "command",
        // No backup chosen yet: every upgrade that migrates the database is refused before
        // anything is touched, until a person sets one (backup-target.ts).
        "none",
      ]),
      timeoutSeconds: z.number().int().min(60).max(86_400),
    }),
    stateConfigMap: name,
    supportBundle: z.strictObject({ pvc: name }),
  })
  .refine((config) => config.installId !== null || config.enrollment, {
    message: "installId is required unless enrollment is set",
    path: ["installId"],
  })
  .refine(
    (config) =>
      config.commandPublicKey !== undefined ||
      config.commandPublicKeys !== undefined,
    {
      message: "commandPublicKey or commandPublicKeys is required",
      path: ["commandPublicKey"],
    },
  );
export type AgentConfig = z.infer<typeof AgentConfig>;

/**
 * How the agent moves its own release to the release's agent chart (self-upgrade.ts): the chart's
 * `self-upgrade.json`, beside config.json rather than in it, so an older agent image given a newer
 * chart still reads its strict config. Absent (a chart from before it, `selfUpgrade.enabled=false`,
 * or no upgrades set up): the agent stays on its chart until a person upgrades it.
 */
export const SelfUpgradeConfig = z.strictObject({
  /** The agent's own Helm release, in the agent's namespace. */
  releaseName: z
    .string()
    .regex(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/)
    .max(53),
  /** The chart version this agent's release runs, as Chart.yaml says it. */
  chartVersion: z
    .string()
    .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/),
  /** Where Flux pulls the agent chart from (no tag): the product's registry, by default. */
  url: z.string().regex(/^oci:\/\/\S+$/),
  /** The OCIRepository the agent has Flux pull and verify the agent chart with. */
  ociRepository: name,
  /** How long the upgrade Job's `helm upgrade` may take, rollback included. */
  timeoutSeconds: z.number().int().min(60).max(7200),
});
export type SelfUpgradeConfig = z.infer<typeof SelfUpgradeConfig>;

/**
 * How the agent reports for an install on a trial licence (usage.ts): the chart's `usage.json`,
 * beside config.json for the same reason `self-upgrade.json` is. The chart writes it only where it
 * runs no metrics collector beside the agent, so nothing is ever sent twice. Absent: the agent sends
 * its heartbeat alone, whatever the licence.
 */
export const UsageConfig = z.object({
  /** The server container's port, by name, that its internal status listener is on. */
  serverPort: z.string().min(1).max(63),
});
export type UsageConfig = z.infer<typeof UsageConfig>;

/** Whether the agent runs upgrades (see `managedUpgrades`). */
export const upgradesOn = (config: Pick<AgentConfig, "managedUpgrades">) =>
  config.managedUpgrades !== false;

export interface Credentials {
  cert: string;
  key: string;
  ca?: string;
}

export interface Agent {
  config: AgentConfig;
  /** null until an agent with `enrollment` has enrolled (enroll.ts `enrolledAgent`). */
  credentials: Credentials | null;
  /** Complete Job manifests with `__OPERATION__` where the operation's id goes. `backupTarget`
   * asks the cloud where the configured backup target answers (backup-target.ts); a chart from
   * before the backup target guard has none, and every cloud-kind backup is then refused. */
  jobs: { backup: string; backupTarget?: string; supportBundle: string };
  /** The agent's own upgrade, when its chart sets it up: what it needs and the Job that runs it,
   * with `__OPERATION__` and `__CHART__` (the verified chart archive's address) to fill in. */
  selfUpgrade?: { config: SelfUpgradeConfig; job: string };
  /** How to report for a trial licence, where this agent is the one that does. */
  usage?: UsageConfig;
}

/** The agent once it has its install id and certificate: what the heartbeat loop runs with. */
export type ReadyAgent = Omit<Agent, "config" | "credentials"> & {
  config: AgentConfig & { installId: string };
  credentials: Credentials;
};

/** How long the agent waits between heartbeats, before jitter. */
export function heartbeatIntervalMs(config: AgentConfig) {
  return (config.heartbeatIntervalSeconds ?? HEARTBEAT_INTERVAL_SECONDS) * 1000;
}

export const CONFIG_DIRECTORY = "/etc/openbot-agent";
export const TLS_DIRECTORY = "/var/run/openbot-agent/tls";

function optional(path: string) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

export function loadAgent(
  configDirectory = process.env.OPENBOT_AGENT_CONFIG ?? CONFIG_DIRECTORY,
  tlsDirectory = process.env.OPENBOT_AGENT_TLS ?? TLS_DIRECTORY,
): Agent {
  const raw = JSON.parse(
    readFileSync(join(configDirectory, "config.json"), "utf8"),
  ) as Record<string, unknown>;
  if (process.env.AGENT_NAMESPACE)
    raw.agentNamespace = process.env.AGENT_NAMESPACE;
  const config = AgentConfig.parse(raw);
  const selfUpgradeFile = optional(join(configDirectory, "self-upgrade.json"));
  const selfUpgradeJob = optional(
    join(configDirectory, "agent-upgrade-job.yaml"),
  );
  const usageFile = optional(join(configDirectory, "usage.json"));
  return {
    config,
    ...(usageFile ? { usage: UsageConfig.parse(JSON.parse(usageFile)) } : {}),
    ...(selfUpgradeFile && selfUpgradeJob && upgradesOn(config)
      ? {
          selfUpgrade: {
            config: SelfUpgradeConfig.parse(JSON.parse(selfUpgradeFile)),
            job: selfUpgradeJob,
          },
        }
      : {}),
    // With enrollment the certificate is in the agent's own Secret, read through the API.
    credentials: config.enrollment
      ? null
      : {
          cert: readFileSync(join(tlsDirectory, "tls.crt"), "utf8"),
          key: readFileSync(join(tlsDirectory, "tls.key"), "utf8"),
          ca: optional(join(tlsDirectory, "ca.crt")),
        },
    jobs: {
      backup: readFileSync(join(configDirectory, "backup-job.yaml"), "utf8"),
      backupTarget: optional(join(configDirectory, "backup-target-job.yaml")),
      supportBundle: readFileSync(
        join(configDirectory, "support-bundle-job.yaml"),
        "utf8",
      ),
    },
  };
}
