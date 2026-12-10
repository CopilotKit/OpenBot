/**
 * What the agent remembers, in one ConfigMap in its own namespace, so a restarted agent carries on
 * where it was and a person can read and clear it with kubectl:
 *
 *   state.json    the release it accepted (manifest and chart digest), the one before, whether
 *                 it is paused, which commands it has already run, and the version its own first
 *                 install went to while none has been accepted
 *   journal.json  the last promotion, in the promotion tool's journal format
 *   desired.json  the last signed desired state accepted: its install, counter and signature, so a
 *                 replayed older one is refused after a restart too (readDesiredState)
 *   platform.json the platform status last applied (platform mode): the update switch, the opt-out,
 *                 the revision and database identity, with when it was read (platform.ts)
 *
 * A journal in any phase other than `accepted` or `failed` means a promotion stopped after it may
 * have changed the database. Nothing more is upgraded until a person has recovered and removed
 * journal.json:
 *
 *   kubectl -n openbot-system patch configmap openbot-agent-state --type=json \
 *     -p '[{"op":"remove","path":"/data/journal.json"}]'
 */
import { z } from "zod";
import type { PromotionJournal } from "../../shared/kubernetes-promotion";
import type { AcceptedDesiredState } from "../../shared/management-contract";
import { CONFIG_MAP, type Kube } from "./kube";

const AcceptedDesired = z.strictObject({
  installId: z.uuid(),
  counter: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  signature: z.base64(),
});

function parseDesired(value: string | undefined) {
  return value ? AcceptedDesired.parse(JSON.parse(value)) : null;
}

/**
 * What the agent last read from the platform's internal status (platform mode), with when: used when
 * the platform cannot be read (design 2.4). With none, the switch reads as off.
 */
export const PlatformCache = z.strictObject({
  upgrades: z.enum(["on", "off"]).nullable(),
  optedOut: z.boolean(),
  revision: z.number().int().min(0),
  databaseIdentity: z.string().min(1).max(512),
  installId: z.uuid().nullable(),
  changedBy: z.string().max(512).nullable(),
  changedAt: z.string().max(64).nullable(),
  readAt: z.string().max(64),
});
export type PlatformCache = z.infer<typeof PlatformCache>;

const Release = z.strictObject({
  version: z.string(),
  /** The release manifest exactly as the management service sent it. */
  manifest: z.string(),
  /** The chart digest Flux was pinned to. */
  digest: z.string(),
});
export type AcceptedRelease = z.infer<typeof Release>;

const State = z.strictObject({
  accepted: Release.nullable(),
  previous: Release.nullable(),
  /** Paused by a signed command: nothing is upgraded until a signed resume. */
  paused: z.boolean(),
  /** The agent suspended the product's HelmRelease itself (pause), so resume may lift it. */
  suspendedByAgent: z.boolean(),
  /** A version rolled back from; not moved to again until the desired version changes. */
  rolledBackFrom: z.string().nullable(),
  /**
   * The version the agent's own first install went to, kept until a release is accepted. While it
   * is set and nothing is accepted, the product in the namespace is one the agent put there and
   * that never passed verification, so it holds no data to keep: once a person clears the journal,
   * the agent installs the desired release again rather than trying to adopt it.
   */
  firstInstall: z.string().nullable().default(null),
  /**
   * The agent suspended the product's HelmRelease because the platform's update switch is off
   * (platform mode), so turning it on again lifts the suspension unless something else holds it.
   */
  suspendedBySwitch: z.boolean().default(false),
  /** A set's members as last accepted, by name (set-upgrade.ts). */
  setAccepted: z.record(z.string(), Release).default({}),
  handledCommands: z.array(z.string()).max(200),
});
export type AgentState = z.infer<typeof State>;

export const EMPTY_STATE: AgentState = {
  accepted: null,
  previous: null,
  paused: false,
  suspendedByAgent: false,
  rolledBackFrom: null,
  firstInstall: null,
  suspendedBySwitch: false,
  setAccepted: {},
  handledCommands: [],
};

