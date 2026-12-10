/**
 * The OpenBot management agent: installed only when an install's owner chooses management, it
 * sends a heartbeat every minute (configurable), moves the product to the version CopilotKit's management service
 * asks for (by pinning Flux to that release's exact chart digest, inside the maintenance window,
 * only along the release policy's upgrade paths, with a verified backup first whenever the
 * database changes), and runs the few signed commands it knows.
 *
 * What it moves to comes only from the reply's signed desired state (readDesiredState): signed with
 * the command key, for this install, not expired, not replayed. The reply's unsigned desired, window
 * and paused fields are never read. It never moves to a release older than the one it accepted: going
 * back is the signed rollback command, to the release it accepted before.
 *
 * It never rolls back by itself. A promotion that stops after the database may have changed ends
 * in `recovery-required`, which blocks every further upgrade until a person clears it.
 */

import {
  type IntelligenceManifest,
  intelligenceIdentityMatches,
  intelligenceNeedsBackup,
  parseIntelligenceManifest,
  planIntelligenceUpgrade,
} from "../../shared/intelligence-manifest";
import {
  identityMatches,
  imageParts,
  needsFreshBackup,
  needsQuiescing,
  type PromotionJournal,
  promotionValues,
  type ReleaseIdentity,
  runPromotion,
  selectedImage,
  verifyDeployment,
} from "../../shared/kubernetes-promotion";
import {
  type AcceptedDesiredState,
  type Command,
  type CommandResult,
  type DesiredState,
  type HeldManifest,
  type MaintenanceWindow,
  type PlatformStatus,
  ROLLBACK_REFUSED_REASON,
  readCommands,
  readDesiredState,
  releaseManifestDigest,
  type SignedDesiredState,
  type UpgradeState,
} from "../../shared/management-contract";
import {
  parseReleaseManifest,
  planUpgrade,
  type ReleaseManifest,
} from "../../shared/release-manifest";
import { BackupTargetRefused, confirmBackupTarget } from "./backup-target";
import type { ManagementClient } from "./client";
import { AgentCluster } from "./cluster";
import { heartbeatIntervalMs, type ReadyAgent, upgradesOn } from "./config";
import {
  ChartRefused,
  Flux,
  type FluxView,
  type HelmRelease,
  pinnedOf,
  SIGNATURE_CHECK_SECONDS,
} from "./flux";
import { operationId, runJob } from "./jobs";
import {
  DEPLOYMENT,
  HELM_RELEASE,
  type Kind,
  type Kube,
  KubeApiError,
  POD,
  STATEFUL_SET,
} from "./kube";
import { internalStatusPins } from "./pins";
import {
  certificateRefused,
  PlatformLink,
  type PlatformReading,
  productIsPlatform,
} from "./platform";
import {
  type AgentJournal,
  agentUpgradeTarget,
  fillAgentUpgradeJob,
  isAgentJournal,
  jobVerdict,
} from "./self-upgrade";
import { runSetUpgrade, type SetJournal } from "./set-upgrade";
import {
  type AcceptedRelease,
  type AgentState,
  journalBlocks,
  StateStore,
} from "./state";
import {
  collectHeartbeat,
  internalIdentity,
  productTarget,
  readIdentity,
} from "./status";
import { upgradeAllowedNow } from "./window";

const PHASE_STATE: Record<PromotionJournal["phase"], UpgradeState> = {
  prepared: "backing-up",
  quiescing: "backing-up",
  "backing-up": "backing-up",
  promoting: "upgrading",
  verifying: "verifying",
  accepted: "idle",
  failed: "idle",
  "recovery-required": "recovery-required",
};
const PROMOTION_TIMEOUT_SECONDS = 900;
/** After a promotion that was undone (a failed backup, say), how long before the same release is
 * tried again, so the product is not quiesced every minute. */
export const RETRY_AFTER_FAILURE_MS = 30 * 60_000;
const WORKLOAD = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/;

/** What a person does to let the agent run upgrades, where the agent was installed without them. */
export const UPGRADES_NOT_SET_UP =
  "set them up as https://github.com/CopilotKit/OpenBot/blob/main/docs/managed-upgrades.md says";

export type Log = (message: string, fields?: Record<string, unknown>) => void;

const RELEASE_VERSION =
  /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Whether release `to` is older than release `from`, by semantic version (a leading v allowed), as
 * every published release is named. A build named otherwise (a main build, main-<date>-<run>) has no
 * version to order by: then the signed release manifest's upgrade path decides, as for any move.
 */
export function olderRelease(to: string, from: string) {
  if (!RELEASE_VERSION.test(to) || !RELEASE_VERSION.test(from)) return false;
  return Bun.semver.order(to, from) < 0;
}

interface StatefulSet {
  metadata: { name: string; generation?: number };
  spec: { selector?: { matchLabels?: Record<string, string> } };
  status?: { observedGeneration?: number; updateRevision?: string };
}
interface Pod {
  metadata: {
    name: string;
    labels?: Record<string, string>;
    deletionTimestamp?: string;
    ownerReferences?: { kind: string; name: string }[];
  };
  status?: { conditions?: { type: string; status: string }[] };
}

/** What one heartbeat read, shared by every step of it: the agent's state ConfigMap once and the
 * product's Flux objects once (null when they could not be read, or without upgrades). */
interface TickView {
  state: AgentState;
  journal: PromotionJournal | null;
  flux: FluxView | null;
  /** Whether a person suspended the HelmRelease, worked out once from the above. */
  suspendedByPerson: boolean;
}

export class ManagementAgent {
  readonly store: StateStore;
  readonly flux: Flux;
  readonly cluster: AgentCluster;
  /** Called after every failed heartbeat (main.ts: has OpenBot connected a new install?). */
  onHeartbeatFailure?: (error: unknown) => Promise<void>;
  /** The upgrade, rollback or support bundle running now, if any. */
  private operation: Promise<void> | null = null;
  private operationTarget: string | null = null;
  private liveJournal: PromotionJournal | null = null;
  private waitingWindow = false;
  private serviceWindow: MaintenanceWindow | null = null;
  private servicePaused = false;
  private message: string | null = null;
  /** Why the last reply's desired state was refused, if it was; logged when it changes. */
  private refusal: string | null = null;
  /** The release manifest of the last signed desired state accepted, named in each heartbeat so
   * the reply can leave its text out. In memory only: after a restart the next reply carries it. */
  private held: HeldManifest | null = null;
  private stateLock: Promise<unknown> = Promise.resolve();
  /** The release whose last attempt was undone, and when. */
  private lastFailure: { digest: string; at: number; error: string } | null =
    null;
  /** The chart Flux last refused for its signature, and when: not checked again at once. */
  private refusedChart: { digest: string; at: number; message: string } | null =
    null;
  /** Platform mode: Intelligence's internal status port (platform.ts); null otherwise. */
  readonly platform: PlatformLink | null;
  /** How CopilotKit's service last took this agent's certificate, for the platform report. */
  private certificate: "ok" | "refused" | "none" = "none";
  /** Whether platform mode applied at the last heartbeat (`platformActive`); null before the first. */
  private platformOn: boolean | null = null;
  /** Whether the product release rendered in platform mode at the last heartbeat. */
  private platformRendered: boolean | null = null;
  /** Whether the platform has answered this agent once: from then on its kept switch applies. */
  private platformAnswered = false;
  /** The version of the last signed desired state read: the report's `targetVersion`. */
  private desiredVersion: string | null = null;
  /** The state the last reconcile read: what a set it starts moves from. */
  private lastState: AgentState | null = null;
  /** Whether the opt-out was logged, so it is said once rather than every minute. */
  private optedOutSaid = false;
  /** How often the agent asks the platform whether Intelligence has reached a release. */
  intelligencePollMs = 5_000;

  constructor(
    private readonly agent: ReadyAgent,
    private readonly kube: Kube,
    private readonly client: ManagementClient,
    private readonly log: Log = (message, fields) =>
      console.log(
        JSON.stringify({ time: new Date().toISOString(), message, ...fields }),
      ),
    private readonly clock: () => Date = () => new Date(),
  ) {
    const { config } = agent;
    this.store = new StateStore(
      kube,
      config.agentNamespace,
      config.stateConfigMap,
    );
    this.flux = new Flux(kube, config);
    this.cluster = new AgentCluster(kube, () => internalIdentity(config));
    this.platform = config.platform
      ? new PlatformLink(config.platform, this.store, this.log, this.clock)
      : null;
    // Named on every heartbeat, so the service records the install's shape (and signs the
    // Intelligence chart for an Intelligence agent).
    client.product = config.set ? "set" : config.product.chart;
  }

  private get config() {
    return this.agent.config;
  }

  /** Read-modify-write of the state ConfigMap, one at a time. */
  private updateState(change: (state: AgentState) => void) {
    const next = this.stateLock.then(async () => {
      const { state } = await this.store.read();
      change(state);
      await this.store.saveState(state);
      return state;
    });
    this.stateLock = next.catch(() => undefined);
    return next;
  }

