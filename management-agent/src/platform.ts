/**
 * PLATFORM MODE (design "Intelligence platform: managed updates for the whole install", 2.4 and 3).
 *
 * Intelligence is the platform and owns management: the update switch, the opt-out, the install id
 * and the audit trail live in its database. The agent reads them from Intelligence's internal status
 * port (`GET /platform/status`) and reports back on every heartbeat (`POST /platform/agent-report`),
 * proving who it is with its projected service account token, as it does to collect its enrolment
 * token.
 *
 * When the platform cannot be read (Intelligence down, or in a failed upgrade) the agent uses the
 * value it last read, kept with its time in the state ConfigMap (`platform.json`). With none kept the
 * switch reads as `off`. A kept `on` lets upgrades go on while Intelligence is unhealthy, so a release
 * that fixes it can still install; a kept `off` is never overridden from outside the cluster.
 *
 * Nothing secret is logged: not the projected token.
 */
import { readFileSync } from "node:fs";
import {
  PLATFORM_AGENT_REPORT_PATH,
  PLATFORM_STATUS_PATH,
  type PlatformAgentReport,
  PlatformStatus,
} from "../../shared/management-contract";
import type { AgentConfig } from "./config";
import type { PlatformCache, StateStore } from "./state";

type Log = (message: string, fields?: Record<string, unknown>) => void;

/** How the switch was read this heartbeat. */
export type PlatformReading = {
  /** The live status, or null when the platform did not answer. */
  status: PlatformStatus | null;
  /** `on`, `off`, or null when the platform has no first value yet (no agent report seen). */
  upgrades: "on" | "off" | null;
  optedOut: boolean;
  /** Where the values came from: the platform now, the kept copy, or the fail-closed default. */
  source: "live" | "cached" | "default";
  /** What the agent holds as applied, for its report. */
  applied: PlatformCache | null;
};

const TIMEOUT_MS = 5_000;
const MAX_BODY_BYTES = 64 * 1024;

export class PlatformLink {
  /** Per kind, the last line logged, so a change is logged once rather than every minute. */
  private last = new Map<"read" | "report", string>();

  constructor(
    private readonly platform: NonNullable<AgentConfig["platform"]>,
    private readonly store: Pick<StateStore, "readPlatform" | "savePlatform">,
    private readonly log: Log,
    private readonly clock: () => Date = () => new Date(),
    private readonly token: () => string = () =>
      readFileSync(platform.tokenFile, "utf8").trim(),
  ) {}

  private url(path: string) {
    return new URL(path, this.platform.statusUrl).toString();
  }

