/**
 * The two Flux objects that install the product, which the agent creates and steers: the
 * OCIRepository, pinned to an exact chart digest (never a tag or a range), and the HelmRelease that
 * installs from it with Flux's automatic remediation off.
 *
 * THE AGENT CREATES THEM, NOT THE CHART. Helm 4's `--wait` waits for every object in a release to
 * report ready, and these report the product's state, not the agent's: a suspended OCIRepository
 * that has never been reconciled keeps the observedGeneration -1 its CRD defaults to, and a failed
 * product install leaves the HelmRelease Stalled. In the chart's release either one failed
 * `helm install --wait` and `helm upgrade --wait` of the agent chart (the pause among them, whose
 * hook then never ran). So the chart hands the agent their settings and the agent applies them.
 *
 * The agent creates a missing object (suspended on a placeholder digest until the management service
 * names a version, unless the chart gave a first pin) and brings an existing one to the chart's
 * settings: at start, and afterwards whenever the objects a heartbeat reads anyway have drifted from
 * them. An object already at its settings is not written. It never changes an existing object's
 * `spec.ref.digest` or `spec.suspend` there: those move only by a pin, a pause or a person.
 */
import type { AgentConfig } from "./config";
import { HELM_RELEASE, OCI_REPOSITORY } from "./kinds";
import { CONFIG_MAP, type Kube } from "./kube";

export const PLACEHOLDER_DIGEST = `sha256:${"0".repeat(64)}`;

interface Condition {
  type: string;
  status: string;
  reason?: string;
  message?: string;
  observedGeneration?: number;
}
export interface HelmRelease {
  metadata: {
    name: string;
    generation?: number;
    annotations?: Record<string, string>;
  };
  spec: { suspend?: boolean };
  status?: {
    observedGeneration?: number;
    conditions?: Condition[];
    lastAttemptedRevision?: string;
    lastAttemptedRevisionDigest?: string;
    /** The last `reconcile.fluxcd.io/requestedAt` value helm-controller acted on. */
    lastHandledReconcileAt?: string;
    /** The last `reconcile.fluxcd.io/resetAt` value helm-controller acted on. */
    lastHandledResetAt?: string;
    /** The digest of the values it last attempted. */
    lastAttemptedConfigDigest?: string;
    /** Newest first. `ociDigest` is the chart's, `configDigest` the values'. */
    history?: {
      chartName?: string;
      chartVersion?: string;
      appVersion?: string;
      digest?: string;
      status?: string;
      ociDigest?: string;
      configDigest?: string;
    }[];
  };
}
export interface OCIRepository {
  metadata: { name: string; generation?: number };
  spec: { suspend?: boolean; ref?: { digest?: string } };
  status?: {
    /** `url`: where source-controller serves the archive it pulled and verified, in the cluster. */
    artifact?: { revision?: string; digest?: string; url?: string };
    conditions?: Condition[];
    /** The last `reconcile.fluxcd.io/requestedAt` value source-controller acted on. */
    lastHandledReconcileAt?: string;
  };
}

export function ready(object: { status?: { conditions?: Condition[] } }) {
  return object.status?.conditions?.find(
    (condition) => condition.type === "Ready",
  );
}

/** Flux has used up its tries and makes no more by itself. */
export function stalled(release: HelmRelease) {
  return (
    release.status?.conditions?.some(
      ({ type, status, reason }) =>
        type === "Stalled" && status === "True" && reason === "RetriesExceeded",
    ) === true
  );
}

/**
 * Flux has given up on `digest`: it tried that chart once, with the values it still has, applied it,
 * and ran out of patience before the release was up (`RetriesExceeded`). It tries no more by itself,
 * however healthy the release becomes, until it is asked to reset
 * (https://fluxcd.io/flux/components/helm/helmreleases/#resetting-remediation-retries).
 *
 * Exactly one attempt in the history for this chart: a second one is another set of values, or a try
 * somebody has asked for already, and neither is the failure this is about.
 */