  private upgradeStatus(view: TickView) {
    const { state, journal } = view;
    const live = this.liveJournal ?? journal;
    let upgradeState: UpgradeState = "idle";
    if (this.operation && this.liveJournal)
      upgradeState = PHASE_STATE[this.liveJournal.phase];
    else if (journalBlocks(journal)) upgradeState = "recovery-required";
    else if (state.paused || this.servicePaused || view.suspendedByPerson)
      upgradeState = "paused";
    else if (this.waitingWindow) upgradeState = "waiting-window";
    const line =
      upgradeState === "recovery-required"
        ? `recovery-required: ${journal?.error ?? "a promotion stopped"}`
        : (this.message ?? live?.warnings?.at(-1) ?? null);
    return {
      state: upgradeState,
      targetVersion:
        upgradeState === "idle" && !this.operation
          ? null
          : (this.operationTarget ?? live?.toVersion ?? null),
      journal: line ? line.slice(0, 2048) : null,
    };
  }

  /** A person suspended the product's HelmRelease (off level 1): the agent leaves it alone. */
  private suspendedByPerson(state: AgentState, flux: FluxView | null) {
    if (!upgradesOn(this.config) || !flux) return false;
    return (
      flux.helmRelease?.spec.suspend === true &&
      !state.suspendedByAgent &&
      !state.suspendedBySwitch &&
      pinnedOf(flux.ociRepository) !== null
    );
  }

  /** The product's Flux objects, read once for the whole heartbeat; null when they cannot be read
   * (logged), as reading one failed before. Without upgrades there is no Flux to read. */
  private async readFlux() {
    if (!upgradesOn(this.config)) return null;
    try {
      return await this.flux.view();
    } catch (error) {
      this.log("could not read the product's Flux objects", {
        error: String(error),
      });
      return null;
    }
  }

  /** One read of the state ConfigMap and the Flux objects, for a heartbeat to share. */
  private async readView(): Promise<
    TickView & { desired: () => AcceptedDesiredState | null }
  > {
    const [snapshot, flux] = await Promise.all([
      this.store.snapshot(),
      this.readFlux(),
    ]);
    return {
      ...snapshot,
      flux,
      suspendedByPerson: this.suspendedByPerson(snapshot.state, flux),
    };
  }

  /**
   * One heartbeat: read the agent's state and the product's Flux objects once, bring the Flux
   * objects to the chart's settings where they have drifted (or create them, at the first one),
   * report, run the reply's commands, then move towards the desired version. A heartbeat where
   * nothing changed writes nothing and starts no process.
   */
  async tick() {
    let view = await this.readView();
    // Without upgrades set up there is no Flux beside the agent, and nothing of Flux's to create.
    if (upgradesOn(this.config))
      try {
        const { created, updated } = await this.flux.ensure(
          view.flux ?? undefined,
        );
        if (created.length > 0)
          this.log("created the product's Flux objects", { created });
        if (updated.length > 0)
          this.log(
            "brought the product's Flux objects back to the chart's settings",
            {
              updated,
            },
          );
        // What it just wrote is read again by the steps below.
        if (created.length > 0 || updated.length > 0)
          view = await this.readView();
      } catch (error) {
        this.log("could not create or update the product's Flux objects", {
          error: String(error),
        });
      }
    // The agent's own upgrade carries on across the restart it causes: before the heartbeat, so it
    // reports upgrading rather than a journal that blocks.
    this.resumeAgentUpgrade(view.journal);
    // Platform mode: the switch, the opt-out and Intelligence's version, from the platform.
    const platform = (await this.platformActive())
      ? await this.platform?.read()
      : null;
    if (platform?.optedOut) {
      // Disconnected on the platform: no heartbeat, no command, no upgrade, and never enrolled
      // again (design 3.2). The platform still hears from the agent, so it shows the state.
      if (!this.optedOutSaid)
        this.log(
          "the platform opted this install out: heartbeats and upgrades stopped",
          { source: platform.source },
        );
      this.optedOutSaid = true;
      await this.reportPlatform(platform, view.state);
      return;
    }
    this.optedOutSaid = false;
    if (platform) {
      await this.applySwitch(platform, view);
      view = await this.readView();
      // Said in this heartbeat already: nothing moves while the switch is not on (design 3.1).
      if (platform.upgrades !== "on" && !this.operation)
        this.message =
          platform.upgrades === "off"
            ? "the platform's update switch is off: no upgrade installs, security fixes included"
            : "the platform has no update switch value yet: waiting for its first";
    }
    const heartbeat = await collectHeartbeat({
      config: this.config,
      kube: this.kube,
      cluster: this.cluster,
      helmRelease: view.flux?.helmRelease ?? null,
      upgrade: this.upgradeStatus(view),
      acceptedVersion: view.state.accepted?.version ?? null,
      ...(platform
        ? {
            platform: {
              reading: platform,
              accepted: this.client.platformHeartbeat,
              members: await this.setMembersRunning(view.state),
            },
          }
        : {}),
    });
    let reply: Awaited<ReturnType<ManagementClient["heartbeat"]>>;
    try {
      reply = await this.client.heartbeat(
        heartbeat,
        this.held?.sha256 ?? null,
        // Only an agent that moves its own release asks for the release's agent chart.
        this.agent.selfUpgrade?.config.chartVersion ?? null,
      );
    } catch (error) {
      if (certificateRefused(error) && this.certificate !== "refused") {
        this.certificate = "refused";
        this.log("the service refused the install's certificate", {
          error: String(error),
        });
      }
      if (platform) await this.reportPlatform(platform, view.state);
      throw error;
    }
    if (this.certificate !== "ok")
      this.log("the service accepts the install's certificate", {});
    this.certificate = "ok";
    // The window and the pause come from the signed desired state too; with none, nothing moves.
    const signed = await this.signedDesired(reply.commands, view.desired);
    if (signed?.desired) this.desiredVersion = signed.desired.version;
    // After the desired state is read, so the report names the version it moves to.
    if (platform) await this.reportPlatform(platform, view.state);
    this.serviceWindow = signed?.window ?? null;
    this.servicePaused = signed?.paused ?? false;
    const handled = await this.handleCommands(reply.commands);
    // The platform's switch is off (or has no first value yet): nothing moves (design 3.1).
    if (platform && platform.upgrades !== "on") {
      this.waitingWindow = false;
      return;
    }
    // A command may have changed the state or the HelmRelease (a pause, a resume): read again.
    await this.reconcile(signed, handled ? undefined : view);
  }

  /**
   * Whether platform mode applies this heartbeat. `when-product-is-platform`: only once the product
   * release renders in platform mode, never before; logged when it turns on or off.
   */
  private async platformActive() {
    const settings = this.config.platform;
    if (!this.platform || !settings) return false;
    if ((settings.activation ?? "always") === "always") return true;
    const deployments = await this.kube
      .list<Parameters<typeof productIsPlatform>[0][number]>(
        this.config.product.namespace,
        DEPLOYMENT,
        `app.kubernetes.io/instance=${this.config.product.releaseName}`,
      )
      .catch(() => null);
    // Unreadable: keep what it was, so a blip neither turns it on nor off.
    if (deployments === null) return this.platformOn;
    const rendered = productIsPlatform(
      deployments,
      this.config.product.releaseName,
    );
    // And the platform answers (now, or once before: its switch is kept). A bundle whose
    // Intelligence does not serve the platform yet must not be read as a switch that is off, which
    // would hold the very upgrade that brings a platform that does.
    const answered =
      rendered &&
      (this.platformAnswered ||
        (await this.store.readPlatform().catch(() => null)) !== null ||
        (await this.platform?.status()) != null);
    if (answered) this.platformAnswered = true;
    const on = rendered && answered;
    if (on !== this.platformOn || rendered !== this.platformRendered)
      this.log(
        on
          ? "platform mode on: the product release renders in platform mode, and the platform answers"
          : rendered
            ? "platform mode waits: the product release renders in platform mode, but the platform does not answer yet"
            : this.platformOn
              ? "platform mode off: the product release no longer renders in platform mode"
              : "platform mode waits: the product release does not render in platform mode yet",
        {
          release: this.config.product.releaseName,
          namespace: this.config.product.namespace,
        },
      );
    this.platformOn = on;
    this.platformRendered = rendered;
    return on;
  }

  /**
   * A set's products as they run now: each member's server's own word on `/release` (its internal
   * status Service), else the version the agent last accepted for it; its chart from its
   * HelmRelease's last release. Empty outside a set.
   */
  private async setMembersRunning(state: AgentState) {
    const products = this.config.set?.products ?? [];
    return Promise.all(
      products.map(async (member) => {
        const identity = await internalIdentity({
          ...this.config,
          product: {
            ...this.config.product,
            releaseName: member.releaseName,
            namespace: member.namespace,
          },
        });
        const release = await this.kube
          .get<HelmRelease>(
            this.config.agentNamespace,
            HELM_RELEASE,
            member.helmRelease,
          )
          .catch(() => null);
        return {
          version:
            identity?.version ??
            state.setAccepted[member.name]?.version ??
            "unknown",
          chartVersion:
            release?.status?.history?.[0]?.chartVersion ?? "unknown",
        };
      }),
    );
  }

  /** The agent's report to the platform (design 2.4): what it runs and what it last applied. */
  private async reportPlatform(platform: PlatformReading, state: AgentState) {
    await this.platform?.report({
      level: upgradesOn(this.config) ? "managed" : "report",
      installId: this.config.installId,
      paused: state.paused || this.servicePaused,
      optedOut: platform.optedOut,
      certificate: this.certificate,
      databaseIdentity: platform.applied?.databaseIdentity ?? null,
      revision: platform.applied?.revision ?? null,
      upgrades: platform.applied?.upgrades ?? null,
      // Only once there is one: a report without it is what every Intelligence takes.
      ...(this.desiredVersion
        ? { targetVersion: this.desiredVersion.slice(0, 64) }
        : {}),
    });
  }

