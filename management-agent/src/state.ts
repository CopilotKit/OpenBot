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
 *   commands.json every command handled, by id, kept until that command expires, so none is run
 *                 twice however many come after it; and whether commands must name this install
 *                 (`boundCommands`). A key of its own, so an agent from before it, which reads
 *                 state.json strictly, still reads state.json.
 *   command-keys.json  the command keys the service staged, and the ids it revoked
 *                 (command-keys.ts). Removing it trusts only the chart's keys again.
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
import {
  type AcceptedDesiredState,
  COMMAND_CLOCK_SKEW_SECONDS,
} from "../../shared/management-contract";
import { CommandKeyState, EMPTY_KEY_STATE } from "./command-keys";
import { CONFIG_MAP, type Kube } from "./kube";

/**
 * The most command ids kept at once. Each is kept until its command expires (at most
 * COMMAND_MAX_TTL_SECONDS after it was issued), so this is far more than a service sends one install
 * in that time; when it is full of ids still in force, a new command is refused rather than an id
 * forgotten. About 200 bytes each, well inside a ConfigMap's 1 MiB.
 */
export const HANDLED_COMMANDS_MAX = 2048;

const HandledCommand = z.strictObject({
  id: z.string().min(1).max(128),
  expiresAt: z.iso.datetime({ offset: true }),
});
const CommandLedgerSchema = z.strictObject({
  /** Commands must name this install: set for good once a signed desired state said so. */
  boundCommands: z.boolean(),
  handled: z.array(HandledCommand).max(HANDLED_COMMANDS_MAX),
});
export type CommandLedger = z.infer<typeof CommandLedgerSchema>;
export const EMPTY_LEDGER: CommandLedger = {
  boundCommands: false,
  handled: [],
};

function parseKeyState(value: string | undefined): CommandKeyState {
  return value
    ? CommandKeyState.parse(JSON.parse(value))
    : structuredClone(EMPTY_KEY_STATE);
}

function parseLedger(value: string | undefined): CommandLedger {
  return value
    ? CommandLedgerSchema.parse(JSON.parse(value))
    : structuredClone(EMPTY_LEDGER);
}

/** The ledger without the ids whose commands have expired, with the clock skew a command's issue
 * time is allowed to spare: an expired command is refused by its expiry, so its id needs no keeping. */
export function withoutExpired(
  ledger: CommandLedger,
  now: Date,
): CommandLedger {
  const keepAfter = now.getTime() - COMMAND_CLOCK_SKEW_SECONDS * 1000;
  return {
    ...ledger,
    handled: ledger.handled.filter(
      (entry) => Date.parse(entry.expiresAt) > keepAfter,
    ),
  };
}

const AcceptedDesired = z.strictObject({
  installId: z.uuid(),
  counter: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  signature: z.base64(),
});

function parseDesired(value: string | undefined) {
  return value ? AcceptedDesired.parse(JSON.parse(value)) : null;
}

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
  handledCommands: [],
};

/**
 * A stopped upgrade whose release then came up, and for which the agent asked Flux, once, to run it
 * again (`ManagementAgent.askFluxOnce`). In the journal and not in state.json, which an older agent
 * reads strictly.
 */
export interface AskedJournal extends PromotionJournal {
  fluxReset?: { digest: string; token: string };
}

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
    /** Throws, when used, on a command-keys.json that does not parse: nothing is trusted then. */
    commandKeys: () => CommandKeyState;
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
      commandKeys: () => parseKeyState(data["command-keys.json"]),
    };
  }

  /** The command ledger (commands.json). Throws when it cannot be read: commands are then refused,
   * never run without it. */
  async readLedger(): Promise<CommandLedger> {
    return parseLedger((await this.data())["commands.json"]);
  }

  /**
   * Read-modify-write of the command ledger, one at a time, dropping ids whose commands expired. A
   * merge patch of this one key, as `saveDesired`.
   */
  updateLedger(change: (ledger: CommandLedger) => void, now: Date) {
    return this.serialized(async () => {
      const map = await this.kube.get<{ data?: Record<string, string> }>(
        this.namespace,
        CONFIG_MAP,
        this.name,
      );
      const ledger = withoutExpired(
        parseLedger(map?.data?.["commands.json"]),
        now,
      );
      change(ledger);
      const value = `${JSON.stringify(CommandLedgerSchema.parse(ledger), null, 2)}\n`;
      if (map)
        await this.kube.patch(this.namespace, CONFIG_MAP, this.name, {
          data: { "commands.json": value },
        });
      else await this.write({ "commands.json": value });
      return ledger;
    });
  }

  /** Read-modify-write of command-keys.json, one at a time; a merge patch of this one key. */
  updateCommandKeys(change: (state: CommandKeyState) => CommandKeyState) {
    return this.serialized(async () => {
      const map = await this.kube.get<{ data?: Record<string, string> }>(
        this.namespace,
        CONFIG_MAP,
        this.name,
      );
      const next = CommandKeyState.parse(
        change(parseKeyState(map?.data?.["command-keys.json"])),
      );
      const value = `${JSON.stringify(next, null, 2)}\n`;
      if (map)
        await this.kube.patch(this.namespace, CONFIG_MAP, this.name, {
          data: { "command-keys.json": value },
        });
      else await this.write({ "command-keys.json": value });
      return next;
    });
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