export function gaveUpOn(release: HelmRelease, digest: string) {
  const { status } = release;
  const attempts = (status?.history ?? []).filter(
    (attempt) => attempt.ociDigest === digest,
  );
  const [last] = status?.history ?? [];
  return (
    release.spec.suspend !== true &&
    status?.observedGeneration === release.metadata.generation &&
    status?.lastAttemptedRevisionDigest === digest &&
    ready(release)?.status === "False" &&
    stalled(release) &&
    attempts.length === 1 &&
    attempts[0] === last &&
    last?.status === "failed" &&
    last.configDigest !== undefined &&
    last.configDigest === status.lastAttemptedConfigDigest
  );
}

/** Flux's verdict on the chart's signature, when the OCIRepository checks one. */
function signatureCondition(object: { status?: { conditions?: Condition[] } }) {
  return object.status?.conditions?.find(
    (condition) => condition.type === "SourceVerified",
  );
}

/** Flux refused the chart because its signature does not verify with the keys it was given. */
function refusedForSignature(object: OCIRepository) {
  const conditions = [ready(object), signatureCondition(object)];
  return conditions.find(
    (condition) =>
      condition?.status === "False" && condition.reason === "VerificationError",
  );
}

/**
 * A chart whose signature Flux does not verify with the keys the chart gave it: unsigned, or signed
 * with another key. Nothing was touched for it.
 */
export class ChartRefused extends Error {
  constructor(
    readonly digest: string,
    readonly reason: string,
  ) {
    super(
      `the chart ${digest} is refused: its signature does not verify with this install's chart key (${reason})`,
    );
  }
}

/** How long Flux is given to pull a chart and check its signature. */
export const SIGNATURE_CHECK_SECONDS = 300;
/** How long helm-controller may take to uninstall a failed first install once its HelmRelease is deleted. */
export const UNINSTALL_SECONDS = 600;

/** Labels on both objects. The agent owns them; Helm's release annotations, left by a chart that
 * once rendered them, are taken off. */
const OWNED_METADATA = {
  labels: {
    "app.kubernetes.io/part-of": "openbot-agent",
    "app.kubernetes.io/managed-by": "openbot-agent",
  },
  annotations: {
    "meta.helm.sh/release-name": null,
    "meta.helm.sh/release-namespace": null,
  },
};

/** The OCIRepository's settings from the chart, without `ref` and `suspend`. A null removes the
 * field from an existing object (a JSON merge patch) and is left out of a new one. */
export function sourceSettings(config: AgentConfig) {
  const source = config.product.source;
  return {
    interval: "10m",
    url: source.url,
    // The chart archive as published, not unpacked.
    layerSelector: {
      mediaType: "application/vnd.cncf.helm.chart.content.v1.tar+gzip",
      operation: "copy",
    },
    insecure: source.insecure ? true : null,
    secretRef: source.pullSecret ? { name: source.pullSecret } : null,
    // The cloud's registry, signed in to with source-controller's workload identity.
    provider: source.provider ?? null,
    // Flux checks the chart's signature before Helm reads it.
    verify: source.verify
      ? {
          provider: source.verify.provider,
          secretRef: { name: source.verify.secretRef },
        }
      : null,
  };
}

/** The HelmRelease's settings from the chart, without `suspend`. */
export function releaseSettings(config: AgentConfig) {
  const { product } = config;
  const remediation = { retries: 0, remediateLastFailure: false };
  return {
    interval: "10m",
    chartRef: {
      kind: "OCIRepository",
      name: product.ociRepository,
      namespace: config.agentNamespace,
    },
    // The release runs AND is stored in the product's namespace, so plain `helm -n <namespace>`
    // sees the same release Flux manages (off level 2).
    releaseName: product.releaseName,
    targetNamespace: product.namespace,
    storageNamespace: product.namespace,
    // Impersonated for every Helm action: admin in the product namespace, nothing else.
    serviceAccountName: product.release.serviceAccountName,
    timeout: product.release.timeout,
    // NO AUTOMATIC REMEDIATION: a failed install or upgrade stays failed, for the agent to journal
    // as recovery-required and a person to clear. CLIENT-SIDE APPLY, as plain Helm does: under
    // server-side apply helm-controller owns every field, and after a disconnect a plain
    // `helm upgrade` stops on "conflicts with helm-controller".
    install: { serverSideApply: false, remediation },
    upgrade: { serverSideApply: "disabled", remediation },
    // The cluster is not corrected towards the chart between upgrades.
    driftDetection: { mode: "disabled" },
    // In the chart's order: the customer's sources, the product values management needs, then the
    // agent's pins last, so they win.
    valuesFrom: product.release.valuesFrom,
  };
}