  /**
   * The platform's switch on the product's HelmRelease, as a local pause does it (design 3.2): `off`
   * suspends it, and `on` lifts a suspension the switch made, unless a pause, a person or a journal
   * that blocks still holds it. Never while an upgrade runs: the switch stops the next one.
   */
  private async applySwitch(platform: PlatformReading, view: TickView) {
    if (!upgradesOn(this.config) || this.operation || !view.flux?.helmRelease)
      return;
    const suspended = view.flux.helmRelease.spec.suspend === true;
    if (platform.upgrades === "off") {
      // Held by the switch even when a pause suspended it first, so a resume does not lift it.
      // A person's suspension is theirs to lift, and stays untouched.
      if (
        suspended &&
        (view.state.suspendedBySwitch || !view.state.suspendedByAgent)
      )
        return;
      if (!suspended) await this.flux.setHelmReleaseSuspended(true);
      await this.updateState((state) => {
        state.suspendedBySwitch = true;
      });
      this.log("suspended the product: the platform's update switch is off", {
        helmRelease: view.flux.helmRelease.metadata.name,
        source: platform.source,
        alreadySuspended: suspended,
      });
      return;
    }
    if (platform.upgrades !== "on" || !view.state.suspendedBySwitch) return;
    const held =
      view.state.paused ||
      view.state.suspendedByAgent ||
      journalBlocks(view.journal) ||
      pinnedOf(view.flux.ociRepository) === null;
    if (!held && suspended) await this.flux.setHelmReleaseSuspended(false);
    await this.updateState((state) => {
      state.suspendedBySwitch = false;
    });
    this.log(
      held
        ? "the platform's update switch is on; the product stays suspended for another reason"
        : "resumed the product: the platform's update switch is on",
      {
        helmRelease: view.flux.helmRelease.metadata.name,
        paused: view.state.paused,
        journalBlocks: journalBlocks(view.journal),
      },
    );
  }

  /**
   * The reply's signed desired state when the agent may act on it (readDesiredState), keeping its
   * counter when it is newer; null, logged and reported in the heartbeat, when it is refused.
   */
  private async signedDesired(
    commands: unknown[],
    last: () => AcceptedDesiredState | null,
  ): Promise<SignedDesiredState | null> {
    let reason: string;
    try {
      const reading = await readDesiredState(commands, {
        publicKey: this.config.commandPublicKey,
        installId: this.config.installId,
        last: last(),
        held: this.held,
        now: this.clock(),
      });
      // Held only from a desired state that was accepted, its manifest checked against the signed
      // digest; a refused one names none, so the next reply carries the manifest again.
      this.held =
        reading.ok && reading.signed.desired
          ? {
              sha256: reading.signed.desired.releaseManifestSha256,
              manifest: reading.signed.desired.releaseManifest,
            }
          : reading.ok
            ? this.held
            : null;
      if (reading.ok) {
        if (reading.newer)
          await this.store.saveDesired({
            installId: reading.signed.installId,
            counter: reading.signed.counter,
            signature: reading.signed.signature,
          });
        this.refusal = null;
        return reading.signed;
      }
      reason = reading.reason;
    } catch (error) {
      this.held = null;
      reason = `the last one accepted could not be read or kept: ${error instanceof Error ? error.message : error}`;
    }
    if (reason !== this.refusal) this.log("desired state refused", { reason });
    this.refusal = reason;
    return null;
  }

  /** Runs forever: a heartbeat every interval (a minute unless the config says otherwise) with up
   * to 10% jitter. */
  async loop(signal?: AbortSignal) {
    const interval = heartbeatIntervalMs(this.config);
    while (!signal?.aborted) {
      try {
        await this.tick();
      } catch (error) {
        this.log("heartbeat failed", { error: String(error) });
        await this.onHeartbeatFailure?.(error).catch((failure) =>
          this.log("after a failed heartbeat, the check failed too", {
            error: String(failure),
          }),
        );
      }
      const jitter = 1 + Math.random() * 0.1;
      await Bun.sleep(interval * jitter);
    }
  }

  // --- desired state -------------------------------------------------------------------------

  /** The desired release, checked: the manifest's bytes match the digest the service named, it
   * parses strictly, and it is the version the service says it is. */
  async desiredRelease(desired: DesiredState) {
    if (
      (await releaseManifestDigest(desired.releaseManifest)) !==
      desired.releaseManifestSha256
    )
      throw new Error(
        "the release manifest does not match releaseManifestSha256",
      );
    const manifest = parseReleaseManifest(JSON.parse(desired.releaseManifest));
    if (manifest.version !== desired.version)
      throw new Error(
        `the release manifest is ${manifest.version}, not ${desired.version}`,
      );
    const chart =
      this.config.product.chart === "bundle"
        ? desired.charts.bundle
        : desired.charts.openbot;
    if (!chart)
      throw new Error(
        `the desired state names no ${this.config.product.chart} chart`,
      );
    return { manifest, digest: chart.digest };
  }

  private insideWindow() {
    return (
      this.serviceWindow !== null &&
      upgradeAllowedNow(this.serviceWindow, this.config.window, this.clock())
    );
  }

  /** Moves towards the signed desired state; `signed` is null when the reply's was refused.
   * `read` is what this heartbeat already read, when nothing has changed it since. */
  async reconcile(signed: SignedDesiredState | null, read?: TickView) {
    this.waitingWindow = false;
    if (this.operation) return;
    if (!signed) {
      this.message = `desired state refused: ${this.refusal ?? "none was signed"}`;
      return;
    }
    // Upgrades are not set up: a desired version waits for a person to set them up.
    if (!upgradesOn(this.config)) {
      this.message = signed.desired
        ? `upgrades are not set up, so ${signed.desired.version} waits: ${UPGRADES_NOT_SET_UP}`
        : null;
      return;
    }
    const view = read ?? (await this.readView());
    const { state, journal } = view;
    if (journalBlocks(journal) || state.paused || signed.paused) return;
    if (view.suspendedByPerson) return;
    const desired = signed.desired;
    if (!desired) {
      this.message = null;
      return;
    }
    if (this.config.product.chart === "intelligence") {
      await this.reconcileIntelligence(desired, state, view.flux);
      return;
    }
    let candidate: { manifest: ReleaseManifest; digest: string };
    try {
      candidate = await this.desiredRelease(desired);
    } catch (error) {
      this.message = `desired release refused: ${error instanceof Error ? error.message : error}`;
      return;
    }
    if (state.rolledBackFrom === desired.version) return;
    // Never back to an older release on a desired state, signed or not: going back is the signed
    // rollback command, to the release accepted before, and only where its policy allows.
    if (
      state.accepted &&
      olderRelease(desired.version, state.accepted.version)
    ) {
      const message = `downgrade to ${desired.version} refused: ${state.accepted.version} is installed; going back to an earlier release is the signed rollback command`;
      if (message !== this.message)
        this.log("downgrade refused", {
          to: desired.version,
          installed: state.accepted.version,
        });
      this.message = message;
      return;
    }
    // The agent's own release first, inside the window, so the release's agent runs the product's
    // upgrade (self-upgrade.ts). The product waits for the next heartbeat, from the new agent.
    const agentChart = agentUpgradeTarget(
      this.agent.selfUpgrade?.config,
      desired,
    );
    if (agentChart) {
      if (this.chartRefused(agentChart.digest)) return;
      if (!this.insideWindow()) {
        // The product it runs is kept as it is meanwhile.
        if (state.accepted?.digest === candidate.digest)
          await this.converge(state.accepted, candidate.manifest, view.flux);
        this.waitingWindow = true;
        this.operationTarget = desired.version;
        this.message = `waiting for the maintenance window to upgrade the agent to chart ${agentChart.version}`;
        return;
      }
      const marker: AcceptedRelease = {
        version: `agent chart ${agentChart.version}`,
        manifest: desired.releaseManifest,
        digest: agentChart.digest,
      };
      if (this.retryLater(marker)) return;
      this.start(desired.version, () =>
        this.remembering(marker, () =>
          this.upgradeAgent(agentChart, desired.version),
        ),
      );
      return;
    }
    if (this.chartRefused(candidate.digest)) return;
    if (state.accepted?.digest === candidate.digest) {
      await this.converge(state.accepted, candidate.manifest, view.flux);
      return;
    }
    const release: AcceptedRelease = {
      version: desired.version,
      manifest: desired.releaseManifest,
      digest: candidate.digest,
    };
    if (!state.accepted) {
      await this.firstRelease(release, candidate.manifest, state, view.flux);
      return;
    }
    const current = parseReleaseManifest(JSON.parse(state.accepted.manifest));
    const plan = planUpgrade(
      {
        manifest: current,
        sourceKind: "stock",
        launcherApi: current.compatibility.launcherApi,
        configSchema: current.compatibility.configSchema,
        extensionApi: current.compatibility.extensionApi,
        intelligenceCapabilities:
          current.compatibility.intelligenceCapabilities,
      },
      candidate.manifest,
      {
        distributionId: current.distribution.id,
        repository: current.distribution.repository,
        channel: current.distribution.channel,
      },
    );
    if (!plan.allowed) {
      this.message = `upgrade to ${desired.version} refused: ${plan.reasons.join("; ")}`;
      return;
    }
    if (!this.insideWindow()) {
      this.waitingWindow = true;
      this.operationTarget = desired.version;
      this.message = `waiting for the maintenance window to upgrade to ${desired.version}`;
      return;
    }
    if (this.retryLater(release)) return;
    this.start(desired.version, () =>
      this.remembering(release, () =>
        this.upgrade(current, release, candidate.manifest),
      ),
    );
  }