/** Phases after which another promotion may start. */
export function journalBlocks(journal: PromotionJournal | null) {
  return journal !== null && !["accepted", "failed"].includes(journal.phase);
}

export class StateStore {
  /** Both saves read the whole ConfigMap before writing it back. Never let two do that at once. */
  private writeLock: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly kube: Kube,
    private readonly namespace: string,
    private readonly name: string,
  ) {}

  private serialized<T>(save: () => Promise<T>): Promise<T> {
    const next = this.writeLock.then(save);
    this.writeLock = next.catch(() => undefined);
    return next;
  }

  private async data() {
    const map = await this.kube.get<{ data?: Record<string, string> }>(
      this.namespace,
      CONFIG_MAP,
      this.name,
    );
    return map?.data ?? {};
  }

  async read(): Promise<{
    state: AgentState;
    journal: PromotionJournal | null;
  }> {
    const { state, journal } = await this.snapshot();
    return { state, journal };
  }

  /** State, journal and the last desired state accepted, from one read of the ConfigMap. The
   * desired state is read as `readDesired` reads it: an unreadable one throws when it is used. */
  async snapshot(): Promise<{
    state: AgentState;
    journal: PromotionJournal | null;
    desired: () => AcceptedDesiredState | null;
  }> {
    const data = await this.data();
    return {
      state: data["state.json"]
        ? State.parse(JSON.parse(data["state.json"]))
        : structuredClone(EMPTY_STATE),
      journal: data["journal.json"]
        ? (JSON.parse(data["journal.json"]) as PromotionJournal)
        : null,
      desired: () => parseDesired(data["desired.json"]),
    };
  }

  private write(data: Record<string, string>) {
    return this.kube.apply({
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: {
        name: this.name,
        namespace: this.namespace,
        labels: { "app.kubernetes.io/part-of": "openbot-agent" },
      },
      data,
    });
  }

  saveState(state: AgentState) {
    return this.serialized(async () => {
      const data = await this.data();
      await this.write({
        ...data,
        "state.json": `${JSON.stringify(State.parse(state), null, 2)}\n`,
      });
    });
  }

  /** The last signed desired state accepted, or null when none was (or a person removed it). */
  async readDesired(): Promise<AcceptedDesiredState | null> {
    return parseDesired((await this.data())["desired.json"]);
  }

  /**
   * Keeps the signed desired state just accepted. A merge patch of this one key, so it never writes
   * back an older state.json or journal.json read before a promotion saved its own.
   */
  saveDesired(accepted: AcceptedDesiredState) {
    return this.serialized(async () => {
      const value = `${JSON.stringify(AcceptedDesired.parse(accepted), null, 2)}\n`;
      const map = await this.kube.get(this.namespace, CONFIG_MAP, this.name);
      if (map)
        await this.kube.patch(this.namespace, CONFIG_MAP, this.name, {
          data: { "desired.json": value },
        });
      else await this.write({ "desired.json": value });
    });
  }

  /** The platform status the agent last applied, or null when it never read one. */
  async readPlatform(): Promise<PlatformCache | null> {
    const value = (await this.data())["platform.json"];
    if (!value) return null;
    const parsed = PlatformCache.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  }

  /** Keeps the platform status just applied: a merge patch of this one key, as `saveDesired`. */
  savePlatform(cache: PlatformCache) {
    return this.serialized(async () => {
      const value = `${JSON.stringify(PlatformCache.parse(cache), null, 2)}\n`;
      const map = await this.kube.get(this.namespace, CONFIG_MAP, this.name);
      if (map)
        await this.kube.patch(this.namespace, CONFIG_MAP, this.name, {
          data: { "platform.json": value },
        });
      else await this.write({ "platform.json": value });
    });
  }

  saveJournal(journal: PromotionJournal) {
    return this.serialized(async () => {
      const data = await this.data();
      await this.write({
        ...data,
        "journal.json": `${JSON.stringify(journal, null, 2)}\n`,
      });
    });
  }
}