function withoutNulls(value: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== null),
  );
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => same(item, b[index]))
    );
  if (isObject(a) && isObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => same(a[key], b[key]));
  }
  return a === b;
}

/**
 * Whether a JSON merge patch (RFC 7386) would change `target`: a null that removes a field that is
 * there, an object that differs below, or any other value that differs. Arrays are replaced whole.
 */
export function mergePatchChanges(target: unknown, patch: unknown): boolean {
  if (!isObject(patch)) return !same(target, patch);
  // An absent field is patched as an empty object, which the API server does not keep: only a
  // value set below it changes anything. A field of another kind is replaced.
  if (target !== undefined && !isObject(target)) return true;
  const object = (target ?? {}) as Record<string, unknown>;
  return Object.entries(patch).some(([key, value]) =>
    value === null
      ? object[key] !== undefined
      : mergePatchChanges(object[key], value),
  );
}

/** The product's two Flux objects as one heartbeat read them; null for one that is not there. */
export interface FluxView {
  helmRelease: HelmRelease | null;
  ociRepository: OCIRepository | null;
}

/** The digest a source is pinned to, unless it is the placeholder. */
export function pinnedOf(repository: OCIRepository | null) {
  const digest = repository?.spec.ref?.digest;
  return digest && digest !== PLACEHOLDER_DIGEST ? digest : null;
}

/**
 * The product's two Flux objects as the agent keeps them: for each, its settings (what an existing
 * object is brought to) and the whole object a missing one is created as. A new pair starts on the
 * chart's first pin, or suspended on the placeholder until the management service names a version.
 * The source first, because the release names it.
 */
export function productObjects(config: AgentConfig) {
  const { product, agentNamespace } = config;
  const pin = product.source.digest;
  const objects = [
    {
      resource: OCI_REPOSITORY,
      view: "ociRepository" as const,
      name: product.ociRepository,
      settings: sourceSettings(config) as Record<string, unknown>,
      first: { ref: { digest: pin ?? PLACEHOLDER_DIGEST }, suspend: !pin },
    },
    {
      resource: HELM_RELEASE,
      view: "helmRelease" as const,
      name: product.helmRelease,
      settings: releaseSettings(config) as Record<string, unknown>,
      first: { suspend: !pin },
    },
  ];
  return objects.map((object) => ({
    resource: object.resource,
    view: object.view,
    name: object.name,
    settings: object.settings,
    /** What an existing object is brought to: a JSON merge patch. */
    patch: { metadata: OWNED_METADATA, spec: object.settings },
    manifest: {
      apiVersion: object.resource.apiVersion,
      kind: object.resource.kind,
      metadata: {
        name: object.name,
        namespace: agentNamespace,
        labels: OWNED_METADATA.labels,
      },
      spec: { ...withoutNulls(object.settings), ...object.first },
    },
  }));
}

export class Flux {
  constructor(
    private readonly kube: Kube,
    private readonly config: AgentConfig,
  ) {}

  private get namespace() {
    return this.config.agentNamespace;
  }

  helmRelease() {
    return this.kube.get<HelmRelease>(
      this.namespace,
      HELM_RELEASE,
      this.config.product.helmRelease,
    );
  }

  ociRepository() {
    return this.kube.get<OCIRepository>(
      this.namespace,
      OCI_REPOSITORY,
      this.config.product.ociRepository,
    );
  }

  async pinnedDigest() {
    return pinnedOf(await this.ociRepository());
  }

  /** Both objects, read once for a heartbeat to share. */
  async view(): Promise<FluxView> {
    const [helmRelease, ociRepository] = await Promise.all([
      this.helmRelease(),
      this.ociRepository(),
    ]);
    return { helmRelease, ociRepository };
  }

  /** The OCIRepository the agent has Flux check a chart's signature with, beside the product's. */
  get signatureCheckName() {
    return `${this.config.product.ociRepository}-signature-check`;
  }