  /**
   * The desired release is the accepted one, so Flux should be pinned to it. When it is not, a
   * promotion stopped on another chart (journal `recovery-required`), and a person has since
   * recovered as the journal says (restored a backup, removed journal.json) and set the desired
   * version back to the last accepted release. Flux is still pinned to the release that failed, so
   * the agent puts the accepted one back: inside the window, journaled like any promotion.
   *
   * No quiescing and no backup. The database is the one the accepted release was accepted with
   * (or the backup the person restored for it), so returning to that release changes nothing in
   * it, and a failed promotion of a release that declared downtime already left the server stopped.
   * Quiescing would also record those zero replicas as the ones to put back.
   *
   * Pods of a StatefulSet that the failed release left stuck are deleted while it goes back on
   * (`forcedRollback`), as Kubernetes asks. Then every workload of the release is restarted, so
   * none keeps the address of the database the person restored away from.
   */
  private async converge(
    accepted: AcceptedRelease,
    manifest: ReleaseManifest,
    flux: FluxView | null,
  ) {
    const pinned = flux
      ? pinnedOf(flux.ociRepository)
      : await this.flux.pinnedDigest();
    if (pinned === accepted.digest) {
      this.message = null;
      return;
    }
    if (!this.insideWindow()) {
      this.waitingWindow = true;
      this.operationTarget = accepted.version;
      this.message = `waiting for the maintenance window to return to ${accepted.version}`;
      return;
    }
    if (this.retryLater(accepted)) return;
    this.start(accepted.version, () =>
      this.remembering(accepted, async () => {
        await this.checkChart(accepted);
        const target = {
          ...productTarget(this.config),
          timeoutSeconds: PROMOTION_TIMEOUT_SECONDS,
        };
        const journal = this.newJournal(
          pinned ? `chart ${pinned}` : "none",
          accepted.version,
        );
        // A failed promotion that declared downtime scaled the server to zero. The chart puts its
        // replicas back; when an autoscaler owns them, one replica lets the autoscaler take over
        // again.
        journal.previousReplicas = 1;
        await runPromotion({
          target,
          cluster: this.cluster,
          candidate: manifest,
          journal,
          save: (entry) => this.saveJournal(entry),
          before: await this.cluster.serverDeployment(target),
          quiesce: false,
          freshBackup: false,
          backup: async () => {},
          apply: async () => {
            const done = new AbortController();
            const unstuck = this.forcedRollback(done.signal);
            try {
              await this.applyRelease(accepted, manifest);
            } finally {
              done.abort();
              await unstuck;
            }
            // A recovery restores the database to a new server and repoints the release at it.
            // The upgrade rewrites the connection Secrets, but a workload whose pod template did
            // not change (Intelligence's, say) keeps the old server's address it read at start and
            // goes on writing there. Restart every workload of the release so each one reads the
            // database the release now names.
            await this.restart(undefined);
          },
          declaredSuspension: async () => new Set(),
        });
      }),
    );
  }

  /**
   * A StatefulSet stays stuck on a pod the failed release started that never became Ready, even
   * once its template is put back: Kubernetes asks for those pods to be deleted
   * (https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#forced-rollback).
   * While the accepted release goes back on (or a first install goes on again after one failed),
   * the agent deletes exactly those pods: owned by one of the release's StatefulSets, not Ready, and
   * not at the revision the StatefulSet now rolls out.
   */
  private async forcedRollback(signal: AbortSignal) {
    const target = productTarget(this.config);
    while (!signal.aborted) {
      try {
        const sets = await this.kube.list<StatefulSet>(
          target.namespace,
          STATEFUL_SET,
          `app.kubernetes.io/instance=${target.release}`,
        );
        for (const set of sets) {
          const revision = set.status?.updateRevision;
          const labels = Object.entries(set.spec.selector?.matchLabels ?? {});
          if (
            !revision ||
            !labels.length ||
            set.status?.observedGeneration !== set.metadata.generation
          )
            continue;
          const pods = await this.kube.list<Pod>(
            target.namespace,
            POD,
            labels.map(([key, value]) => `${key}=${value}`).join(","),
          );
          for (const pod of pods) {
            const hash = pod.metadata.labels?.["controller-revision-hash"];
            if (
              !hash ||
              hash === revision ||
              pod.metadata.deletionTimestamp ||
              pod.status?.conditions?.some(
                (c) => c.type === "Ready" && c.status === "True",
              ) ||
              !pod.metadata.ownerReferences?.some(
                (owner) =>
                  owner.kind === "StatefulSet" &&
                  owner.name === set.metadata.name,
              )
            )
              continue;
            this.log("deleting a pod the failed release left stuck", {
              pod: pod.metadata.name,
              revision: hash,
            });
            await this.kube.delete(target.namespace, POD, pod.metadata.name);
          }
        }
      } catch (error) {
        this.log("forced rollback check failed", { error: String(error) });
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 10_000);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    }
  }

  /** After Flux refused `digest`'s signature, says so and waits before checking it again. */
  private chartRefused(digest: string) {
    const refused = this.refusedChart;
    if (
      refused?.digest !== digest ||
      this.clock().getTime() - refused.at >= RETRY_AFTER_FAILURE_MS
    )
      return false;
    this.message = refused.message;
    return true;
  }

  /**
   * Before anything is touched for `release`: Flux checks its chart's signature (Flux.checkSignature).
   * A refused chart is remembered, so the status keeps saying why and the next heartbeats do not
   * pull it again at once.
   */
  private async checkChart(
    release: AcceptedRelease,
    chart?: { name: string; url: string },
  ) {
    try {
      return await this.flux.checkSignature(
        release.digest,
        SIGNATURE_CHECK_SECONDS,
        chart,
      );
    } catch (error) {
      if (error instanceof ChartRefused) {
        this.refusedChart = {
          digest: release.digest,
          at: this.clock().getTime(),
          message: `${release.version} refused, nothing was changed: ${error.message}`,
        };
        this.log("chart refused", {
          version: release.version,
          digest: release.digest,
          reason: error.reason,
        });
        throw new Error(this.refusedChart.message);
      }
      throw error;
    }
  }

  // --- the agent's own release (self-upgrade.ts) ------------------------------------------------

  /**
   * Moves the agent's own Helm release to the release's agent chart: Flux pulls it by digest and
   * checks its signature (nothing is touched for a refused one), then the chart's upgrade Job runs
   * `helm upgrade` on the archive Flux verified. This agent is replaced while it waits; the agent
   * that runs after the Job finishes reads its verdict (`finishAgentUpgrade`).
   */
  private async upgradeAgent(
    chart: { version: string; digest: string },
    release: string,
  ) {
    const self = this.agent.selfUpgrade;
    if (!self)
      throw new Error("this agent's chart does not set up its own upgrade");
    const source = await this.checkChart(
      {
        version: `agent chart ${chart.version}`,
        manifest: "",
        digest: chart.digest,
      },
      { name: self.config.ociRepository, url: self.config.url },
    );
    const url = source?.status?.artifact?.url;
    if (!url)
      throw new Error(
        `Flux pulled the agent chart ${chart.digest} but serves no archive of it`,
      );
    const operation = operationId(this.clock());
    const job = fillAgentUpgradeJob(self.job, operation, url);
    const journal: AgentJournal = {
      ...this.newJournal(
        `agent chart ${self.config.chartVersion}`,
        `agent chart ${chart.version}`,
      ),
      namespace: this.config.agentNamespace,
      release: self.config.releaseName,
      component: "agent",
      chart: { version: chart.version, digest: chart.digest },
      job: job.name,
      startedAt: this.clock().toISOString(),
      phase: "promoting",
      recovery: `Nothing of the product was changed. Helm put the agent's previous release back (helm history ${self.config.releaseName} -n ${this.config.agentNamespace}); the upgrade Job's log says why (kubectl -n ${this.config.agentNamespace} logs job/${job.name}). Fix the cause, then remove journal.json from the agent's state ConfigMap: the agent tries again inside the window.`,
    };
    // Journaled before the Job exists, so whichever agent runs next knows to wait for it.
    await this.saveJournal(journal);
    this.log("upgrading the agent", {
      release,
      chart: chart.version,
      digest: chart.digest,
      job: job.name,
    });
    await this.kube.create(job.object);
    await this.finishAgentUpgrade(journal);
  }

  /** An agent upgrade journaled as running and no operation here: wait for its Job's verdict. */
  private resumeAgentUpgrade(journal: PromotionJournal | null) {
    if (this.operation || !isAgentJournal(journal)) return;
    if (journal.phase !== "promoting") return;
    this.start(journal.toVersion, () => this.finishAgentUpgrade(journal));
    // So the heartbeat says upgrading, not a journal that blocks.
    this.liveJournal = { ...journal };
  }

