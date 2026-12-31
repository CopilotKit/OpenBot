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
 * in `recovery-required`, which blocks every further upgrade until a person clears it, or until the
 * release it was moving to turns out to run after all (`takeUp`).
 */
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
  DESIRED_STATE_KIND,
  type DesiredState,
  type HeldManifest,
  type MaintenanceWindow,
  ROLLBACK_REFUSED_REASON,
  readCommands,
  readDesiredState,
  releaseManifestDigest,
  type SignedDesiredState,
  type TrustedCommandKeys,
  type UpgradeState,
} from "../../shared/management-contract";
import {
  parseReleaseManifest,
  planUpgrade,
  type ReleaseManifest,
} from "../../shared/release-manifest";
import { BackupTargetRefused, confirmBackupTarget } from "./backup-target";
import type { CertificateRenewal } from "./certificate-renewal";
import type { ManagementClient } from "./client";
import { AgentCluster } from "./cluster";
import {
  applyCommandKeys,
  type CommandKeyState,
  configuredKeys,
  trustedKeys,
} from "./command-keys";
import { heartbeatIntervalMs, type ReadyAgent, upgradesOn } from "./config";
import {
  ChartRefused,
  Flux,
  type FluxView,
  gaveUpOn,
  pinnedOf,
  ready,
  SIGNATURE_CHECK_SECONDS,
  stalled,
} from "./flux";
import { operationId, runJob } from "./jobs";
import {
  DEPLOYMENT,
  type Kind,
  type Kube,
  KubeApiError,
  POD,
  STATEFUL_SET,
} from "./kube";
import { internalStatusPins } from "./pins";
import {
  type AgentJournal,
  agentUpgradeTarget,
  fillAgentUpgradeJob,
  isAgentJournal,
  jobVerdict,
} from "./self-upgrade";
import {
  type AcceptedRelease,
  type AgentState,
  type AskedJournal,
  type CommandLedger,
  HANDLED_COMMANDS_MAX,
  journalBlocks,
  StateStore,
  withoutExpired,
} from "./state";
import {
  collectHeartbeat,
  internalIdentity,
  type ProductWorkloads,
  productTarget,
  readIdentity,
} from "./status";
import { heldIntervalMs, heldManagementUrl } from "./trial";
import type { UsageReporter } from "./usage";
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
  /** Whether the ledger already says commands must name this install, so it is written once. */
  private boundCommands = false;
  /** Why the trusted command keys could not be read, if they could not; logged when it changes. */
  private keysRefusal: string | null = null;
  /** Renews the install's client certificate before it expires (certificate-renewal.ts). */
  renewal?: CertificateRenewal;
  /** Reports for an install on a trial licence, where this agent is the one that does (usage.ts). */
  usage?: UsageReporter;
  private stateLock: Promise<unknown> = Promise.resolve();
  /** What the server last said of itself. Kept while it doesn't answer: a trial stays one. */
  private identity: ReleaseIdentity | null = null;
  /** The release `takeUp` found running and healthy at the check-in before this one, and at this one. */
  private healthyBefore: string | null = null;
  private healthyNow: string | null = null;
  /** Why a release that stopped is not taken as accepted, for the status. */
  private notTaken: string | null = null;
  /** The release whose last attempt was undone, and when. */
  private lastFailure: { digest: string; at: number; error: string } | null =
    null;
  /** The chart Flux last refused for its signature, and when: not checked again at once. */
  private refusedChart: { digest: string; at: number; message: string } | null =
    null;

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
  }

  private get config() {
    return this.agent.config;
  }

  /** On a trial the heartbeats go to CopilotKit, whatever address this agent was given (trial.ts). */
  private heard(identity: ReleaseIdentity) {
    this.identity = identity;
    const url = heldManagementUrl(identity, this.config.managementUrl);
    if (this.client.holdTo(url))
      this.log(
        url
          ? "this OpenBot is on a trial license, so the agent reports to CopilotKit's own address"
          : "this OpenBot is no longer on a trial license, so the agent reports to the address it was given",
        { managementUrl: url ?? this.config.managementUrl },
      );
  }

  /** Until the next heartbeat, before jitter: the config's interval, or a trial's if that is sooner. */
  intervalMs() {
    const configured = heartbeatIntervalMs(this.config);
    return this.identity
      ? heldIntervalMs(this.identity, configured)
      : configured;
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
    const why = this.notTaken ? ` (${this.notTaken.slice(0, 512)})` : "";
    const line =
      upgradeState === "recovery-required"
        ? `recovery-required: ${journal?.error ?? "a promotion stopped"}`.slice(
            0,
            2048 - why.length,
          ) + why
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
    TickView & {
      desired: () => AcceptedDesiredState | null;
      commandKeys: () => CommandKeyState;
    }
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
    // In a row: a check-in that fails, or doesn't get as far as `takeUp`, starts the count again.
    this.healthyBefore = this.healthyNow;
    this.healthyNow = null;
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
    const read: { workloads?: ProductWorkloads } = {};
    const heartbeat = await collectHeartbeat({
      config: this.config,
      kube: this.kube,
      cluster: this.cluster,
      helmRelease: view.flux?.helmRelease ?? null,
      upgrade: this.upgradeStatus(view),
      acceptedVersion: view.state.accepted?.version ?? null,
      onWorkloads: (workloads) => {
        read.workloads = workloads;
      },
      onIdentity: (identity) => this.heard(identity),
    });
    // Before the heartbeat, so the heartbeat already goes with a renewed certificate. Never in the
    // heartbeat's way: the certificate it renews from is still valid.
    await this.renewal?.renewIfDue();
    const reply = await this.client.heartbeat(
      heartbeat,
      this.held?.sha256 ?? null,
      // Only an agent that moves its own release asks for the release's agent chart.
      this.agent.selfUpgrade?.config.chartVersion ?? null,
    );
    // Only once the service has answered, so one that can't be reached costs nothing more. Not waited
    // for: a report never holds up a heartbeat, a command or an upgrade.
    if (read.workloads) void this.usage?.report(read.workloads);
    // The window and the pause come from the signed desired state too; with none, nothing moves.
    const keys = await this.trusted(view.commandKeys);
    const { signed, keys: after } = await this.signedDesired(
      reply.commands,
      view.desired,
      keys,
      view.commandKeys,
    );
    this.serviceWindow = signed?.window ?? null;
    this.servicePaused = signed?.paused ?? false;
    // A key the desired state staged or revoked counts for the commands in the same reply.
    const handled = await this.handleCommands(reply.commands, after);
    // A command may have changed the state or the HelmRelease (a pause, a resume): read again.
    await this.reconcile(signed, handled ? undefined : view);
  }

  /**
   * The reply's signed desired state when the agent may act on it (readDesiredState), keeping its
   * counter when it is newer; null, logged and reported in the heartbeat, when it is refused.
   */
  private async signedDesired(
    commands: unknown[],
    last: () => AcceptedDesiredState | null,
    keys: TrustedCommandKeys,
    keyState: () => CommandKeyState,
  ): Promise<{ signed: SignedDesiredState | null; keys: TrustedCommandKeys }> {
    let reason: string;
    try {
      const reading = await readDesiredState(commands, {
        keys,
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
        // The service's cut-over: from here on, a command must name this install.
        if (reading.signed.boundCommands) await this.keepBoundCommands();
        this.refusal = null;
        // Keys are staged and revoked only by a desired state that names the key that signed it.
        const after =
          reading.signed.commandKeys && reading.signed.keyId
            ? await this.keepCommandKeys(
                reading.signed.commandKeys,
                reading.signed.keyId,
                keyState,
              )
            : null;
        return { signed: reading.signed, keys: after ?? keys };
      }
      reason = reading.reason;
    } catch (error) {
      this.held = null;
      reason = `the last one accepted could not be read or kept: ${error instanceof Error ? error.message : error}`;
    }
    if (reason !== this.refusal) this.log("desired state refused", { reason });
    this.refusal = reason;
    return { signed: null, keys };
  }

  /**
   * The command keys the agent trusts now (command-keys.ts). When they cannot be read (a
   * command-keys.json that does not parse, or a configured key under another id), none: a revoked
   * key must never be trusted again for want of the list that revoked it.
   */
  private async trusted(
    keyState: () => CommandKeyState,
  ): Promise<TrustedCommandKeys> {
    try {
      const keys = await trustedKeys(this.config, keyState());
      this.keysRefusal = null;
      return keys;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (reason !== this.keysRefusal)
        this.log("command keys could not be read: nothing signed is trusted", {
          reason,
        });
      this.keysRefusal = reason;
      return { keys: new Map(), acceptUnkeyed: false };
    }
  }

  /**
   * Keeps the keys a signed desired state staged and the ids it revoked; the trusted keys after
   * that, or null when nothing changed.
   */
  private async keepCommandKeys(
    published: NonNullable<SignedDesiredState["commandKeys"]>,
    signedBy: string,
    keyState: () => CommandKeyState,
  ): Promise<TrustedCommandKeys | null> {
    const { state, changes } = await applyCommandKeys(
      keyState(),
      published,
      signedBy,
      await configuredKeys(this.config),
    );
    if (changes.length === 0) return null;
    await this.store.updateCommandKeys(() => state);
    for (const change of changes) this.log("command key", { change });
    return this.trusted(() => state);
  }

  /** Runs forever: a heartbeat every interval (a minute unless the config says otherwise) with up
   * to 10% jitter. */
  async loop(signal?: AbortSignal) {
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
      await Bun.sleep(this.intervalMs() * jitter);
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
    this.notTaken = null;
    if (this.operation) return;
    if (!signed) {
      this.message = `desired state refused: ${this.refusal ?? "none was signed"}`;
      this.notTaken = this.message;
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
    // A stopped upgrade goes no further than `takeUp`, and the agent's own is never a product release.
    const stopped = journalBlocks(journal);
    if (stopped && isAgentJournal(journal)) return;
    if (state.paused || signed.paused) return;
    if (view.suspendedByPerson) return;
    const desired = signed.desired;
    if (!desired) {
      this.message = null;
      return;
    }
    let candidate: { manifest: ReleaseManifest; digest: string };
    try {
      candidate = await this.desiredRelease(desired);
    } catch (error) {
      this.message = `desired release refused: ${error instanceof Error ? error.message : error}`;
      if (stopped) this.notTaken = this.message;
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
    const release: AcceptedRelease = {
      version: desired.version,
      manifest: desired.releaseManifest,
      digest: candidate.digest,
    };
    if (await this.takeUp(release, candidate.manifest, view)) return;
    if (stopped) return;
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
    if (!state.accepted) {
      await this.firstRelease(release, candidate.manifest, state, view.flux);
      return;
    }
    const current = parseReleaseManifest(JSON.parse(state.accepted.manifest));
    const plan = this.plan(current, candidate.manifest);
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

  /** Whether the release policy lets `current` move to `candidate`. */
  private plan(current: ReleaseManifest, candidate: ReleaseManifest) {
    return planUpgrade(
      {
        manifest: current,
        sourceKind: "stock",
        launcherApi: current.compatibility.launcherApi,
        configSchema: current.compatibility.configSchema,
        extensionApi: current.compatibility.extensionApi,
        intelligenceCapabilities:
          current.compatibility.intelligenceCapabilities,
      },
      candidate,
      {
        distributionId: current.distribution.id,
        repository: current.distribution.repository,
        channel: current.distribution.channel,
      },
    );
  }

  /**
   * AN UPGRADE THAT STOPPED HERE AND FINISHED WITHOUT THE AGENT. Flux goes on trying a chart whose
   * render failed, so the release can be running and healthy while the agent's record still names the
   * one before it. Every later upgrade then stops, because the server isn't the recorded release, and
   * removing journal.json alone doesn't change that.
   *
   * So the record is brought in line with what runs, as Argo CD calls an application Synced by its live
   * state, whoever synced it (https://argo-cd.readthedocs.io/en/stable/core_concepts/), and Flux marks
   * a release Ready once it finds it in sync, after a failed attempt too
   * (https://fluxcd.io/flux/components/helm/helmreleases/). Only for the signed desired release that
   * Flux is already pinned to, and only once `runs` finds nothing against it at two check-ins in a row.
   * Nothing in the cluster is changed: the agent writes its own state and journal.
   *
   * Returns whether there is nothing more to do at this check-in. False where the release isn't
   * what runs, for the usual steps to go on.
   */
  private async takeUp(
    release: AcceptedRelease,
    manifest: ReleaseManifest,
    { state, journal, flux }: TickView,
  ) {
    const from = state.accepted;
    if (!from || from.digest === release.digest) return false;
    const stopped = journalBlocks(journal);
    if (!flux) {
      const why = `whether ${release.version} runs could not be read from Flux`;
      this.message = why;
      this.notTaken = why;
      return true;
    }
    if (pinnedOf(flux.ociRepository) !== release.digest) {
      this.notTaken = `Flux isn't on ${release.version}, the release signed for now`;
      return false;
    }
    const found = await this.runs(from, release, manifest, flux);
    if (found.against) {
      const why =
        this.askedAndFailed(release, journal, flux) ??
        (found.fluxGaveUp
          ? await this.askFluxOnce(from, release, manifest, journal, flux)
          : `${release.version} is not recorded as accepted: ${found.against}`);
      this.notTaken = why;
      // Not what runs, and nothing stopped: an upgrade like any other.
      if (!found.running && !stopped) return false;
      this.message = why;
      return true;
    }
    this.healthyNow = release.digest;
    if (this.healthyBefore !== release.digest) {
      const why = `${release.version} is running and healthy; recorded as accepted if it still is at the next check-in`;
      this.message = why;
      this.notTaken = why;
      return true;
    }
    // The stopped upgrade's own journal goes on only when it was to this release: a person can have
    // moved Flux on to another one since, and that one's record must not name this one.
    const own =
      journal &&
      stopped &&
      journal.fromVersion === from.version &&
      journal.toVersion === release.version;
    const stoppedOn = stopped
      ? `. The upgrade${own ? "" : ` to ${journal?.toVersion}`} had stopped: ${journal?.error ?? "no reason was kept"}`
      : "";
    const note = `${release.version} was already running and healthy, so the agent recorded it as accepted without upgrading anything${stoppedOn}`;
    const { error: _stoppedOn, ...rest } = own
      ? journal
      : this.newJournal(from.version, release.version);
    // The journal first: stopped between the two, the next check-ins find the same and finish it.
    await this.store.saveJournal({
      ...rest,
      databaseMayHaveChanged: true,
      phase: "accepted",
      warnings: [...(rest.warnings ?? []), note],
    });
    await this.recordAccepted(release);
    this.message = null;
    this.log("recorded a release that was already running as accepted", {
      from: from.version,
      to: release.version,
      stoppedOn: stopped ? journal?.error : undefined,
    });
    return true;
  }

  /**
   * EVERY SERVER RUNS THE RELEASE AND IS HEALTHY, AND FLUX HAS GIVEN UP ON IT: the servers came up
   * after Flux stopped waiting. Flux then never tries again by itself, and Helm's last steps may not
   * have run, so the release is not accepted as it is. Flux is asked, once, to run the same upgrade
   * again. That is the only thing the agent changes, and `takeUp` still wants Flux to say Ready, and
   * two healthy check-ins, before it records anything.
   *
   * Once per release: the journal keeps the request's token before it is sent, and one that can't be
   * kept isn't sent. An agent that stopped between the two sends that same token, which Flux acts on
   * once however often it is sent. Only inside the
   * maintenance window, and only for the failure of the upgrade the journal is about (or, where a
   * person removed the journal, of the upgrade from the accepted release). Never while paused,
   * suspended or rolled back: `reconcile` stops before this.
   *
   * Returns what the status says.
   */
  private async askFluxOnce(
    from: AcceptedRelease,
    release: AcceptedRelease,
    manifest: ReleaseManifest,
    journal: PromotionJournal | null,
    { helmRelease }: FluxView,
  ) {
    const running = `every server runs ${release.version} and is healthy, but Flux gave up on it before they were`;
    const waiting = `${running}. The agent asked Flux once to run it again and is waiting for its answer`;
    const byHand = this.resetByHand();
    const said = helmRelease ? ready(helmRelease)?.message : undefined;
    const asked = (journal as AskedJournal | null)?.fluxReset;
    const earlier = asked?.digest === release.digest ? asked.token : undefined;
    const sent =
      helmRelease?.metadata.annotations?.["reconcile.fluxcd.io/resetAt"];
    if (earlier && sent && Date.parse(sent) >= Date.parse(earlier))
      return waiting;
    if (!helmRelease || !gaveUpOn(helmRelease, release.digest))
      return `${running}. Flux tried this release more than once, or with other values, so the agent doesn't ask it again. Look at what Flux says, then run: ${byHand}`;
    if (
      journalBlocks(journal) &&
      (journal?.fromVersion !== from.version ||
        journal.toVersion !== release.version)
    )
      return `${running}, and the upgrade that stopped was another one`;
    try {
      if (
        !(await this.flux.pinned(
          this.pinsFor(manifest) as unknown as Record<string, unknown>,
        ))
      )
        return `${running}, and the values Flux reads aren't the ones the agent gave it for this release`;
      if (!this.insideWindow())
        return `${running}. The agent asks Flux once to run it again when the maintenance window opens`;
      const token = earlier ?? new Date().toISOString();
      const noted: AskedJournal = {
        ...(journal && journalBlocks(journal)
          ? journal
          : {
              ...this.newJournal(from.version, release.version),
              phase: "recovery-required",
              databaseMayHaveChanged: true,
              error: `Flux could not apply the release: ${said ?? "it gave no reason"}`,
            }),
        fluxReset: { digest: release.digest, token },
      };
      await this.store.saveJournal(noted);
      this.log("asking Flux once to run a release it gave up on again", {
        release: release.version,
        token,
      });
      await this.flux.resetRelease(token);
      return waiting;
    } catch (error) {
      return `${running}, and the agent couldn't ask Flux to run it again: ${error instanceof Error ? error.message : error}. Run: ${byHand}`;
    }
  }

  /** The one request `askFluxOnce` made for `release` was answered, and Flux gave up again: what the
   * status says then, with what a person does. Null otherwise. */
  private askedAndFailed(
    release: AcceptedRelease,
    journal: PromotionJournal | null,
    { helmRelease }: FluxView,
  ) {
    const asked = (journal as AskedJournal | null)?.fluxReset;
    const handled = helmRelease?.status?.lastHandledResetAt;
    if (
      asked?.digest !== release.digest ||
      !helmRelease ||
      // A person's own reset, later than the agent's, is an answer too.
      handled === undefined ||
      Date.parse(handled) < Date.parse(asked.token) ||
      !stalled(helmRelease)
    )
      return null;
    return `the agent asked Flux once to run ${release.version} again, and that failed too. It won't ask again. Fix what Flux names, then run: ${this.resetByHand()}. Flux says: ${ready(helmRelease)?.message ?? "no reason"}`;
  }

  private resetByHand() {
    return `flux reconcile helmrelease ${this.config.product.helmRelease} -n ${this.config.agentNamespace} --reset`;
  }

  /**
   * What speaks against `release` being what runs, whole and healthy, or null; and whether its image
   * is what the server runs at all. Whatever can't be read speaks against it. `fluxGaveUp`: nothing
   * does but Flux, whose attempt at this very chart failed.
   */
  private async runs(
    from: AcceptedRelease,
    release: AcceptedRelease,
    manifest: ReleaseManifest,
    { helmRelease }: FluxView,
  ): Promise<{
    running: boolean;
    against: string | null;
    fluxGaveUp?: boolean;
  }> {
    let running = false;
    const no = (against: string) => ({ running, against });
    try {
      const target = productTarget(this.config);
      const server = await this.cluster.serverDeployment(target);
      verifyDeployment(server, manifest, true);
      running = true;
      if (needsQuiescing(manifest))
        return no("it declares downtime, so a person finishes it");
      const plan = this.plan(
        parseReleaseManifest(JSON.parse(from.manifest)),
        manifest,
      );
      if (!plan.allowed) return no(plan.reasons.join("; "));
      const condition = helmRelease ? ready(helmRelease) : undefined;
      const onIt =
        helmRelease !== null &&
        helmRelease.spec.suspend !== true &&
        helmRelease.status?.observedGeneration ===
          helmRelease.metadata.generation &&
        helmRelease.status?.lastAttemptedRevisionDigest === release.digest;
      const notReady = `Flux doesn't say it is Ready (${condition?.reason ?? "no Ready condition"}: ${condition?.message ?? ""})`;
      const gaveUp =
        onIt && condition?.status === "False" && stalled(helmRelease);
      if (!onIt || (condition?.status !== "True" && !gaveUp))
        return no(notReady);
      if (!(await this.cluster.serverRolledOut(target)))
        return no("the server's rollout isn't finished");
      const identity = await readIdentity(this.config, this.cluster);
      if (!identity) return no("no server says which release it is");
      if (!identityMatches(identity, manifest))
        return no(`the server says it is ${identity.version ?? "unknown"}`);
      if (gaveUp) return { ...no(notReady), fluxGaveUp: true };
      return { running, against: null };
    } catch (error) {
      return no(error instanceof Error ? error.message : String(error));
    }
  }

  /** A release accepted after another: that one is then the release a signed rollback goes back to. */
  private recordAccepted(release: AcceptedRelease) {
    return this.updateState((state) => {
      state.previous = state.accepted;
      state.accepted = release;
      state.rolledBackFrom = null;
    });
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
        this.install(release, manifest, "install", true),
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

  /**
   * First install, or taking over a running release that already is the desired one. `retry`: the
   * agent's own first install failed and a person cleared it, so the failed release is uninstalled
   * first when it never once deployed (Flux.uninstallNeverDeployed says why), and this is an install
   * again. Only here, right before the retry: with none, the failure stays as it was for a person.
   */
  private async install(
    release: AcceptedRelease,
    manifest: ReleaseManifest,
    mode: "install" | "adopt",
    retry = false,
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
      if (retry && (await this.flux.uninstallNeverDeployed()))
        this.log(
          "uninstalled the failed first install before installing again",
          {
            to: release.version,
          },
        );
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
        await this.recordAccepted(release);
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

  // --- commands ------------------------------------------------------------------------------

  /**
   * Runs the reply's commands; says whether there were any. A command runs only when it is signed,
   * for this install (`readCommands`), and its id is not one already handled: ids are kept until
   * their command expires (commands.json), and after that the command's expiry refuses it, so no
   * command runs twice in its lifetime however many come after it.
   */
  async handleCommands(commands: unknown[], keys?: TrustedCommandKeys) {
    if (
      !commands.some(
        (value) =>
          !(
            value &&
            typeof value === "object" &&
            (value as { kind?: unknown }).kind === DESIRED_STATE_KIND
          ),
      )
    )
      return false;
    let ledger: CommandLedger;
    try {
      ledger = withoutExpired(await this.store.readLedger(), this.clock());
    } catch (error) {
      // Without the ids already handled, any command could be a replay: none runs.
      this.log("commands refused: the handled commands could not be read", {
        error: String(error),
      });
      return false;
    }
    // The signed desired state rides among the commands; it is not one to run.
    const { accepted, ignored } = await readCommands(commands, {
      keys:
        keys ?? (await this.trusted((await this.store.snapshot()).commandKeys)),
      installId: this.config.installId,
      requireInstall: ledger.boundCommands,
      now: this.clock(),
    });
    if (!accepted.length && !ignored.length) return false;
    const { state } = await this.store.read();
    // Ids already handled, plus the ones taken in this reply: both are read once, so a repeated id
    // would otherwise look fresh again. `handledCommands` is the list agents before the ledger kept.
    const seen = new Set([
      ...state.handledCommands,
      ...ledger.handled.map((entry) => entry.id),
    ]);
    const fresh = (id: string | null): id is string =>
      id !== null && !seen.has(id);
    for (const entry of ignored) {
      this.log("command ignored", { ...entry });
      // Only a command that was signed and has terminally expired is recorded: any other reason
      // (malformed, unknown, not yet issued, another install's) could otherwise use up an id a
      // later, correctly signed command still needs.
      if (!fresh(entry.id) || entry.reason !== "expired") continue;
      seen.add(entry.id);
      await this.markHandled(entry.id, null);
      await this.report(entry.id, false, `ignored: ${entry.reason}`);
    }
    for (const command of accepted) {
      if (!fresh(command.id)) continue;
      seen.add(command.id);
      try {
        await this.markHandled(command.id, command.expiresAt);
      } catch (error) {
        // Not kept, so not run: a command whose id could not be kept could be run again.
        this.log("command refused", { id: command.id, error: String(error) });
        await this.report(
          command.id,
          false,
          `refused: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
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

  /**
   * Keeps a handled command's id: in the ledger until the command expires (`expiresAt`; null for
   * one already expired, which its expiry refuses), and in state.json's last 200, which an agent
   * from before the ledger reads if it is ever put back. Throws, before anything runs, when the
   * ledger is full of ids still in force.
   */
  private async markHandled(id: string, expiresAt: string | null) {
    if (expiresAt !== null)
      await this.store.updateLedger((ledger) => {
        if (ledger.handled.length >= HANDLED_COMMANDS_MAX)
          throw new Error(
            `${HANDLED_COMMANDS_MAX} commands handled are still in force; try again once some expire`,
          );
        ledger.handled.push({ id, expiresAt });
      }, this.clock());
    await this.updateState((state) => {
      state.handledCommands = [...state.handledCommands, id].slice(-200);
    });
  }

  /** Sets, for good, that commands must name this install, once a signed desired state says so. */
  private async keepBoundCommands() {
    if (this.boundCommands) return;
    await this.store.updateLedger((ledger) => {
      ledger.boundCommands = true;
    }, this.clock());
    this.boundCommands = true;
    this.log("commands must now name this install");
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