  /**
   * Has Flux check `digest`'s signature BEFORE anything is touched for it: no quiescing, no backup,
   * no pin. Flux's own verifier, with the chart's keys, registry and sign-in, on an OCIRepository of
   * its own (the product's stays where it is): the same check the product's source makes when it is
   * pinned, made first. Throws `ChartRefused` for a chart that is unsigned or signed with another
   * key, and an error when Flux does not finish the check in time. Returns at once when the chart
   * turns verification off (`verify: null`).
   *
   * The check object is suspended once it has answered, so it pulls nothing between upgrades.
   *
   * With `chart`, another chart from the same registry (the agent's own: self-upgrade.ts) is pulled
   * and checked the same way, with the product's keys and sign-in, on an OCIRepository of its own
   * (`chart.name`), and the source is returned once Flux has it: its artifact is the chart archive
   * Flux verified, which the agent's upgrade Job installs. Pulled even with verification off.
   */
  async checkSignature(
    digest: string,
    timeoutSeconds = SIGNATURE_CHECK_SECONDS,
    chart?: { name: string; url: string },
  ): Promise<OCIRepository | undefined> {
    const product = sourceSettings(this.config);
    const settings = chart ? { ...product, url: chart.url } : product;
    if (!settings.verify && !chart) return;
    const name = chart?.name ?? this.signatureCheckName;
    const spec = { ...settings, ref: { digest }, suspend: false };
    const live = await this.kube.get<OCIRepository>(
      this.namespace,
      OCI_REPOSITORY,
      name,
    );
    if (live)
      await this.kube.patch(this.namespace, OCI_REPOSITORY, name, {
        metadata: OWNED_METADATA,
        spec,
      });
    else
      await this.kube.create({
        apiVersion: OCI_REPOSITORY.apiVersion,
        kind: OCI_REPOSITORY.kind,
        metadata: {
          name,
          namespace: this.namespace,
          labels: OWNED_METADATA.labels,
        },
        spec: withoutNulls(spec),
      } as never);
    const token = new Date().toISOString();
    await this.kube.annotate(this.namespace, OCI_REPOSITORY, name, {
      "reconcile.fluxcd.io/requestedAt": token,
    });
    try {
      const deadline = Date.now() + timeoutSeconds * 1000;
      let last = "not checked yet";
      while (Date.now() < deadline) {
        const source = await this.kube.get<OCIRepository>(
          this.namespace,
          OCI_REPOSITORY,
          name,
        );
        const condition = source ? ready(source) : undefined;
        // Only an answer to this request about this spec counts: Ready's own observedGeneration
        // (Flux moves status.observedGeneration only on success) and the token it last handled.
        const current =
          source !== null &&
          condition !== undefined &&
          condition.observedGeneration === source.metadata.generation &&
          source.status?.lastHandledReconcileAt === token;
        if (source && condition)
          last = `${condition.reason ?? ""}: ${condition.message ?? ""}`;
        if (current && source) {
          const refused = refusedForSignature(source);
          if (refused)
            throw new ChartRefused(
              digest,
              refused.message ?? refused.reason ?? "",
            );
          if (
            condition.status === "True" &&
            (!settings.verify ||
              signatureCondition(source)?.status === "True") &&
            source.status?.artifact?.revision?.includes(digest)
          )
            return source;
        }
        await Bun.sleep(2_000);
      }
      throw new Error(
        `Flux did not finish checking the signature of the chart ${digest} in time: ${last}`,
      );
    } finally {
      await this.kube
        .patch(this.namespace, OCI_REPOSITORY, name, {
          spec: { suspend: true },
        })
        .catch(() => undefined);
    }
  }

  /**
   * Creates whichever of the two objects is missing and brings an existing one to the chart's
   * settings, leaving its digest and suspension as they are. An object already at its settings is
   * left alone: nothing is written. Given `view` (the objects a heartbeat has just read), it reads
   * nothing more. Returns the kinds it created and the ones it brought back to their settings.
   */
  async ensure(view?: FluxView) {
    const created: string[] = [];
    const updated: string[] = [];
    for (const object of productObjects(this.config)) {
      const live = view
        ? view[object.view]
        : await this.kube.get<object>(
            this.namespace,
            object.resource,
            object.name,
          );
      if (live) {
        if (!mergePatchChanges(live, object.patch)) continue;
        await this.kube.patch(
          this.namespace,
          object.resource,
          object.name,
          object.patch,
        );
        updated.push(object.manifest.kind);
        continue;
      }
      await this.kube.create(object.manifest as never);
      created.push(object.manifest.kind);
    }
    return { created, updated };
  }