  /**
   * Waits for the upgrade Job and journals its verdict. Succeeded, and this agent runs from the new
   * chart: accepted. Failed: Helm has put the previous release back (`--rollback-on-failure`), so
   * this is that agent, and it stops in `recovery-required` with Helm's reason. A Job that succeeded
   * while this agent still runs from the old chart is one this agent will be replaced after; if it is
   * not, that is a person's to look at too.
   */
  private async finishAgentUpgrade(journal: AgentJournal) {
    const self = this.agent.selfUpgrade;
    const namespace = this.config.agentNamespace;
    const deadline =
      Date.parse(journal.startedAt) +
      ((self?.config.timeoutSeconds ?? 900) + 600) * 1000;
    const stop = async (error: string) => {
      journal.phase = "recovery-required";
      journal.error = error;
      await this.saveJournal(journal);
      throw new Error(error);
    };
    while (true) {
      const verdict = journal.job
        ? await jobVerdict(this.kube, namespace, journal.job)
        : ({ state: "missing" } as const);
      if (
        verdict.state === "succeeded" &&
        self?.config.chartVersion === journal.chart.version
      ) {
        journal.phase = "accepted";
        await this.saveJournal(journal);
        this.log("the agent is upgraded", { chart: journal.chart.version });
        return;
      }
      if (verdict.state === "failed")
        return stop(
          `the agent's own upgrade to chart ${journal.chart.version} failed, and Helm put the previous agent back: ${verdict.reason}`,
        );
      if (verdict.state === "missing")
        return stop(
          `the agent's own upgrade to chart ${journal.chart.version} has no Job (${journal.job ?? "none"}) to say how it ended`,
        );
      if (this.clock().getTime() > deadline)
        return stop(
          verdict.state === "succeeded"
            ? `Helm upgraded the agent's release to chart ${journal.chart.version}, but the agent running is chart ${self?.config.chartVersion ?? "unknown"}`
            : `the agent's own upgrade to chart ${journal.chart.version} did not finish in time (Job ${journal.job})`,
        );
      await Bun.sleep(5_000);
    }
  }

  /** After an attempt at `release` was undone, says so and waits before the next one. */
  private retryLater(release: AcceptedRelease) {
    const failure = this.lastFailure;
    if (
      failure?.digest !== release.digest ||
      this.clock().getTime() - failure.at >= RETRY_AFTER_FAILURE_MS
    )
      return false;
    this.message = `the move to ${release.version} was undone and is retried ${new Date(failure.at + RETRY_AFTER_FAILURE_MS).toISOString()}: ${failure.error}`;
    return true;
  }

  /** Runs `work` towards `release`, remembering a failure so it is not retried at once. */
  private async remembering(
    release: AcceptedRelease,
    work: () => Promise<void>,
  ) {
    try {
      await work();
      this.lastFailure = null;
    } catch (error) {
      this.lastFailure = {
        digest: release.digest,
        at: this.clock().getTime(),
        error: error instanceof Error ? error.message : String(error),
      };
      throw error;
    }
  }

  /**
   * No release accepted yet: install on an empty namespace, install again after the agent's own
   * first install failed, or adopt the running release when it is the desired one.
   *
   * A failed first install leaves Flux pinned to its chart and the release's workloads in the
   * namespace, but no server that answers /release, so it can never be adopted. The agent knows it
   * put that release there (`firstInstall`) and that none was ever accepted, so there is no data to
   * keep and no backup to take: once a person has cleared the journal, it installs the desired
   * release (the same one after its cause is fixed, or the new one CopilotKit names) inside the
   * window, journaled like the first attempt.
   */
  private async firstRelease(
    release: AcceptedRelease,
    manifest: ReleaseManifest,
    state: AgentState,
    flux: FluxView | null,
  ) {
    const target = productTarget(this.config);
    const server = await this.cluster
      .serverDeployment(target)
      .catch(() => null);
    const pinned = flux
      ? pinnedOf(flux.ociRepository)
      : await this.flux.pinnedDigest();
    if (!server && pinned === null) {
      this.start(release.version, () =>
        this.install(release, manifest, "install"),
      );
      return;
    }
    if (state.firstInstall !== null) {
      if (!this.insideWindow()) {
        this.waitingWindow = true;
        this.operationTarget = release.version;
        this.message = `the first install of ${state.firstInstall} did not complete; waiting for the maintenance window to install ${release.version}`;
        return;
      }
      this.start(release.version, () =>
        this.install(release, manifest, "install"),
      );
      return;
    }
    const identity = await readIdentity(this.config, this.cluster);
    if (!identity || !identityMatches(identity, manifest)) {
      this.message = `the running release (${identity?.version ?? "unknown"}) is not ${release.version}, and the agent has no record of it to plan an upgrade from; set the desired version to the running one first`;
      return;
    }
    if (!this.insideWindow()) {
      this.waitingWindow = true;
      this.operationTarget = release.version;
      this.message = `waiting for the maintenance window to take over ${release.version}`;
      return;
    }
    this.start(release.version, () => this.install(release, manifest, "adopt"));
  }

  private start(target: string, work: () => Promise<void>) {
    this.operationTarget = target;
    this.message = null;
    this.operation = work()
      .catch((error) => {
        this.message = error instanceof Error ? error.message : String(error);
        this.log("operation failed", { target, error: this.message });
      })
      .finally(() => {
        this.operation = null;
        this.operationTarget = null;
        this.liveJournal = null;
      });
  }

  /** Waits for whatever operation is running; for tests and shutdown. */
  async settle() {
    await this.operation;
  }

  private pinsFor(manifest: ReleaseManifest) {
    const image = {
      ...imageParts(selectedImage(manifest)),
      tag: manifest.version,
    };
    return {
      ...promotionValues(manifest, image),
      // The server's internal status port, open to the agent's namespace as well as the customer's
      // own peers, so the agent reads /release without pods/exec (pins.ts).
      server: {
        ...promotionValues(manifest, image).server,
        internalStatus: internalStatusPins(this.config.agentNamespace),
      },
    };
  }

  private async applyRelease(
    release: AcceptedRelease,
    manifest: ReleaseManifest,
  ) {
    await this.flux.writePins(
      this.pinsFor(manifest) as unknown as Record<string, unknown>,
    );
    const token = await this.flux.pin(release.digest);
    await this.flux.waitForRelease(
      release.digest,
      PROMOTION_TIMEOUT_SECONDS,
      token,
    );
  }

  /** `applyRelease`, deleting the pods a failed release left stuck while it goes on. */
  private async applyReleaseUnstuck(
    release: AcceptedRelease,
    manifest: ReleaseManifest,
  ) {
    const done = new AbortController();
    const unstuck = this.forcedRollback(done.signal);
    try {
      await this.applyRelease(release, manifest);
    } finally {
      done.abort();
      await unstuck;
    }
  }

  private newJournal(
    from: string,
    to: string,
    backupReference = "none",
  ): PromotionJournal {
    return {
      operation: crypto.randomUUID(),
      phase: "prepared",
      fromVersion: from,
      toVersion: to,
      namespace: this.config.product.namespace,
      release: this.config.product.releaseName,
      backupReference,
      databaseMayHaveChanged: false,
      recovery:
        "No automatic Helm or database rollback. Inspect the HelmRelease, the migration and the rollout. Restore a matching backup, or restart the previous release only if its policy says restart-previous. Then remove journal.json from the agent's state ConfigMap.",
    };
  }

  private async saveJournal(journal: PromotionJournal) {
    this.liveJournal = { ...journal };
    await this.store.saveJournal(journal);
    this.log("promotion", {
      phase: journal.phase,
      to: journal.toVersion,
      error: journal.error,
    });
  }

  /** First install, or taking over a running release that already is the desired one. */
  private async install(
    release: AcceptedRelease,
    manifest: ReleaseManifest,
    mode: "install" | "adopt",
  ) {
    // Before the first install is recorded or Flux moved: a refused chart leaves no trace.
    await this.checkChart(release);
    const journal = this.newJournal(
      mode === "adopt" ? release.version : "none",
      release.version,
    );
    try {
      // Before Flux is moved: from here until a release is accepted, what runs in the namespace is
      // the agent's own install, which a person may clear and the agent may install again.
      if (mode === "install")
        await this.updateState((state) => {
          state.firstInstall = release.version;
        });
      journal.databaseMayHaveChanged = true;
      journal.phase = "promoting";
      await this.saveJournal(journal);
      // After a failed first install, its StatefulSet pods are stuck on the failed release.
      if (mode === "install") await this.applyReleaseUnstuck(release, manifest);
      else await this.applyRelease(release, manifest);
      journal.phase = "verifying";
      await this.saveJournal(journal);
      await this.verify(manifest);
      await this.updateState((state) => {
        state.accepted = release;
        state.previous = null;
        state.rolledBackFrom = null;
        state.firstInstall = null;
      });
      journal.phase = "accepted";
      await this.saveJournal(journal);
    } catch (error) {
      journal.error = error instanceof Error ? error.message : String(error);
      journal.phase = "recovery-required";
      await this.saveJournal(journal);
      throw error;
    }
  }

  private async verify(manifest: ReleaseManifest) {
    const target = productTarget(this.config);
    await this.cluster.waitForServerRollout(target, PROMOTION_TIMEOUT_SECONDS);
    verifyDeployment(
      await this.cluster.serverDeployment(target),
      manifest,
      true,
    );
    const identity: ReleaseIdentity | null = await readIdentity(
      this.config,
      this.cluster,
    );
    if (!identity || !identityMatches(identity, manifest))
      throw new Error(
        "Running server release identity does not match the candidate",
      );
  }