  /** Intelligence's status, or null (logged on change) when it does not answer as the contract says. */
  async status(): Promise<PlatformStatus | null> {
    try {
      const response = await fetch(this.url(PLATFORM_STATUS_PATH), {
        headers: { authorization: `Bearer ${this.token()}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        this.changed("read", "platform status unreadable", {
          status: response.status,
        });
        return null;
      }
      const text = await response.text();
      if (text.length > MAX_BODY_BYTES) {
        this.changed("read", "platform status unreadable", {
          reason: "too large",
        });
        return null;
      }
      const parsed = PlatformStatus.safeParse(JSON.parse(text));
      if (!parsed.success) {
        this.changed("read", "platform status unreadable", {
          reason: "does not match the contract",
        });
        return null;
      }
      return parsed.data;
    } catch (error) {
      this.changed("read", "platform status unreadable", {
        error: String(error),
      });
      return null;
    }
  }

  /**
   * The switch and the opt-out for this heartbeat: live when Intelligence answers (and kept, when it
   * changed), else the kept copy, else off. Logged when the source or a value changes.
   */
  async read(): Promise<PlatformReading> {
    const status = await this.status();
    const kept = await this.store.readPlatform().catch(() => null);
    if (status) {
      const applied: PlatformCache = {
        upgrades: status.management.upgrades,
        optedOut: status.management.optedOut,
        revision: status.management.revision,
        databaseIdentity: status.databaseIdentity,
        installId: status.management.installId,
        changedBy: status.management.changedBy,
        changedAt: status.management.changedAt,
        readAt: this.clock().toISOString(),
      };
      // Kept only when what the agent applies changed: an unchanged status writes nothing.
      if (
        !kept ||
        kept.upgrades !== applied.upgrades ||
        kept.optedOut !== applied.optedOut ||
        kept.revision !== applied.revision ||
        kept.databaseIdentity !== applied.databaseIdentity ||
        kept.installId !== applied.installId
      ) {
        await this.store.savePlatform(applied);
        this.log("platform switch applied", {
          upgrades: applied.upgrades,
          optedOut: applied.optedOut,
          revision: applied.revision,
          databaseIdentity: applied.databaseIdentity,
          changedBy: applied.changedBy,
        });
      }
      this.changed("read", "platform read", { source: "live" });
      return {
        status,
        upgrades: applied.upgrades,
        optedOut: applied.optedOut,
        source: "live",
        applied,
      };
    }
    if (kept) {
      this.changed("read", "platform unreachable: using the switch last read", {
        upgrades: kept.upgrades,
        optedOut: kept.optedOut,
        readAt: kept.readAt,
      });
      return {
        status: null,
        upgrades: kept.upgrades,
        optedOut: kept.optedOut,
        source: "cached",
        applied: kept,
      };
    }
    this.changed(
      "read",
      "platform unreachable and never read: the switch reads as off",
      {},
    );
    return {
      status: null,
      upgrades: "off",
      optedOut: false,
      source: "default",
      applied: null,
    };
  }

  /** The agent's report to the platform. A failure is logged (on change) and never stops the agent. */
  async report(report: PlatformAgentReport) {
    try {
      const response = await fetch(this.url(PLATFORM_AGENT_REPORT_PATH), {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.token()}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(report),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        this.changed("report", "platform report refused", {
          status: response.status,
        });
        return false;
      }
      this.changed("report", "platform report delivered", {
        level: report.level,
        optedOut: report.optedOut,
        certificate: report.certificate,
        upgrades: report.upgrades,
        revision: report.revision,
      });
      return true;
    } catch (error) {
      this.changed("report", "platform report not delivered", {
        error: String(error),
      });
      return false;
    }
  }

  /** Logs `message` when it, or its fields, differ from the last line this link logged. */
  private changed(
    kind: "read" | "report",
    message: string,
    fields: Record<string, unknown>,
  ) {
    const key = JSON.stringify([message, fields]);
    if (key === this.last.get(kind)) return;
    this.last.set(kind, key);
    this.log(message, fields);
  }
}

/**
 * Whether the agent's heartbeat to CopilotKit's service was refused for its certificate: the service
 * answered 401 or 403, or the TLS handshake failed on the client certificate. Shown to the platform,
 * never an opt-out by itself (design 3.3, R2).
 */
export function certificateRefused(error: unknown) {
  const text = String(error);
  return (
    /answered (401|403)\b/.test(text) ||
    /certificate (revoked|expired|unknown)|bad certificate|alert certificate/i.test(
      text,
    )
  );
}

/** The env var the `openbot` chart renders on the server only in platform mode. */
export const PLATFORM_MODE_ENV = "OPENBOT_MANAGEMENT_AGENT";

interface ProductDeployment {
  metadata: { name: string; labels?: Record<string, string> };
  spec?: {
    template?: {
      spec?: {
        containers?: {
          name: string;
          env?: { name: string; value?: string }[];
        }[];
      };
    };
  };
}

/**
 * Whether the product release renders in platform mode: one of its own Deployments (the release's
 * `app.kubernetes.io/instance`) carries OPENBOT_MANAGEMENT_AGENT=platform, which the `openbot` chart
 * renders only when `global.platformManagement.enabled` is true. Read from the Deployments the agent
 * already lists: no Secret, no Helm release record.
 */
export function productIsPlatform(
  deployments: ProductDeployment[],
  releaseName: string,
) {
  return deployments.some(
    (deployment) =>
      deployment.metadata.labels?.["app.kubernetes.io/instance"] ===
        releaseName &&
      (deployment.spec?.template?.spec?.containers ?? []).some((container) =>
        (container.env ?? []).some(
          (variable) =>
            variable.name === PLATFORM_MODE_ENV &&
            variable.value === "platform",
        ),
      ),
  );
}