  setHelmReleaseSuspended(suspend: boolean) {
    return this.kube.patch(
      this.namespace,
      HELM_RELEASE,
      this.config.product.helmRelease,
      { spec: { suspend } },
    );
  }

  /**
   * Uninstalls a release that has never once deployed, so the next attempt is an INSTALL: called
   * only right before the agent installs again after its own first install failed. Returns whether
   * it uninstalled. A release with any deployed (or since superseded) revision in its history is
   * never touched: a failed upgrade of a working install stays as it failed.
   *
   * WHY. Retried as it stands, a failed release is upgraded: helm-controller upgrades whenever the
   * chart or values changed or a person reset it (internal/reconcile/atomic_release.go, the failed
   * release's case), as Helm's own `upgrade --install` does. A first install that failed before any
   * object was made then runs the chart's pre-upgrade hooks against objects that do not exist yet:
   * 1.2.22's database-setup hook waited for a database server made only after it, and the agent's
   * recovery install never finished (13 Dec 2026). Uninstalled first, the retry is the install the
   * chart was written for, on any chart version. No install-remediation setting of Flux does this
   * only when a retry comes: remediation runs between retries of the same chart, never before a
   * changed one, and `remediateLastFailure` uninstalls even when nothing will retry, hiding the
   * failure a person should see (https://fluxcd.io/flux/components/helm/helmreleases/).
   *
   * HOW. The HelmRelease is deleted, and helm-controller uninstalls the release it manages as it goes
   * (not suspended: it skips the uninstall of a suspended one), then created again from the chart's
   * settings, for `pin` to move. What an uninstall keeps, a retry finds again: the bundled
   * database's volume (its StatefulSet retains its claims) and every Secret the charts'
   * generated-secrets hook made, which no release owns, so the same credentials.
   */
  async uninstallNeverDeployed(timeoutSeconds = UNINSTALL_SECONDS) {
    const release = await this.helmRelease();
    if (!release) return false;
    const deployed = (release.status?.history ?? []).some(
      (revision) =>
        revision.status === "deployed" || revision.status === "superseded",
    );
    if (deployed) return false;
    await this.setHelmReleaseSuspended(false);
    await this.kube.delete(
      this.namespace,
      HELM_RELEASE,
      this.config.product.helmRelease,
    );
    const deadline = Date.now() + timeoutSeconds * 1000;
    while (await this.helmRelease()) {
      if (Date.now() > deadline)
        throw new Error(
          `the failed first install's HelmRelease was not gone ${timeoutSeconds} s after it was deleted: helm-controller did not finish uninstalling it`,
        );
      await Bun.sleep(2_000);
    }
    await this.ensure();
    return true;
  }

  /** Writes the values the agent pins on top of the customer's: the image by digest and the
   * release's identity. The HelmRelease reads them last, so they win. */
  writePins(values: Record<string, unknown>) {
    return this.kube.apply({
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: {
        name: this.config.product.pinsConfigMap,
        namespace: this.namespace,
        labels: { "app.kubernetes.io/part-of": "openbot-agent" },
      },
      data: {
        "values.yaml": `${JSON.stringify(this.nested(values), null, 2)}\n`,
      },
    });
  }