  /** Upgrade along the policy, through the promotion steps the operator's tool uses. */
  private async upgrade(
    current: ReleaseManifest,
    release: AcceptedRelease,
    candidate: ReleaseManifest,
  ) {
    // Before anything is quiesced or backed up: a refused chart changes nothing.
    await this.checkChart(release);
    const target = {
      ...productTarget(this.config),
      timeoutSeconds: PROMOTION_TIMEOUT_SECONDS,
    };
    const before = await this.cluster.serverDeployment(target);
    verifyDeployment(before, current, false);
    const operation = operationId(this.clock());
    // The server stops only for a release that declares downtime. Every upgrade that changes the
    // database, or whose recovery is restoring a backup, takes a fresh one first; without downtime
    // it runs while the server serves, and the chart's rolling update carries the release, its
    // migration first (shared/kubernetes-promotion.ts says why).
    const quiesce = needsQuiescing(candidate);
    const freshBackup =
      needsFreshBackup(candidate) ||
      current.compatibility.database.to !== candidate.compatibility.database.to;
    const journal = this.newJournal(
      current.version,
      candidate.version,
      freshBackup ? `openbot-${operation}` : "none",
    );
    if (freshBackup) await this.confirmBackupTarget(journal, operation);
    await runPromotion({
      target,
      cluster: this.cluster,
      candidate,
      journal,
      save: (journal) => this.saveJournal(journal),
      before,
      quiesce,
      freshBackup,
      backup: async () => {
        await runJob(
          this.kube,
          this.agent.jobs.backup,
          operation,
          this.config.backup.timeoutSeconds,
        );
      },
      apply: () => this.applyRelease(release, candidate),
      declaredSuspension: async () => new Set(),
      accepted: async () => {
        await this.updateState((state) => {
          state.previous = state.accepted;
          state.accepted = release;
          state.rolledBackFrom = null;
        });
      },
    });
  }

  /**
   * Before anything is quiesced or backed up: is the database the backup Job would back up the one
   * the product's server uses? When it is not, or the agent cannot tell, nothing is touched and the
   * upgrade stops in `recovery-required` with the reason, so a person corrects the backup target
   * (or the server) and clears the journal before any migrating upgrade runs.
   */
  private async confirmBackupTarget(
    journal: PromotionJournal,
    operation: string,
  ) {
    this.liveJournal = { ...journal };
    try {
      const confirmation = await confirmBackupTarget({
        kube: this.kube,
        kind: this.config.backup.kind,
        template: this.agent.jobs.backupTarget,
        operation,
        timeoutSeconds: Math.min(this.config.backup.timeoutSeconds, 900),
        identity: await readIdentity(this.config, this.cluster),
      });
      if (confirmation.verified)
        this.log("backup target confirmed", {
          to: journal.toVersion,
          how: confirmation.message,
        });
      else {
        // Journaled with the promotion (runPromotion saves this object), and the heartbeat says
        // it until the next promotion.
        journal.warnings = [...(journal.warnings ?? []), confirmation.message];
        this.liveJournal = { ...journal };
        this.log("backup target not verified", {
          to: journal.toVersion,
          warning: confirmation.message,
        });
      }
    } catch (error) {
      if (!(error instanceof BackupTargetRefused)) throw error;
      journal.phase = "recovery-required";
      journal.backupReference = "none";
      journal.error = error.message;
      journal.recovery = `Nothing was changed: the product was not quiesced, backed up or upgraded. ${error.mismatch ? "Point the agent's backup values at the database the product's server uses (helm upgrade openbot-agent with the right backup.<kind> values)" : "Make the backup target confirmable (the reason says what is missing)"}, then remove journal.json from the agent's state ConfigMap.`;
      await this.saveJournal(journal);
      throw error;
    }
  }

  // --- a standalone Intelligence (design 2.5, v1) ----------------------------------------------

  /**
   * Moves a standalone Intelligence towards the signed desired state. Its upgrade manifest
   * (shared/intelligence-manifest.ts) decides the upgrade path, the backup and the recovery; its
   * internal status port, not an OpenBot server, says which release runs and how far it migrated.
   */
  private async reconcileIntelligence(
    desired: DesiredState,
    state: AgentState,
    flux: FluxView | null,
  ) {
    const chart = desired.charts.intelligence;
    let candidate: IntelligenceManifest;
    try {
      if (!chart)
        throw new Error("the desired state names no Intelligence chart");
      if (
        (await releaseManifestDigest(desired.releaseManifest)) !==
        desired.releaseManifestSha256
      )
        throw new Error(
          "the release manifest does not match releaseManifestSha256",
        );
      candidate = parseIntelligenceManifest(
        JSON.parse(desired.releaseManifest),
      );
      if (candidate.version !== desired.version)
        throw new Error(
          `the Intelligence manifest is ${candidate.version}, not ${desired.version}`,
        );
    } catch (error) {
      this.message = `desired release refused: ${error instanceof Error ? error.message : error}`;
      return;
    }
    const release: AcceptedRelease = {
      version: desired.version,
      manifest: desired.releaseManifest,
      digest: chart.digest,
    };
    if (this.chartRefused(release.digest)) return;
    if (desired.members && this.config.set && state.accepted) {
      this.lastState = state;
      await this.reconcileSet(desired, candidate, release, state);
      return;
    }
    if (state.accepted?.digest === release.digest) {
      const pinned = flux
        ? pinnedOf(flux.ociRepository)
        : await this.flux.pinnedDigest();
      this.message =
        pinned === release.digest
          ? null
          : `Intelligence ${release.version} is accepted but Flux is pinned to ${pinned ?? "nothing"}: recover as the journal says`;
      return;
    }
    if (
      state.accepted &&
      olderRelease(desired.version, state.accepted.version)
    ) {
      this.message = `downgrade to ${desired.version} refused: ${state.accepted.version} is installed`;
      return;
    }
    if (candidate.upgrade.requiresDowntime) {
      // Quiescing Intelligence's workloads is not part of v1: a person upgrades this release.
      this.message = `Intelligence ${desired.version} declares downtime, which the agent does not run for Intelligence: upgrade it with Helm`;
      return;
    }
    const current = state.accepted
      ? parseIntelligenceManifest(JSON.parse(state.accepted.manifest))
      : null;
    if (current) {
      const plan = planIntelligenceUpgrade(current, candidate);
      if (!plan.allowed) {
        const message = `upgrade to ${desired.version} refused: ${plan.reasons.join("; ")}`;
        if (message !== this.message)
          this.log("Intelligence promotion check refused", {
            from: current.version,
            to: candidate.version,
            reasons: plan.reasons,
          });
        this.message = message;
        return;
      }
    } else {
      // Nothing accepted yet: take over the running Intelligence only when it already is this
      // release, migrated (the promotion check the OpenBot server's /release gives for OpenBot).
      const status = await this.platform?.status();
      if (!status || !intelligenceIdentityMatches(status, candidate)) {
        this.message = `the running Intelligence (${status?.version ?? "unknown"}) is not ${desired.version}, and the agent has no record of it to plan an upgrade from; set the desired version to the running one first`;
        return;
      }
    }
    if (!this.insideWindow()) {
      this.waitingWindow = true;
      this.operationTarget = desired.version;
      this.message = `waiting for the maintenance window to upgrade Intelligence to ${desired.version}`;
      return;
    }
    if (this.retryLater(release)) return;
    this.start(desired.version, () =>
      this.remembering(release, () =>
        this.upgradeIntelligence(current, release, candidate),
      ),
    );
  }

  /**
   * One Intelligence promotion: the chart's signature, a backup when the database changes (or the
   * release's recovery is a restore), the pin, then Intelligence's own word that it runs the release
   * and has migrated. A failure after the backup ends in `recovery-required`; nothing is rolled back
   * (Intelligence's migrations run as a plain Job, so a Helm rollback would run old code on a new
   * schema).
   */
  private async upgradeIntelligence(
    current: IntelligenceManifest | null,
    release: AcceptedRelease,
    candidate: IntelligenceManifest,
  ) {
    await this.checkChart(release);
    const operation = operationId(this.clock());
    const backup =
      current !== null && intelligenceNeedsBackup(current, candidate);
    const journal = this.newJournal(
      current?.version ?? "none",
      candidate.version,
      backup ? `intelligence-${operation}` : "none",
    );
    journal.recovery =
      candidate.upgrade.recovery === "restore-backup"
        ? `No automatic rollback. Restore the backup ${journal.backupReference} of Intelligence's database, put the previous Intelligence chart back, then remove journal.json from the agent's state ConfigMap.`
        : "No automatic rollback. Restart the previous Intelligence release (its policy is restart-previous), then remove journal.json from the agent's state ConfigMap.";
    if (backup) await this.confirmIntelligenceBackupTarget(journal, operation);
    try {
      if (backup) {
        journal.phase = "backing-up";
        await this.saveJournal(journal);
        this.log("backup started", {
          to: candidate.version,
          databases: ["intelligence"],
          operation,
        });
        await runJob(
          this.kube,
          this.agent.jobs.backup,
          operation,
          this.config.backup.timeoutSeconds,
        );
        this.log("backup done", {
          to: candidate.version,
          reference: journal.backupReference,
        });
      }
      journal.databaseMayHaveChanged = true;
      journal.phase = "promoting";
      await this.saveJournal(journal);
      await this.flux.writePins({});
      const token = await this.flux.pin(release.digest);
      this.log("pinned Intelligence", {
        to: candidate.version,
        digest: release.digest,
      });
      await this.flux.waitForRelease(
        release.digest,
        PROMOTION_TIMEOUT_SECONDS,
        token,
      );
      journal.phase = "verifying";
      await this.saveJournal(journal);
      await this.waitForIntelligence(candidate, PROMOTION_TIMEOUT_SECONDS);
      await this.updateState((state) => {
        state.previous = state.accepted;
        state.accepted = release;
        state.rolledBackFrom = null;
        state.firstInstall = null;
      });
      journal.phase = "accepted";
      await this.saveJournal(journal);
    } catch (error) {
      journal.error = error instanceof Error ? error.message : String(error);
      journal.phase = journal.databaseMayHaveChanged
        ? "recovery-required"
        : "failed";
      await this.saveJournal(journal);
      if (journal.phase === "recovery-required")
        this.log("recovery-required", {
          to: candidate.version,
          reason: journal.error,
          backup: journal.backupReference,
        });
      throw error;
    }
  }

  /**
   * Before Intelligence's backup: is the database the backup Job would back up the one Intelligence
   * says it uses (its internal status, `database`)? When it is not, or Intelligence does not say,
   * nothing is touched and the upgrade stops in `recovery-required` with the reason, as for OpenBot.
   */
  private async confirmIntelligenceBackupTarget(
    journal: PromotionJournal,
    operation: string,
  ) {
    this.liveJournal = { ...journal };
    const status = await this.platform?.status();
    try {
      const confirmation = await confirmBackupTarget({
        kube: this.kube,
        kind: this.config.backup.kind,
        template: this.agent.jobs.backupTarget,
        operation,
        timeoutSeconds: Math.min(this.config.backup.timeoutSeconds, 900),
        identity: status
          ? { version: status.version, database: status.database ?? null }
          : null,
        reportedBy: "platform",
      });
      this.log("backup target confirmed", {
        to: journal.toVersion,
        product: "intelligence",
        how: confirmation.message,
      });
    } catch (error) {
      if (!(error instanceof BackupTargetRefused)) throw error;
      journal.phase = "recovery-required";
      journal.backupReference = "none";
      journal.error = error.message;
      journal.recovery = `Nothing was changed: Intelligence was not backed up or upgraded. ${error.mismatch ? "Point the agent's backup values at the database Intelligence uses (helm upgrade openbot-agent with the right backup.<kind> values)" : "Make the backup target confirmable (the reason says what is missing)"}, then remove journal.json from the agent's state ConfigMap.`;
      await this.saveJournal(journal);
      this.log("recovery-required", {
        to: journal.toVersion,
        reason: error.message,
        backup: "none",
      });
      throw error;
    }
  }

  /**
   * A SET (design 2.5, v2): Intelligence and the products on it, moved in the order set-upgrade.ts
   * holds to, inside the window, journaled: one backup, every product held at its old digest with
   * its HelmRelease suspended, Intelligence pinned and waited for, then each product released.
   * Nothing rolls back: a failure is `recovery-required` with the products still held.
   */
  private async reconcileSet(
    desired: DesiredState,
    candidate: IntelligenceManifest,
    release: AcceptedRelease,
    state: AgentState,
  ) {
    const set = this.config.set;
    const members = desired.members ?? [];
    if (!set || !state.accepted) return;
    const configured = new Map(set.products.map((one) => [one.name, one]));
    const unknown = members.filter((member) => !configured.has(member.name));
    if (unknown.length) {
      this.message = `set refused: ${unknown.map((one) => one.name).join(", ")} is not a product this agent's chart sets up (set.products)`;
      return;
    }
    const moving = members.filter(
      (member) =>
        state.setAccepted[member.name]?.digest !== member.chart.digest,
    );
    if (state.accepted.digest === release.digest && moving.length === 0) {
      this.message = null;
      return;
    }
    const current = parseIntelligenceManifest(
      JSON.parse(state.accepted.manifest),
    );
    if (state.accepted.digest !== release.digest) {
      const plan = planIntelligenceUpgrade(current, candidate);
      if (!plan.allowed) {
        this.message = `set ${desired.version} refused: ${plan.reasons.join("; ")}`;
        this.log("Intelligence promotion check refused", {
          set: desired.version,
          reasons: plan.reasons,
        });
        return;
      }
    }
    if (!this.insideWindow()) {
      this.waitingWindow = true;
      this.operationTarget = desired.version;
      this.message = `waiting for the maintenance window to move the set to ${desired.version}`;
      return;
    }
    if (this.retryLater(release)) return;
    this.start(desired.version, () =>
      this.remembering(release, () =>
        this.runSet(desired, current, release, candidate),
      ),
    );
  }

  /** The Flux objects of one set member: the product's settings with the member's names. */
  private memberFlux(name: string, ref: string) {
    const member = this.config.set?.products.find((one) => one.name === name);
    if (!member) throw new Error(`no set product named ${name}`);
    const config = {
      ...this.config,
      product: {
        ...this.config.product,
        chart: "openbot" as const,
        releaseName: member.releaseName,
        namespace: member.namespace,
        helmRelease: member.helmRelease,
        ociRepository: member.ociRepository,
        pinsConfigMap: member.pinsConfigMap,
        source: { ...this.config.product.source, url: ref, digest: null },
        // The person's values, then the member's own product values, then its pins last, so they
        // win (as the product's).
        release: {
          ...this.config.product.release,
          valuesFrom: [
            // The person's own values first, as the product's own release reads them.
            ...(member.valuesFrom ?? []),
            ...(member.valuesConfigMap
              ? [
                  {
                    kind: "ConfigMap" as const,
                    name: member.valuesConfigMap,
                    valuesKey: "values.yaml",
                  },
                ]
              : []),
            {
              kind: "ConfigMap" as const,
              name: member.pinsConfigMap,
              valuesKey: "values.yaml",
              optional: true,
            },
          ],
        },
      },
    };
    return new Flux(this.kube, config);
  }

  private async runSet(
    desired: DesiredState,
    current: IntelligenceManifest,
    release: AcceptedRelease,
    candidate: IntelligenceManifest,
  ) {
    await this.checkChart(release);
    const members = desired.members ?? [];
    const fluxes = new Map(
      members.map((member) => [
        member.name,
        this.memberFlux(member.name, member.chart.ref),
      ]),
    );
    for (const [name, flux] of fluxes) {
      const { created } = await flux.ensure();
      if (created.length)
        this.log("created a set member's Flux objects", {
          member: name,
          created,
        });
    }
    const operation = operationId(this.clock());
    const platformMoves = this.agentAccepted(release);
    const journal = this.newJournal(current.version, candidate.version, "none");
    const save = async (setJournal: SetJournal) => {
      journal.phase =
        setJournal.phase === "accepted"
          ? "accepted"
          : setJournal.phase === "recovery-required"
            ? "recovery-required"
            : setJournal.phase === "backing-up"
              ? "backing-up"
              : "promoting";
      journal.backupReference = setJournal.backupReference;
      journal.databaseMayHaveChanged =
        setJournal.moved.length > 0 ||
        setJournal.phase === "promoting-platform";
      if (setJournal.error) journal.error = setJournal.error;
      journal.warnings = [
        `set ${desired.version}: ${setJournal.phase}; moved ${setJournal.moved.join(", ") || "nothing"}; held ${setJournal.held.join(", ") || "nothing"}`,
      ];
      journal.recovery =
        "No automatic rollback. The products still held stay suspended at their previous chart. Recover each member by its release's declared recovery (restore the backup, or restart the previous release), then remove journal.json from the agent's state ConfigMap.";
      await this.saveJournal(journal);
    };
    const needsBackup =
      intelligenceNeedsBackup(current, candidate) ||
      members.some((member) => {
        const before = this.agentSetAccepted(member.name);
        if (!before) return true;
        const was = parseReleaseManifest(JSON.parse(before.manifest));
        const next = parseReleaseManifest(JSON.parse(member.releaseManifest));
        return (
          was.compatibility.database.to !== next.compatibility.database.to ||
          next.upgrade.recovery === "restore-backup"
        );
      });
    await runSetUpgrade(
      {
        version: desired.version,
        platform: {
          name: "intelligence",
          digest: release.digest,
          needsBackup: needsBackup && platformMoves,
        },
        products: members.map((member) => ({
          name: member.name,
          digest: member.chart.digest,
          needsBackup,
        })),
      },
      {
        backup: async () => {
          await runJob(
            this.kube,
            this.agent.jobs.backup,
            operation,
            this.config.backup.timeoutSeconds,
          );
          return `set-${operation}`;
        },
        hold: async (name) => {
          const flux = fluxes.get(name);
          if (await flux?.helmRelease())
            await flux?.setHelmReleaseSuspended(true);
        },
        pinPlatform: async (digest) => {
          if (!platformMoves) return;
          await this.flux.writePins({});
          const token = await this.flux.pin(digest);
          await this.flux.waitForRelease(
            digest,
            PROMOTION_TIMEOUT_SECONDS,
            token,
          );
        },
        awaitPlatform: async () => {
          await this.waitForIntelligence(candidate, PROMOTION_TIMEOUT_SECONDS);
        },
        release: async (name, digest) => {
          const flux = fluxes.get(name);
          const member = members.find((one) => one.name === name);
          if (!flux || !member) throw new Error(`no set product named ${name}`);
          // The member's image by digest and its release identity, as for the product's own pin.
          await flux.writePins(
            this.pinsFor(
              parseReleaseManifest(JSON.parse(member.releaseManifest)),
            ) as unknown as Record<string, unknown>,
          );
          const token = await flux.pin(digest);
          await flux.waitForRelease(digest, PROMOTION_TIMEOUT_SECONDS, token);
        },
        save,
        log: this.log,
      },
    );
    await this.updateState((state) => {
      if (platformMoves) {
        state.previous = state.accepted;
        state.accepted = release;
      }
      for (const member of members)
        state.setAccepted[member.name] = {
          version: member.version,
          manifest: member.releaseManifest,
          digest: member.chart.digest,
        };
    });
  }