  /**
   * Moves Flux to exactly `digest` and lets it install, then asks both controllers to act now.
   * Returns the request's token, which helm-controller reports back as `lastHandledReconcileAt`
   * once it has acted on it.
   *
   * When Flux last attempted this same digest and failed, the HelmRelease is also asked to reset
   * its failure counts (`resetAt`, with the same token as `requestedAt`, as `flux reconcile
   * helmrelease --reset` does). Remediation retries are 0, so after a failed install or upgrade
   * Flux tries the same chart and values again only on a reset: without it, putting back a digest
   * that already failed (a failed first install, once a person has fixed its cause) would leave
   * the release failed. https://fluxcd.io/flux/components/helm/helmreleases/#resetting-remediation-retries
   *
   * Only then. A new digest resets the counts by itself (the chart changed), and a reset sent with
   * it made helm-controller 1.7 run a failed upgrade a second time: right after the first attempt
   * failed, its next pass still saw the reset as unhandled, cleared the failure and upgraded again
   * (seen on EKS: two failed Helm revisions of the same chart, ten more minutes with the server
   * stopped and the release's hooks run again, and the agent waiting out its own timeout).
   */
  async pin(digest: string) {
    const before = await this.helmRelease();
    const failedOnThisDigest =
      before?.status?.lastAttemptedRevisionDigest === digest &&
      ready(before)?.status === "False";
    await this.kube.patch(
      this.namespace,
      OCI_REPOSITORY,
      this.config.product.ociRepository,
      { spec: { ref: { digest }, suspend: false } },
    );
    await this.setHelmReleaseSuspended(false);
    const token = new Date().toISOString();
    await this.kube.annotate(
      this.namespace,
      OCI_REPOSITORY,
      this.config.product.ociRepository,
      { "reconcile.fluxcd.io/requestedAt": token },
    );
    // Both in one change, so helm-controller never sees the request without the reset.
    await this.kube.annotate(
      this.namespace,
      HELM_RELEASE,
      this.config.product.helmRelease,
      {
        "reconcile.fluxcd.io/requestedAt": token,
        ...(failedOnThisDigest ? { "reconcile.fluxcd.io/resetAt": token } : {}),
      },
    );
    return token;
  }

  /**
   * Asks Flux to run the release it gave up on once more, as `flux reconcile helmrelease --reset`
   * does: both annotations in one change, with one token. Nothing else about it changes.
   */
  resetRelease(token: string) {
    return this.kube.annotate(
      this.namespace,
      HELM_RELEASE,
      this.config.product.helmRelease,
      {
        "reconcile.fluxcd.io/requestedAt": token,
        "reconcile.fluxcd.io/resetAt": token,
      },
    );
  }

  /** The pins as they stand, or undefined. */
  async pins(): Promise<unknown> {
    const map = await this.kube.get<{ data?: Record<string, string> }>(
      this.namespace,
      CONFIG_MAP,
      this.config.product.pinsConfigMap,
    );
    const text = map?.data?.["values.yaml"];
    return text === undefined ? undefined : JSON.parse(text);
  }

  /** `values` as `writePins` nests them for the product's chart. */
  private nested(values: Record<string, unknown>) {
    return this.config.product.chart === "bundle"
      ? { openbot: values }
      : values;
  }

  /** Whether the pins Flux reads are exactly `values`. */
  async pinned(values: Record<string, unknown>) {
    return same(
      await this.pins(),
      JSON.parse(JSON.stringify(this.nested(values))),
    );
  }

  /**
   * Waits until the HelmRelease has attempted `digest` and says whether that worked. Flux's
   * remediation is off, so a failed install or upgrade stays failed for a person to look at.
   *
   * With the token `pin` returned, only a status written after helm-controller acted on that
   * request counts: a digest put back after it failed shows the old failure until then.
   */
  async waitForRelease(digest: string, timeoutSeconds: number, token?: string) {
    const deadline = Date.now() + timeoutSeconds * 1000;
    let last = "";
    while (Date.now() < deadline) {
      const release = await this.helmRelease();
      const condition = release ? ready(release) : undefined;
      const attempted =
        release?.status?.lastAttemptedRevisionDigest === digest ||
        release?.status?.lastAttemptedRevision?.endsWith(digest);
      const current =
        release?.status?.observedGeneration === release?.metadata.generation &&
        (token === undefined ||
          release?.status?.lastHandledReconcileAt === token);
      last = condition
        ? `${condition.reason ?? ""}: ${condition.message ?? ""}`
        : "no Ready condition yet";
      // The product's source refused the chart's signature (its key changed after the check, say):
      // Helm never reads it, so there is nothing to wait for.
      const source = await this.ociRepository().catch(() => null);
      const refused =
        source?.spec.ref?.digest === digest
          ? refusedForSignature(source)
          : undefined;
      if (refused)
        throw new ChartRefused(digest, refused.message ?? refused.reason ?? "");
      if (attempted && current && condition?.status === "True") return;
      if (
        attempted &&
        current &&
        condition?.status === "False" &&
        /Failed|Stalled/.test(condition.reason ?? "")
      )
        throw new Error(`Flux could not apply the release: ${last}`);
      await Bun.sleep(5_000);
    }
    throw new Error(`Flux did not apply the release in time: ${last}`);
  }
}