  /** Whether Intelligence itself moves in this set (its chart is not the accepted one). */
  private agentAccepted(release: AcceptedRelease) {
    return this.lastState?.accepted?.digest !== release.digest;
  }

  /** A set member as last accepted, from the state read when the set started. */
  private agentSetAccepted(name: string) {
    return this.lastState?.setAccepted[name] ?? null;
  }

  /** Waits until Intelligence's internal status reports `manifest`'s version and last migration. */
  async waitForIntelligence(
    manifest: IntelligenceManifest,
    timeoutSeconds: number,
  ) {
    const deadline = this.clock().getTime() + timeoutSeconds * 1000;
    let last: PlatformStatus | null = null;
    while (true) {
      last = (await this.platform?.status()) ?? null;
      if (last && intelligenceIdentityMatches(last, manifest)) {
        this.log("Intelligence promotion check passed", {
          version: last.version,
          lastAppliedMigration: last.lastAppliedMigration,
        });
        return last;
      }
      if (this.clock().getTime() >= deadline)
        throw new Error(
          `Intelligence did not report ${manifest.version} at migration ${manifest.compatibility.database.to} in time (it reports ${last?.version ?? "nothing"} at ${last?.lastAppliedMigration ?? "no migration"})`,
        );
      await Bun.sleep(this.intelligencePollMs);
    }
  }

  // --- commands ------------------------------------------------------------------------------

  /** Runs the reply's commands; says whether there were any. */
  async handleCommands(commands: unknown[]) {
    // The signed desired state rides among the commands; it is not one to run.
    const { accepted, ignored } = await readCommands(
      commands,
      this.config.commandPublicKey,
      this.clock(),
    );
    if (!accepted.length && !ignored.length) return false;
    const { state } = await this.store.read();
    // Ids already handled, plus the ones taken in this reply: `state` is read once, so a repeated
    // id would otherwise look fresh again.
    const seen = new Set(state.handledCommands);
    const fresh = (id: string | null): id is string =>
      id !== null && !seen.has(id);
    for (const entry of ignored) {
      this.log("command ignored", { ...entry });
      // Only a command that was signed and has terminally expired is recorded: any other reason
      // (malformed, unknown, not yet issued) could otherwise use up an id a later, correctly
      // signed command still needs.
      if (!fresh(entry.id) || entry.reason !== "expired") continue;
      seen.add(entry.id);
      await this.markHandled(entry.id);
      await this.report(entry.id, false, `ignored: ${entry.reason}`);
    }
    for (const command of accepted) {
      if (!fresh(command.id)) continue;
      seen.add(command.id);
      await this.markHandled(command.id);
      this.log("command", { id: command.id, kind: command.kind });
      try {
        await this.execute(command);
      } catch (error) {
        await this.report(
          command.id,
          false,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return true;
  }

  private markHandled(id: string) {
    return this.updateState((state) => {
      state.handledCommands = [...state.handledCommands, id].slice(-200);
    });
  }

  private async report(commandId: string, ok: boolean, reason: string) {
    const result: CommandResult = {
      commandId,
      ok,
      reason: reason.slice(0, 2048),
      finishedAt: this.clock().toISOString(),
    };
    try {
      await this.client.result(result);
    } catch (error) {
      this.log("command result not delivered", {
        commandId,
        error: String(error),
      });
    }
  }

  private async execute(command: Command) {
    if (
      !upgradesOn(this.config) &&
      (command.kind === "pause" ||
        command.kind === "resume" ||
        command.kind === "rollback")
    ) {
      await this.report(
        command.id,
        false,
        `upgrades are not set up: ${UPGRADES_NOT_SET_UP}`,
      );
      return;
    }
    switch (command.kind) {
      case "pause": {
        const release = await this.flux.helmRelease();
        const suspend = release?.spec.suspend !== true;
        if (suspend) await this.flux.setHelmReleaseSuspended(true);
        await this.updateState((state) => {
          state.paused = true;
          if (suspend) state.suspendedByAgent = true;
        });
        await this.report(
          command.id,
          true,
          "paused: no upgrades until resumed",
        );
        return;
      }
      case "resume": {
        const { state, journal } = await this.store.read();
        if (
          state.suspendedByAgent &&
          // The platform's switch off still holds it (design 3.2).
          !state.suspendedBySwitch &&
          !journalBlocks(journal) &&
          (await this.flux.pinnedDigest())
        )
          await this.flux.setHelmReleaseSuspended(false);
        await this.updateState((next) => {
          next.paused = false;
          next.suspendedByAgent = false;
        });
        await this.report(command.id, true, "resumed");
        return;
      }
      case "restart":
        if (this.operation) throw new Error("an upgrade is running");
        await this.restart(command.args.workload);
        await this.report(command.id, true, "restarted");
        return;
      case "rollback":
        await this.rollback(command);
        return;
      case "support-bundle":
        await this.supportBundle(command);
        return;
    }
  }

  private async restart(workload: unknown) {
    const target = productTarget(this.config);
    const selector = `app.kubernetes.io/instance=${target.release}`;
    if (
      workload !== undefined &&
      (typeof workload !== "string" || !WORKLOAD.test(workload))
    )
      throw new Error("restart: workload must be a workload name");
    const workloads: { kind: Kind; name: string }[] = [];
    for (const kind of [DEPLOYMENT, STATEFUL_SET]) {
      const items = await this.kube.list<{ metadata: { name: string } }>(
        target.namespace,
        kind,
        selector,
      );
      for (const item of items)
        if (workload === undefined || item.metadata.name === workload)
          workloads.push({ kind, name: item.metadata.name });
    }
    if (!workloads.length)
      throw new Error(
        `restart: no workload of release ${target.release} named ${workload ?? "(any)"}`,
      );
    const now = this.clock();
    for (const { kind, name } of workloads)
      await this.cluster.restart(target.namespace, kind, name, now);
    for (const { kind, name } of workloads)
      await this.cluster.waitForRollout(
        target.namespace,
        kind,
        name,
        PROMOTION_TIMEOUT_SECONDS,
      );
  }

  /** Back to the previous release, only when the current release's policy says restart-previous. */
  async rollback(command: Command) {
    const { state, journal } = await this.store.read();
    if (!state.accepted) throw new Error("no release has been accepted yet");
    const current = parseReleaseManifest(JSON.parse(state.accepted.manifest));
    if (current.upgrade.recovery !== "restart-previous") {
      await this.report(command.id, false, ROLLBACK_REFUSED_REASON);
      return;
    }
    if (journalBlocks(journal))
      throw new Error("recovery-required: a person must recover first");
    if (!state.previous) throw new Error("no previous release to return to");
    if (this.operation) throw new Error("an upgrade is running");
    const previous = state.previous;
    const manifest = parseReleaseManifest(JSON.parse(previous.manifest));
    const from = state.accepted;
    this.start(previous.version, async () => {
      try {
        const target = {
          ...productTarget(this.config),
          timeoutSeconds: PROMOTION_TIMEOUT_SECONDS,
        };
        await runPromotion({
          target,
          cluster: this.cluster,
          candidate: manifest,
          journal: this.newJournal(from.version, previous.version),
          save: (entry) => this.saveJournal(entry),
          before: await this.cluster.serverDeployment(target),
          quiesce: false,
          freshBackup: false,
          backup: async () => {},
          apply: () => this.applyRelease(previous, manifest),
          declaredSuspension: async () => new Set(),
          accepted: async () => {
            await this.updateState((next) => {
              next.accepted = previous;
              next.previous = null;
              next.rolledBackFrom = from.version;
            });
          },
        });
        await this.report(
          command.id,
          true,
          `rolled back to ${previous.version}`,
        );
      } catch (error) {
        await this.report(
          command.id,
          false,
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    });
  }

  /** A redacted support bundle written to the customer's own storage. Never uploaded. */
  private async supportBundle(command: Command) {
    const operation = operationId(this.clock());
    void (async () => {
      try {
        await runJob(this.kube, this.agent.jobs.supportBundle, operation, 1800);
        await this.report(
          command.id,
          true,
          `written to the ${this.config.supportBundle.pvc} volume as openbot-${operation}.tar.gz; nothing was uploaded`,
        );
      } catch (error) {
        await this.report(
          command.id,
          false,
          error instanceof KubeApiError ? error.message : String(error),
        );
      }
    })();
  }
}
