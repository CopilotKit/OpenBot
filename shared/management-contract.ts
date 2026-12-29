/**
 * The wire contract between the OpenBot management agent, which runs in a customer's cluster only
 * when its owner installs the `openbot-agent` chart, and CopilotKit's management service. Both
 * sides import these schemas, so what crosses the wire is defined once and readable here by the
 * customer's security team.
 *
 * Every call is started by the agent, over HTTPS with a client certificate per install:
 *
 *   POST /v1/heartbeat                      body Heartbeat      answer HeartbeatReply
 *   POST /v1/commands/{commandId}/result    body CommandResult  answer 204
 *
 * Every object is strict: a field this file does not name is refused (the service answers 400),
 * so nothing outside the list can ride along in a heartbeat.
 *
 * Commands are signed as well as delivered over mutual TLS. The service signs each one with
 * Ed25519 over the canonical JSON (RFC 8785) of the command without its `signature`; the agent
 * runs a command only when that signature verifies against the public key in its chart values,
 * it names the agent's own install (`installId`, under the signature), the command has not
 * expired, and its kind is one it knows (`readCommands`). The agent keeps the id of every command
 * it handled until that command expires, so none runs twice.
 *
 * What the install should run is signed the same way. Every reply carries, among its commands, one
 * signed desired state (`SignedDesiredState`, kind `desired-state`): the version to move to with its
 * release manifest and chart digests, the maintenance window and whether upgrades are paused, all
 * under one signature, for one install, with an expiry and a counter that only goes up for that
 * install. The signature covers every field but the release manifest's text, which is bound by its
 * signed SHA-256 (`releaseManifestSha256`) instead, so what is signed stays a few hundred bytes
 * however long the manifest grows (`canonicalDesiredState`). The agent acts on it only when it
 * verifies, the manifest's bytes match the signed digest, it names the agent's own install, has not
 * expired, and its counter is not below the last one the agent accepted (`readDesiredState`). The
 * reply's own `desired`, `window` and `paused` fields are unsigned: they stay for agents that read
 * them, and an agent that reads the signed desired state ignores them.
 *
 * An agent names the release manifest it already holds in a heartbeat header
 * (`HELD_MANIFEST_HEADER`), and the reply then leaves that manifest's text out (`replyFor`): the
 * signed digest still binds it, and the agent puts back the text it holds. An agent that names none
 * gets the manifest in every reply.
 *
 * The command key can be replaced without a chart upgrade. An agent that says so
 * (`COMMAND_KEYS_HEADER`) trusts a set of keys, each named by its id (`commandKeyId`), and is sent
 * every command and desired state with the `keyId` that signed it, under the signature. The signed
 * desired state also carries the keys the service trusts and the ids it has revoked
 * (`commandKeys`): signed by a key the agent already trusts, it adds the new key before the service
 * signs with it, and removes a revoked one. This is The Update Framework's root rotation, where the
 * new root is signed by the old one, applied to one key.
 * https://theupdateframework.github.io/specification/latest/#key-management-and-migration
 */
import canonicalize from "canonicalize";
import { z } from "zod";

export const HEARTBEAT_PATH = "/v1/heartbeat";
export const commandResultPath = (commandId: string) =>
  `/v1/commands/${encodeURIComponent(commandId)}/result`;
/** How often the agent sends a heartbeat. It adds up to 10% jitter. */
export const HEARTBEAT_INTERVAL_SECONDS = 60;
/** The longest a trial's agent goes between heartbeats, whatever its config says. */
export const TRIAL_HEARTBEAT_INTERVAL_SECONDS_MAX = 120;
/** CopilotKit's management service, where the agent's heartbeats go. The first is the default. */
export const COPILOTKIT_MANAGEMENT_URLS = [
  "https://fleet.bot.copilotkit.ai",
  "https://fleet.cp.copilotkit.ai",
] as const;
/** The shortest maintenance window the service may send. */
export const SHORTEST_WINDOW_HOURS = 4;
/** How far a command's `issuedAt` may be ahead of the agent's clock and still be run. */
export const COMMAND_CLOCK_SKEW_SECONDS = 300;

const text = z.string().min(1).max(512);
const isoTime = z.iso.datetime({ offset: true });
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const ociDigest = z.string().regex(/^sha256:[0-9a-f]{64}$/);

export const CLOUDS = ["aws", "azure", "gcp", "other"] as const;
export type Cloud = (typeof CLOUDS)[number];

export const UPGRADE_STATES = [
  "idle",
  "waiting-window",
  "backing-up",
  "upgrading",
  "verifying",
  "recovery-required",
  "paused",
] as const;
export type UpgradeState = (typeof UPGRADE_STATES)[number];

export const COMMAND_KINDS = [
  "restart",
  "rollback",
  "support-bundle",
  "pause",
  "resume",
] as const;
export type CommandKind = (typeof COMMAND_KINDS)[number];

/** What the agent says when a rollback is asked of a release whose policy needs a restore. */
export const ROLLBACK_REFUSED_REASON = "policy: restore-backup needs a person";

/** Whether an install's agent can upgrade it: what the heartbeat and the install status report. */
export const UPGRADES = ["on", "not-set-up"] as const;
export type Upgrades = (typeof UPGRADES)[number];

export const Heartbeat = z.strictObject({
  /** The install's id; the service holds it equal to the client certificate's CN. */
  installId: z.uuid(),
  agentVersion: text,
  cloud: z.enum(CLOUDS),
  openbot: z.strictObject({
    version: text,
    chartVersion: text,
    /** Workload or container name to its running image digest. */
    imageDigests: z.record(z.string().min(1).max(253), ociDigest),
  }),
  intelligence: z.strictObject({ chartVersion: text }),
  /** The last migration the server applied, as /release reports it. */
  lastAppliedMigration: text.nullable(),
  flux: z.strictObject({
    helmReleases: z
      .array(
        z.strictObject({
          name: text,
          ready: z.boolean(),
          reason: z.string().max(512),
          message: z.string().max(2048),
          lastAppliedRevision: z.string().max(512),
        }),
      )
      .max(16),
  }),
  pods: z
    .array(
      z.strictObject({
        workload: text,
        ready: z.number().int().min(0),
        desired: z.number().int().min(0),
      }),
    )
    .max(64),
  upgrade: z.strictObject({
    state: z.enum(UPGRADE_STATES),
    targetVersion: text.nullable(),
    /** One line on the current or last operation, never a log line. */
    journal: z.string().max(2048).nullable(),
  }),
  /**
   * Whether the agent can upgrade the install: `on`, or `not-set-up` when it is connected but its
   * upgrade machinery isn't (for example no backup target yet). Optional: older agents leave it out.
   */
  upgrades: z.enum(UPGRADES).optional(),
  sentAt: isoTime,
});
export type Heartbeat = z.infer<typeof Heartbeat>;

const ChartRef = z.strictObject({
  /** Where Flux pulls the chart from, as `oci://registry/path/name` without a tag. */
  ref: z.string().regex(/^oci:\/\/[^\s@]+$/),
  /** The exact manifest digest Flux is pinned to. */
  digest: ociDigest,
});

/** A Helm chart version, as Chart.yaml writes it: semantic, no leading v. */
const chartVersion = z
  .string()
  .max(128)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);

/** The agent's own chart in a release: where it is, its exact digest, and its chart version, which
 * the agent compares with the chart it runs from. */
const AgentChartRef = ChartRef.extend({ version: chartVersion });

export const DesiredState = z.strictObject({
  version: text,
  releaseManifestSha256: sha256Hex,
  /**
   * The release manifest (release-manifest.json) exactly as published. Its SHA-256 must equal
   * `releaseManifestSha256`; the agent reads the upgrade policy (upgrade paths, recovery, database
   * transition) from it.
   */
  releaseManifest: z
    .string()
    .min(2)
    .max(256 * 1024),
  charts: z.strictObject({
    openbot: ChartRef,
    bundle: ChartRef,
    /**
     * The release's `openbot-agent` chart: the agent moves its own release to it before the product
     * (management-agent/src/self-upgrade.ts). Optional, and sent only to an agent whose heartbeat
     * names its own chart (`AGENT_CHART_HEADER`): an agent from before it reads `charts` strictly
     * and would refuse the whole desired state over a field it does not know.
     */
    agent: AgentChartRef.optional(),
  }),
});
export type DesiredState = z.infer<typeof DesiredState>;

/**
 * The header on a heartbeat that names the version of the `openbot-agent` chart the agent runs
 * from, sent by an agent that moves its own release to the release's agent chart. The service puts
 * `charts.agent` in the desired state it signs for that agent only (`forAgent`); every other agent
 * gets the desired state without it, as before. A header for the same reason as
 * `HELD_MANIFEST_HEADER`: a service from before it ignores a header, and would refuse a field.
 */
export const AGENT_CHART_HEADER = "openbot-agent-chart";

/**
 * The header on a heartbeat from an agent that reads commands bound to its install: the service then
 * names the install in every command it sends it, and says so in the signed desired state
 * (`boundCommands`), after which the agent refuses any command that does not name its install. An
 * agent from before it sends no header and gets commands as before. A header for the same reason as
 * `HELD_MANIFEST_HEADER`.
 */
export const BOUND_COMMANDS_HEADER = "openbot-bound-commands";
/** The one value `BOUND_COMMANDS_HEADER` carries. */
export const BOUND_COMMANDS_VERSION = "1";

/** Whether a heartbeat's `BOUND_COMMANDS_HEADER` says the agent reads bound commands. */
export function readsBoundCommands(header: string | null | undefined) {
  return header?.trim() === BOUND_COMMANDS_VERSION;
}

/** The agent chart version a heartbeat names, or null when it names none or not a chart version. */
export function agentChartVersion(header: string | null | undefined) {
  const parsed = chartVersion.safeParse(header?.trim());
  return parsed.success ? parsed.data : null;
}

/**
 * The desired state as it goes to one agent: without `charts.agent` unless the agent named its own
 * chart (`agentChartVersion`). Null stays null.
 */
export function forAgent<T extends { charts: DesiredState["charts"] } | null>(
  desired: T,
  agentChart: string | null,
): T {
  if (!desired || agentChart !== null || !desired.charts.agent) return desired;
  const { agent: _agent, ...charts } = desired.charts;
  return { ...desired, charts };
}

export const MaintenanceWindow = z.strictObject({
  /** 0 is Sunday. */
  weekday: z.number().int().min(0).max(6),
  startUtc: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  hours: z.number().min(SHORTEST_WINDOW_HOURS).max(168),
});
export type MaintenanceWindow = z.infer<typeof MaintenanceWindow>;

/**
 * The header on a heartbeat from an agent that trusts a set of command keys by id. The service then
 * names the signing key (`keyId`) in every command and signed desired state it sends that agent, and
 * puts the keys it trusts and the ids it revoked in the signed desired state (`commandKeys`). An agent
 * from before it sends no header and gets both as before: it reads them strictly and would refuse a
 * field it does not know. A header for the same reason as `HELD_MANIFEST_HEADER`.
 */
export const COMMAND_KEYS_HEADER = "openbot-command-keys";
/** The one value `COMMAND_KEYS_HEADER` carries. */
export const COMMAND_KEYS_VERSION = "1";

/** Whether a heartbeat's `COMMAND_KEYS_HEADER` says the agent trusts command keys by id. */
export function readsCommandKeys(header: string | null | undefined) {
  return header?.trim() === COMMAND_KEYS_VERSION;
}

/**
 * A command key's id: `ed25519:` and the first 16 hex digits of the SHA-256 of its raw 32 bytes
 * (`commandKeyId`). Taken from the key itself, so an id can never name another key, and the same key
 * has the same id wherever it is configured.
 */
export const CommandKeyId = z.string().regex(/^ed25519:[0-9a-f]{16}$/);

/** A command key the agent trusts: its id and base64 of its raw 32-byte Ed25519 public key. */
export const CommandKey = z.strictObject({
  keyId: CommandKeyId,
  publicKey: z.base64(),
});
export type CommandKey = z.infer<typeof CommandKey>;

/**
 * The command keys the service trusts and the ids it revoked, in a signed desired state. An agent
 * that accepts the desired state adds each trusted key it does not hold yet (unless that id is
 * revoked) and stops trusting every revoked id, for good, except the key that signed this one.
 */
export const CommandKeys = z.strictObject({
  trust: z.array(CommandKey).max(4),
  revoke: z.array(CommandKeyId).max(16),
});
export type CommandKeys = z.infer<typeof CommandKeys>;

/** A JSON value, so a command's arguments canonicalize the same on both sides. */
const JsonValue: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(JsonValue),
    z.record(z.string(), JsonValue),
  ]),
);

/** The longest a command may be good for, from `issuedAt` to `expiresAt`. An agent refuses a longer
 * one, so the command ids it keeps against replay (until each one's expiry) stay bounded. */
export const COMMAND_MAX_TTL_SECONDS = 7 * 86_400;

export const Command = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
  kind: z.enum(COMMAND_KINDS),
  args: z.record(z.string(), JsonValue),
  /**
   * The install the command is for, under the signature. An agent refuses a command that names
   * another install. Optional because an agent from before it reads commands strictly and would
   * refuse one carrying it: the service names the install only for an agent that says it reads it
   * (`BOUND_COMMANDS_HEADER`).
   */
  installId: z.uuid().optional(),
  /**
   * The key that signed it, under the signature. Sent only to an agent that trusts keys by id
   * (`COMMAND_KEYS_HEADER`): one from before it reads commands strictly and would refuse one with it.
   */
  keyId: CommandKeyId.optional(),
  issuedAt: isoTime,
  expiresAt: isoTime,
  /** Base64 Ed25519 signature over `canonicalCommand(command)`. */
  signature: z.base64(),
});
export type Command = z.infer<typeof Command>;
export type UnsignedCommand = Omit<Command, "signature">;

/** The kind a signed desired state carries among a reply's commands. Not a command kind: it is never
 * queued, run or answered with a result. */
export const DESIRED_STATE_KIND = "desired-state";
/** How long a signed desired state is good for after it is signed. A reply replayed later than this
 * is refused, so withholding newer ones freezes an install for an hour at most. */
export const DESIRED_STATE_TTL_SECONDS = 3600;

/**
 * What the install should run, signed by the service with the command key. One signature covers the
 * desired release (version, manifest, chart digests), the window and the pause together, so no part
 * of one can be paired with another's.
 */
export const SignedDesiredState = z.strictObject({
  kind: z.literal(DESIRED_STATE_KIND),
  /** The install it is for. An agent refuses one signed for any other install. */
  installId: z.uuid(),
  /**
   * Higher every time the service signs a new one for this install. An agent refuses one below the
   * last it accepted, and one equal to it unless it is that same signed desired state again.
   */
  counter: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  issuedAt: isoTime,
  expiresAt: isoTime,
  desired: DesiredState.nullable(),
  window: MaintenanceWindow,
  paused: z.boolean(),
  /**
   * The service names this install in every command it sends this agent. Once an agent accepts a
   * signed desired state saying so, it keeps that for good and refuses any command that does not
   * name its install (`readCommands`). Sent only to an agent that says it reads bound commands
   * (`BOUND_COMMANDS_HEADER`): one from before it reads this object strictly and would refuse it.
   */
  boundCommands: z.literal(true).optional(),
  /** The key that signed it, as a command's `keyId`, and sent only as it is. */
  keyId: CommandKeyId.optional(),
  /** The keys the service trusts and the ids it revoked (`CommandKeys`). Sent only with `keyId`. */
  commandKeys: CommandKeys.optional(),
  /** Base64 Ed25519 signature over `canonicalDesiredState(this)`: every field but the signature and
   * the release manifest's text, which `desired.releaseManifestSha256` binds. */
  signature: z.base64(),
});
export type SignedDesiredState = z.infer<typeof SignedDesiredState>;
export type UnsignedDesiredState = Omit<SignedDesiredState, "signature">;

export const HeartbeatReply = z.strictObject({
  /** Unsigned, for agents from before the signed desired state. Newer agents ignore it. */
  desired: DesiredState.nullable(),
  /** Unsigned, as `desired`. */
  window: MaintenanceWindow,
  /** Unsigned, as `desired`. */
  paused: z.boolean(),
  /** Signed commands, and the one signed desired state (an agent from before it ignores it, as it
   * ignores any kind it does not know). */
  commands: z.array(z.union([Command, SignedDesiredState])).max(32),
});
export type HeartbeatReply = z.infer<typeof HeartbeatReply>;

/**
 * The header on a heartbeat that names, as lowercase hex, the SHA-256 of the release manifest the
 * agent already holds: the one in the last signed desired state it accepted. When that is the
 * manifest the reply would carry, the service leaves its text out (`replyFor`), so a reply does not
 * carry the same manifest, up to 256 KiB, every minute. An agent that does not send it (every agent
 * from before it, and any agent just started) gets the manifest in every reply, as before.
 *
 * A header rather than a heartbeat field because the heartbeat is strict: a service from before it
 * would refuse a field it does not know, and ignores a header.
 */
export const HELD_MANIFEST_HEADER = "openbot-held-release-manifest";

/** The held manifest's digest a heartbeat names, or null when it names none or not a SHA-256. */
export function heldManifestDigest(header: string | null | undefined) {
  const parsed = sha256Hex.safeParse(header?.trim());
  return parsed.success ? parsed.data : null;
}

/**
 * The header on every heartbeat from an agent that can report usage, whichever release it is in and
 * whatever the license: what this agent is able to do, and nothing about the install. On a trial the
 * service then expects the numbers too, and can tell an install that sends none from an agent too old
 * to send any, which has no header. A header for the same reason as `HELD_MANIFEST_HEADER`.
 */
export const REPORTS_USAGE_HEADER = "openbot-reports-usage";
/** The one value `REPORTS_USAGE_HEADER` carries. */
export const REPORTS_USAGE_VERSION = "1";

/** Whether a heartbeat's `REPORTS_USAGE_HEADER` says the agent can report usage. */
export function reportsUsage(header: string | null | undefined) {
  return header?.trim() === REPORTS_USAGE_VERSION;
}

/** A desired state as a reply may carry it: without its release manifest's text when the agent
 * holds that manifest already. */
export const DesiredStateWire = DesiredState.extend({
  releaseManifest: DesiredState.shape.releaseManifest.optional(),
});
export type DesiredStateWire = z.infer<typeof DesiredStateWire>;

function withoutManifest(desired: DesiredState): DesiredStateWire {
  const { releaseManifest: _manifest, ...rest } = desired;
  return rest;
}

/**
 * The reply as it goes to an agent that holds the manifest named by `held` (`heldManifestDigest`),
 * or to one that holds none (null): unchanged for none. For one that holds a manifest, the signed
 * desired state leaves the manifest's text out when its digest is `held`; the signature still
 * covers that digest (`canonicalDesiredState`), and the agent puts back the text it holds. The
 * unsigned `desired`, there only for agents from before the signed desired state, goes without its
 * manifest: an agent that names a held manifest reads only the signed one.
 */
export function replyFor(
  reply: HeartbeatReply,
  held: string | null,
):
  | HeartbeatReply
  | (Omit<HeartbeatReply, "desired" | "commands"> & {
      desired: DesiredStateWire | null;
      commands: unknown[];
    }) {
  if (held === null) return reply;
  return {
    ...reply,
    desired: reply.desired ? withoutManifest(reply.desired) : null,
    commands: reply.commands.map((entry) =>
      entry.kind === DESIRED_STATE_KIND &&
      entry.desired &&
      entry.desired.releaseManifestSha256 === held
        ? { ...entry, desired: withoutManifest(entry.desired) }
        : entry,
    ),
  };
}

export const CommandResult = z.strictObject({
  commandId: Command.shape.id,
  ok: z.boolean(),
  reason: z.string().max(2048),
  finishedAt: isoTime,
});
export type CommandResult = z.infer<typeof CommandResult>;

/** The exact bytes a signature covers: RFC 8785 JSON of the object without its `signature`. */
export function canonicalSigned(value: object): string {
  const { signature: _signature, ...unsigned } = value as {
    signature?: unknown;
  };
  const result = canonicalize(unsigned);
  if (result === undefined) throw new Error("Value cannot be canonicalized");
  return result;
}

/** The exact bytes a command's signature covers: RFC 8785 JSON of the command without `signature`. */
export function canonicalCommand(command: UnsignedCommand | Command): string {
  return canonicalSigned(command);
}

/**
 * The most bytes a signed message may have. The service signs with a key in AWS KMS, whose Ed25519
 * signing takes a raw message of at most 4096 bytes; a longer one is refused there. Pure Ed25519 is
 * kept (not Ed25519ph, KMS's path for longer messages) because the agent verifies with WebCrypto,
 * which has no Ed25519ph.
 * https://docs.aws.amazon.com/kms/latest/APIReference/API_Sign.html
 */
export const SIGNED_MESSAGE_MAX_BYTES = 4096;

/**
 * The exact bytes a desired state's signature covers: RFC 8785 JSON of it without its `signature`
 * and without `desired.releaseManifest`. The manifest's text is bound by `releaseManifestSha256`,
 * which is signed, and the agent refuses a manifest whose bytes don't hash to it; leaving the text
 * out keeps what is signed small however long the manifest grows.
 */
export function canonicalDesiredState(
  value: UnsignedDesiredState | SignedDesiredState,
): string {
  const { signature: _signature, ...unsigned } = value as SignedDesiredState;
  if (!unsigned.desired) return canonicalSigned(unsigned);
  const { releaseManifest: _manifest, ...desired } = unsigned.desired;
  return canonicalSigned({ ...unsigned, desired });
}

/** Ed25519 public keys and signatures travel as base64: a key is its raw 32 bytes. */
export function fromBase64(value: string): Uint8Array {
  const bytes = Uint8Array.from(atob(value), (character) =>
    character.charCodeAt(0),
  );
  return bytes;
}
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function verifyKey(publicKey: string) {
  const raw = fromBase64(publicKey);
  if (raw.length !== 32)
    throw new Error("Command public key must be 32 raw bytes in base64");
  return crypto.subtle.importKey(
    "raw",
    raw as BufferSource,
    { name: "Ed25519" },
    false,
    ["verify"],
  );
}

/** Whether `signatureBase64` is a valid Ed25519 signature by `publicKey` over `message`. */
async function verifySigned(
  signatureBase64: string,
  message: string,
  publicKey: string,
): Promise<boolean> {
  let signature: Uint8Array;
  try {
    signature = fromBase64(signatureBase64);
  } catch {
    return false;
  }
  if (signature.length !== 64) return false;
  return crypto.subtle.verify(
    { name: "Ed25519" },
    await verifyKey(publicKey),
    signature as BufferSource,
    new TextEncoder().encode(message) as BufferSource,
  );
}

/** The UTF-8 bytes of a message to sign, refused when longer than the signer takes. */
export function signedMessageBytes(message: string): Uint8Array {
  const bytes = new TextEncoder().encode(message);
  if (bytes.length > SIGNED_MESSAGE_MAX_BYTES)
    throw new Error(
      `the message to sign is ${bytes.length} bytes, over the ${SIGNED_MESSAGE_MAX_BYTES} a signer takes`,
    );
  return bytes;
}

async function signed(message: string, privateKey: CryptoKey) {
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "Ed25519" },
      privateKey,
      signedMessageBytes(message) as BufferSource,
    ),
  );
  return toBase64(signature);
}

/** Whether `command.signature` is a valid Ed25519 signature by `publicKey` over its canonical JSON. */
export function verifyCommandSignature(
  command: Command,
  publicKey: string,
): Promise<boolean> {
  return verifySigned(command.signature, canonicalCommand(command), publicKey);
}

/** A command key's id (`CommandKeyId`): taken from the key's own raw 32 bytes. */
export async function commandKeyId(publicKey: string): Promise<string> {
  const raw = fromBase64(publicKey);
  if (raw.length !== 32)
    throw new Error("Command public key must be 32 raw bytes in base64");
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", raw as BufferSource),
  );
  return `ed25519:${[...digest.subarray(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
}

/** The command keys an agent verifies with, by id. */
export interface TrustedCommandKeys {
  /** Key id to base64 public key. */
  keys: ReadonlyMap<string, string>;
  /**
   * Whether a command or desired state that names no key (from a service before `keyId`) is
   * accepted, when any trusted key verifies it. Only for the transition: once every service names
   * its key, an agent set to refuse it accepts nothing unnamed.
   */
  acceptUnkeyed: boolean;
}

/**
 * The trusted set from keys as configured or staged. Throws on a key whose id is not its own
 * (`commandKeyId`), so a key can never be trusted under another key's id.
 */
export async function trustedCommandKeys(
  keys: readonly CommandKey[],
  acceptUnkeyed: boolean,
): Promise<TrustedCommandKeys> {
  const byId = new Map<string, string>();
  for (const key of keys) {
    if ((await commandKeyId(key.publicKey)) !== key.keyId)
      throw new Error(`command key ${key.keyId} is not that key's id`);
    byId.set(key.keyId, key.publicKey);
  }
  return { keys: byId, acceptUnkeyed };
}

/** The trusted set a reading uses: `keys`, or the one `publicKey` (unnamed signatures accepted),
 * as every agent and check from before key ids passes it. */
async function trustedFrom(options: {
  publicKey?: string;
  keys?: TrustedCommandKeys;
}): Promise<TrustedCommandKeys> {
  if (options.keys) return options.keys;
  if (options.publicKey === undefined)
    throw new Error("a reading needs the trusted command keys");
  return {
    keys: new Map([[await commandKeyId(options.publicKey), options.publicKey]]),
    acceptUnkeyed: true,
  };
}

/**
 * Which trusted key signed `message`: the one `keyId` names, or, for a message that names none and
 * only while unnamed ones are accepted, any trusted key. The key's id, or why it is refused.
 */
async function verifyTrusted(
  signature: string,
  message: string,
  keyId: string | undefined,
  trusted: TrustedCommandKeys,
): Promise<{ ok: true; keyId: string } | { ok: false; reason: string }> {
  if (keyId !== undefined) {
    const key = trusted.keys.get(keyId);
    if (key === undefined)
      return {
        ok: false,
        reason: `signed by ${keyId}, a key this agent does not trust`,
      };
    return (await verifySigned(signature, message, key))
      ? { ok: true, keyId }
      : { ok: false, reason: "signature does not verify" };
  }
  if (!trusted.acceptUnkeyed)
    return { ok: false, reason: "names no signing key" };
  for (const [id, key] of trusted.keys)
    if (await verifySigned(signature, message, key))
      return { ok: true, keyId: id };
  return { ok: false, reason: "signature does not verify" };
}

/** Signs a command: what the management service does before it puts one in a reply. */
export async function signCommand(
  command: UnsignedCommand,
  privateKey: CryptoKey,
): Promise<Command> {
  return {
    ...command,
    signature: await signed(canonicalCommand(command), privateKey),
  };
}

/** Signs a desired state with the command key: what the service puts in every reply. */
export async function signDesiredState(
  desired: UnsignedDesiredState,
  privateKey: CryptoKey,
): Promise<SignedDesiredState> {
  return {
    ...desired,
    signature: await signed(canonicalDesiredState(desired), privateKey),
  };
}

/** The last signed desired state an agent accepted, as it keeps it across restarts. */
export interface AcceptedDesiredState {
  installId: string;
  counter: number;
  signature: string;
}

/** The release manifest of the last signed desired state an agent accepted, which it names in its
 * heartbeat so the reply can leave the text out. Kept in memory: a restarted agent names none. */
export interface HeldManifest {
  sha256: string;
  manifest: string;
}

export type DesiredStateReading =
  | {
      ok: true;
      signed: SignedDesiredState;
      /** Its counter is above the last one accepted: keep it as the new last one. */
      newer: boolean;
    }
  | { ok: false; reason: string };

/**
 * The signed desired state in a reply's commands, as the agent may act on it. Refused, with why:
 * none in the reply, or more than one; malformed; a signature that no trusted key verifies (`keys`,
 * or the one `publicKey`; by its `keyId` when it names one);
 * a release manifest whose bytes don't hash to the signed `releaseManifestSha256`; signed for another
 * install; expired; issued in the future; or a counter below the last one
 * accepted for this install (`last`), or equal to it without being that same signed desired state
 * (a replay). An equal counter with the same signature is the one already accepted, sent again.
 *
 * These are The Update Framework's checks for timestamp metadata, applied to one install:
 * a signature by a key the agent already holds, a version that never goes back (rollback), an
 * expiry (freeze), and everything signed together (mix-and-match).
 * https://theupdateframework.github.io/specification/latest/#update-timestamp
 */
export async function readDesiredState(
  commands: unknown[],
  options: {
    /** The one trusted key, as an agent from before key ids passes it. Or `keys`. */
    publicKey?: string;
    keys?: TrustedCommandKeys;
    installId: string;
    last: AcceptedDesiredState | null;
    /** The release manifest the agent holds and named in its heartbeat (`HELD_MANIFEST_HEADER`):
     * put back where the reply left its text out. */
    held?: HeldManifest | null;
    now?: Date;
  },
): Promise<DesiredStateReading> {
  const now = options.now ?? new Date();
  const found = commands.filter(
    (value) =>
      value !== null &&
      typeof value === "object" &&
      (value as { kind?: unknown }).kind === DESIRED_STATE_KIND,
  );
  if (found.length === 0)
    return { ok: false, reason: "the reply carries no signed desired state" };
  if (found.length > 1)
    return {
      ok: false,
      reason: "the reply carries more than one signed desired state",
    };
  let candidate = found[0] as { desired?: unknown };
  const desired = candidate.desired;
  if (
    desired !== null &&
    typeof desired === "object" &&
    !("releaseManifest" in desired)
  ) {
    // Left out because the agent named it as held: the text goes back in, and the digest check
    // below holds it to the signed digest as it would a manifest the reply carried.
    const digest = (desired as { releaseManifestSha256?: unknown })
      .releaseManifestSha256;
    if (!options.held || digest !== options.held.sha256)
      return {
        ok: false,
        reason:
          "the reply leaves out a release manifest this agent does not hold",
      };
    candidate = {
      ...candidate,
      desired: { ...desired, releaseManifest: options.held.manifest },
    };
  }
  const parsed = SignedDesiredState.safeParse(candidate);
  if (!parsed.success)
    return { ok: false, reason: "malformed signed desired state" };
  const signed = parsed.data;
  const verified = await verifyTrusted(
    signed.signature,
    canonicalDesiredState(signed),
    signed.keyId,
    await trustedFrom(options),
  );
  if (!verified.ok) return { ok: false, reason: verified.reason };
  // The signature covers the manifest's digest, not its text: text that doesn't hash to the signed
  // digest is refused here, before anything reads it.
  if (
    signed.desired &&
    (await releaseManifestDigest(signed.desired.releaseManifest)) !==
      signed.desired.releaseManifestSha256
  )
    return {
      ok: false,
      reason: "the release manifest does not match its signed digest",
    };
  if (signed.installId !== options.installId)
    return {
      ok: false,
      reason: `signed for another install (${signed.installId})`,
    };
  if (Date.parse(signed.expiresAt) <= now.getTime())
    return { ok: false, reason: `expired at ${signed.expiresAt}` };
  if (
    Date.parse(signed.issuedAt) >
    now.getTime() + COMMAND_CLOCK_SKEW_SECONDS * 1000
  )
    return { ok: false, reason: "issued in the future" };
  const last =
    options.last?.installId === options.installId ? options.last : null;
  if (last && signed.counter < last.counter)
    return {
      ok: false,
      reason: `replayed: counter ${signed.counter} is below ${last.counter}, the last one accepted`,
    };
  if (last && signed.counter === last.counter) {
    if (signed.signature !== last.signature)
      return {
        ok: false,
        reason: `replayed: counter ${signed.counter} was already accepted for another desired state`,
      };
    return { ok: true, signed, newer: false };
  }
  return { ok: true, signed, newer: true };
}

export type IgnoredCommand = { id: string | null; reason: string };

/** Why `readCommands` ignored a signed command that names another install. */
export const OTHER_INSTALL_REASON = "for another install";
/** Why `readCommands` ignored a signed command that names no install, once they must. */
export const NO_INSTALL_REASON = "names no install";

/**
 * The commands in a reply the agent may run: those that parse, are signed by a trusted key (by
 * the `keyId` they name, or any while unnamed ones are accepted), are for
 * `installId`, were not issued in the future, have not expired and are good for no longer than
 * COMMAND_MAX_TTL_SECONDS. A command that names another install is always refused; one that names
 * none is refused once `requireInstall` is set (the agent has accepted a signed desired state with
 * `boundCommands`). Every other one is returned with why it was ignored, so one bad command never
 * hides the rest. The signed desired state is left to `readDesiredState`. Replay of an accepted
 * command within its lifetime is the caller's to refuse, by its id, until its `expiresAt`.
 *
 * The audience and expiry checks are JWT's `aud` and `exp` (RFC 7519 sections 4.1.3, 4.1.4).
 */
export async function readCommands(
  commands: unknown[],
  options: {
    /** The one trusted key, as an agent from before key ids passes it. Or `keys`. */
    publicKey?: string;
    keys?: TrustedCommandKeys;
    /** The agent's own install. */
    installId: string;
    /** Refuse a command that names no install. */
    requireInstall: boolean;
    now?: Date;
  },
): Promise<{ accepted: Command[]; ignored: IgnoredCommand[] }> {
  const { installId, requireInstall } = options;
  const trusted = await trustedFrom(options);
  const now = options.now ?? new Date();
  const accepted: Command[] = [];
  const ignored: IgnoredCommand[] = [];
  for (const value of commands) {
    // The signed desired state rides among the commands; `readDesiredState` reads it.
    if (
      value &&
      typeof value === "object" &&
      (value as { kind?: unknown }).kind === DESIRED_STATE_KIND
    )
      continue;
    const id =
      value && typeof value === "object" && "id" in value
        ? String((value as { id: unknown }).id)
        : null;
    const parsed = Command.safeParse(value);
    if (!parsed.success) {
      const unknownKind =
        value &&
        typeof value === "object" &&
        "kind" in value &&
        !COMMAND_KINDS.includes((value as { kind: CommandKind }).kind);
      ignored.push({
        id,
        reason: unknownKind ? "unknown command kind" : "malformed command",
      });
      continue;
    }
    const command = parsed.data;
    const verified = await verifyTrusted(
      command.signature,
      canonicalCommand(command),
      command.keyId,
      trusted,
    );
    if (!verified.ok) {
      ignored.push({ id, reason: verified.reason });
      continue;
    }
    if (command.installId !== undefined && command.installId !== installId) {
      ignored.push({ id, reason: OTHER_INSTALL_REASON });
      continue;
    }
    if (command.installId === undefined && requireInstall) {
      ignored.push({ id, reason: NO_INSTALL_REASON });
      continue;
    }
    if (
      Date.parse(command.expiresAt) - Date.parse(command.issuedAt) >
      COMMAND_MAX_TTL_SECONDS * 1000
    ) {
      ignored.push({ id, reason: "good for longer than a command may be" });
      continue;
    }
    if (Date.parse(command.expiresAt) <= now.getTime()) {
      ignored.push({ id, reason: "expired" });
      continue;
    }
    if (
      Date.parse(command.issuedAt) >
      now.getTime() + COMMAND_CLOCK_SKEW_SECONDS * 1000
    ) {
      ignored.push({ id, reason: "issued in the future" });
      continue;
    }
    accepted.push(command);
  }
  return { accepted, ignored };
}

/**
 * A reply as the agent reads it: everything but the commands strictly, then each command on its
 * own through `readCommands`, so an unknown kind the service learns later is ignored rather than
 * failing the whole reply.
 */
export const HeartbeatReplyWire = HeartbeatReply.extend({
  /** Without its manifest's text when the agent named a held manifest (`replyFor`). */
  desired: DesiredStateWire.nullable(),
  commands: z.array(z.unknown()).max(32),
});

/** SHA-256 of the release manifest's exact bytes, as `releaseManifestSha256` names it. */
export async function releaseManifestDigest(manifest: string) {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(manifest) as BufferSource,
    ),
  );
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/*
 * Self-serve enrollment. An admin connects a self-hosted team install from OpenBot's admin screen,
 * with no secret copied by hand: OpenBot starts an enrollment with its licence (the OAuth device
 * authorization grant, RFC 8628), the admin approves it on CopilotKit's enrollment page signed in
 * with their CopilotKit organization, and OpenBot collects a one-time enrollment token. The agent
 * then takes that token from OpenBot's internal status port, proving who it is with a projected
 * service account token, makes its own key, and trades the token and a certificate request for the
 * install's client certificate. The private key never leaves the agent's cluster.
 *
 * Enrollment calls go to their own host, without client certificates (the fleet host refuses any
 * TLS handshake without one), and errors other than the token poll's are application/problem+json
 * (RFC 9457):
 *
 *   POST /enroll/v1/requests                         EnrollmentStart           -> 201 EnrollmentStarted
 *   POST /enroll/v1/requests/{requestId}/token       (no body)                 -> 200 EnrollmentGranted | 400 EnrollmentPending
 *   POST /enroll/v1/approvals                        EnrollmentApproval        -> 200 EnrollmentPreview   (Clerk session JWT)
 *   POST /enroll/v1/approvals/{userCode}/confirm     (no body)                 -> 204                    (Clerk session JWT)
 *   POST /enroll/v1/certificates                     CertificateRequest        -> 201 CertificateIssued
 *   GET  /enroll/v1/installs/{installId}/status      (Bearer status token, or an unused enrollment token) -> InstallStatus
 *
 * And on OpenBot's internal status port, for the agent alone:
 *
 *   GET /management/enrollment-token   Bearer <projected token, audience ENROLLMENT_TOKEN_AUDIENCE>
 *                                      -> 200 AgentEnrollmentToken once, then 410
 *   POST /management/usage             AgentUsageRequest
 *                                      -> 200 OTLP metrics (protobuf) on a trial licence, else 404
 */

/** Where CopilotKit's enrollment API and page answer. */
export const ENROLLMENT_URL = "https://enroll.bot.copilotkit.ai";
export const COPILOTKIT_ENROLLMENT_URLS = [
  ENROLLMENT_URL,
  "https://enroll.cp.copilotkit.ai",
] as const;
export const ENROLLMENT_REQUESTS_PATH = "/enroll/v1/requests";
export const enrollmentTokenPath = (requestId: string) =>
  `/enroll/v1/requests/${encodeURIComponent(requestId)}/token`;
export const ENROLLMENT_APPROVALS_PATH = "/enroll/v1/approvals";
export const enrollmentConfirmPath = (userCode: string) =>
  `/enroll/v1/approvals/${encodeURIComponent(userCode)}/confirm`;
export const ENROLLMENT_CERTIFICATES_PATH = "/enroll/v1/certificates";
export const installStatusPath = (installId: string) =>
  `/enroll/v1/installs/${encodeURIComponent(installId)}/status`;
/** The page an admin approves on. */
export const ENROLLMENT_VERIFICATION_PATH = "/connect";

/** On OpenBot's internal status port: where the agent collects the enrollment token. */
export const AGENT_ENROLLMENT_TOKEN_PATH = "/management/enrollment-token";
/**
 * On OpenBot's internal status port: the usage counts, token counts and health metrics an install on
 * a trial licence reports, ready to send. The server decides: it has read the licence, and answers
 * 404 on any other one, as a server from before this path does. The answer is an OTLP/HTTP metrics
 * request (protobuf) holding only what the health metrics allowlist names, which the agent forwards
 * as it is to `OTLP_METRICS_PATH` with the install's certificate.
 */
export const AGENT_USAGE_PATH = "/management/usage";
/** Where the management service takes OTLP/HTTP metrics, under the management URL. */
export const OTLP_METRICS_PATH = "/v1/otlp/v1/metrics";
/** What the management service refuses an OTLP request over, inflated: no part is larger. */
export const OTLP_MAX_BYTES = 4 * 1024 * 1024;
/** On a usage answer: the `part` to ask for next. Absent on the last one. */
export const AGENT_USAGE_NEXT_PART_HEADER = "openbot-usage-next-part";
/** The most parts one report has. */
export const AGENT_USAGE_MAX_PARTS = 32;
/** The most pods the agent names in `workloads`. */
export const AGENT_USAGE_MAX_PODS = 1000;
/** The most bytes a usage request's body has. */
export const AGENT_USAGE_REQUEST_MAX_BYTES = 1024 * 1024;

const count = z.number().int().min(0).max(1_000_000_000);
const kubeName = z.string().min(1).max(253);
/**
 * How the product's workloads stand, as the agent reads them for its heartbeat. A pod is named by the
 * opaque uid Kubernetes gave it, never by its name, which can carry a person's.
 */
export const AgentUsageWorkloads = z.object({
  namespace: kubeName,
  deployments: z
    .array(z.object({ name: kubeName, available: count, desired: count }))
    .max(500),
  statefulSets: z
    .array(z.object({ name: kubeName, ready: count, desired: count }))
    .max(500),
  pods: z
    .array(
      z.object({
        uid: z.string().min(1).max(64),
        phase: z.enum(["Pending", "Running", "Succeeded", "Failed", "Unknown"]),
        containers: z
          .array(
            z.object({ name: kubeName, ready: z.boolean(), restarts: count }),
          )
          .max(32),
      }),
    )
    .max(AGENT_USAGE_MAX_PODS),
});
export type AgentUsageWorkloads = z.infer<typeof AgentUsageWorkloads>;

/** What the agent asks one server pod with. A field a server does not know is passed over. */
export const AgentUsageRequest = z.object({
  /** The uid of the pod being asked, which its own series are told apart by. */
  podUid: z.string().min(1).max(64),
  /** Which part of the answer, from 0 (`AGENT_USAGE_NEXT_PART_HEADER`). */
  part: z
    .number()
    .int()
    .min(0)
    .max(AGENT_USAGE_MAX_PARTS - 1)
    .default(0),
  /** Sent to one pod only, so the workloads are counted once however many servers run. */
  workloads: AgentUsageWorkloads.optional(),
});
export type AgentUsageRequest = z.input<typeof AgentUsageRequest>;

/** The audience of the projected service account token the agent proves itself with. */
export const ENROLLMENT_TOKEN_AUDIENCE = "openbot-management-enrollment";
/** The only service account OpenBot hands the enrollment token to, as `namespace:name`. */
export const AGENT_SERVICE_ACCOUNT = "openbot-system:openbot-agent";

/** The subject an install's client certificate carries, and so the subject of the agent's request. */
export function installCertificateSubject(installId: string) {
  return `CN=${installId}, OU=install, O=CopilotKit`;
}

/** RFC 8628's user code: eight characters a person can read out, as XXXX-XXXX. */
export const USER_CODE_PATTERN = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const userCode = z.string().regex(USER_CODE_PATTERN);
/** An opaque bearer secret (enrollment or status token): URL-safe characters only. */
const bearerSecret = z
  .string()
  .min(32)
  .max(512)
  .regex(/^[A-Za-z0-9._~-]+$/);
const httpUrl = z.url({ protocol: /^https?$/ }).max(2048);
const pem = (label: string) =>
  z
    .string()
    .max(64 * 1024)
    .regex(
      new RegExp(
        `^\\s*-----BEGIN ${label}-----\\r?\\n[A-Za-z0-9+/=\\r\\n]+-----END ${label}-----\\s*$`,
      ),
    );
/** One or more PEM certificates, one after another. */
const certificates = z
  .string()
  .max(64 * 1024)
  .regex(
    /^\s*(?:-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*)+$/,
  );

/**
 * How an enrollment was started. `approval`: an admin pressed Connect on the admin screen.
 * `licence`: the server asked by itself, where its chart installs the agent, on start and every hour.
 * Either way an admin of the licence's organization approves it on the enrollment page, by its code
 * or from the page's list of the organization's waiting installs: a paid licence alone approves
 * nothing. A running trial is the one exception. A person accepted its terms, which say it reports to
 * CopilotKit, before its key was made, so its request is approved as it arrives, with nobody pressing
 * anything. Where that acceptance isn't on record, it waits like any other.
 * A `licence` request waits longer for that (`expiresIn`), and a newer one from the same `instanceId`
 * replaces its own older one that nobody approved.
 * `billing`: the server asks only where its organization's billing stands. It is a read: it never opens
 * a request or changes a connection, and the answer is always a refusal, which carries the state where
 * there is one to give.
 */
export const ENROLLMENT_MODES = ["approval", "licence", "billing"] as const;
export type EnrollmentMode = (typeof ENROLLMENT_MODES)[number];

/**
 * The `code` an enrollment refusal (EnrollmentProblem) carries, for the server to report:
 * invalid-licence (401), not-team (403: not a team licence, or a demo licence), blocked (403: CopilotKit
 * turned managed updates off for the organization), not-entitled (403: the same, on the approval page),
 * already-enrolled (409: a live install already exists for this licence's organization and server;
 * the answer doesn't name it).
 */
export const ENROLLMENT_REFUSAL_CODES = [
  "invalid-licence",
  "not-team",
  "blocked",
  "not-entitled",
  "already-enrolled",
] as const;
export type EnrollmentRefusalCode = (typeof ENROLLMENT_REFUSAL_CODES)[number];

/** 1. OpenBot starts an enrollment with its CopilotKit licence. */
export const EnrollmentStart = z.strictObject({
  /** The install's CopilotKit licence token, verified offline by the service. */
  licenseToken: z
    .string()
    .min(1)
    .max(16 * 1024),
  /** What the admin calls this install, shown on the approval page. */
  installName: z.string().trim().min(1).max(128),
  /** OpenBot's own address, shown on the approval page so the admin knows what they approve. */
  serverUrl: httpUrl,
  /** Who approves it; `approval` when left out. */
  mode: z.enum(ENROLLMENT_MODES).optional(),
  /**
   * This install's own id: a UUID the server makes once, keeps in its database and sends on every
   * start, the same value across restarts and upgrades. The service allows one live install per
   * organization and instanceId, so two installs under one licence never collide even when they
   * share an address (the chart's default in-cluster one). Left out by older servers: then the
   * service keys on the organization and serverUrl.
   */
  instanceId: z.uuid().optional(),
});
export type EnrollmentStart = z.infer<typeof EnrollmentStart>;

export const EnrollmentStarted = z.strictObject({
  requestId: z.uuid(),
  userCode,
  verificationUri: httpUrl,
  verificationUriComplete: httpUrl,
  /** Seconds between token polls. */
  interval: z.number().int().min(1).max(60),
  /** Seconds until the request expires unapproved. */
  expiresIn: z.number().int().min(1),
});
export type EnrollmentStarted = z.infer<typeof EnrollmentStarted>;

/** 2. The token poll's answers, with RFC 8628 section 3.5 semantics. */
export const ENROLLMENT_PENDING_ERRORS = [
  "authorization_pending",
  "slow_down",
  "access_denied",
  "expired_token",
] as const;
export const EnrollmentPending = z.strictObject({
  error: z.enum(ENROLLMENT_PENDING_ERRORS),
  error_description: z.string().max(512).optional(),
});
export type EnrollmentPending = z.infer<typeof EnrollmentPending>;

/** Answered once; the request is then spent. */
export const EnrollmentGranted = z.strictObject({
  installId: z.uuid(),
  /** One use, for the agent's certificate request. */
  enrollmentToken: bearerSecret,
  /** For OpenBot's screen to read the install's status after the enrollment token is spent. */
  statusToken: bearerSecret,
  /** Seconds the enrollment token is good for. */
  expiresIn: z.number().int().min(1),
});
export type EnrollmentGranted = z.infer<typeof EnrollmentGranted>;

/** 3. The admin approves on the page (or a future CopilotKit cloud screen) by the code. */
export const EnrollmentApproval = z.strictObject({ userCode });
export type EnrollmentApproval = z.infer<typeof EnrollmentApproval>;

export const EnrollmentPreview = z.strictObject({
  installName: EnrollmentStart.shape.installName,
  serverUrl: httpUrl,
});
export type EnrollmentPreview = z.infer<typeof EnrollmentPreview>;

/**
 * 4. The agent trades the enrollment token and a PKCS#10 request for its certificate. The request's
 * key is the agent's own, and its subject is `installCertificateSubject(installId)`; the service
 * refuses any other subject. One use per token.
 */
export const CertificateRequest = z.strictObject({
  enrollmentToken: bearerSecret,
  csrPem: pem("CERTIFICATE REQUEST"),
});
export type CertificateRequest = z.infer<typeof CertificateRequest>;

export const CertificateIssued = z.strictObject({
  installId: z.uuid(),
  /** The install's client certificate alone, PEM. */
  certificatePem: pem("CERTIFICATE"),
  /** The CA chain that issued it, PEM. Not what the agent trusts for the service's own certificate. */
  caChainPem: certificates,
});
export type CertificateIssued = z.infer<typeof CertificateIssued>;

/**
 * Renewal, on the fleet host over mutual TLS with the install's current certificate: the agent sends
 * a request for a new key of its own, with the same subject as enrollment, before its certificate
 * expires (at two thirds of its life), and the service answers `CertificateIssued`. The certificate
 * it renews from stays valid until it expires or is revoked. The service renews from the install's
 * newest certificate, or from an older one while no later certificate has been used (an answer lost
 * on its way, or one the agent could not save), and only after half of its life has passed. The
 * agent saves a renewed certificate before it uses it, so after a restart it always holds one the
 * service still renews from. A renewal from a certificate a used successor superseded is refused
 * with 409.
 *
 *   POST /v1/certificate   body CertificateRenewal   answer 201 CertificateIssued
 */
export const CERTIFICATE_RENEWAL_PATH = "/v1/certificate";
export const CertificateRenewal = z.strictObject({
  csrPem: pem("CERTIFICATE REQUEST"),
});
export type CertificateRenewal = z.infer<typeof CertificateRenewal>;
/** How far into a certificate's life the agent renews it. */
export const CERTIFICATE_RENEW_AT = 2 / 3;

/**
 * The header on a token poll and a status read from an OpenBot server that keeps whatever status
 * token the service hands it. The service then gives that server's status token a shorter life and
 * replaces it before it expires: a status read answers with the new token and its expiry
 * (`InstallStatus.statusToken`, `statusTokenExpiresAt`), and the token it replaced keeps working
 * until the new one is first used or a short overlap ends, so an answer lost on the way never locks
 * the server out. A server from before it sends no header, keeps its token as it is, and never gets
 * the two fields, which it would refuse: it reads InstallStatus strictly.
 */
export const STATUS_TOKEN_ROTATION_HEADER = "openbot-status-token-rotation";
/** The one value `STATUS_TOKEN_ROTATION_HEADER` carries. */
export const STATUS_TOKEN_ROTATION_VERSION = "1";

/** Whether a request's `STATUS_TOKEN_ROTATION_HEADER` says its server keeps a replaced status token. */
export function rotatesStatusToken(header: string | null | undefined) {
  return header?.trim() === STATUS_TOKEN_ROTATION_VERSION;
}

/** 5. What OpenBot's screen shows once the admin has run the helm command. */
export const InstallStatus = z.strictObject({
  enrolled: z.boolean(),
  agentConnected: z.boolean(),
  lastHeartbeatAt: isoTime.nullable(),
  agentVersion: text.nullable(),
  /**
   * The install's current maintenance window (the service's default unless an operator set one).
   * The service always sends it; optional so a server reads a service from before it was added.
   */
  window: MaintenanceWindow.optional(),
  /** The last heartbeat's `upgrades`, when the agent sends it. */
  upgrades: z.enum(UPGRADES).optional(),
  /**
   * The status token that replaces the one this read was made with: the server keeps it in place of
   * the old one and sends it from then on. Only to a server that sent `STATUS_TOKEN_ROTATION_HEADER`,
   * and only when the service replaced the token on this read.
   */
  statusToken: bearerSecret.optional(),
  /** When `statusToken` expires. Sent with it, and only with it. */
  statusTokenExpiresAt: isoTime.optional(),
});
export type InstallStatus = z.infer<typeof InstallStatus>;

/** OpenBot's internal status port to the agent: the token OpenBot collected, once. */
export const AgentEnrollmentToken = z.strictObject({
  installId: z.uuid(),
  enrollmentToken: bearerSecret,
});
export type AgentEnrollmentToken = z.infer<typeof AgentEnrollmentToken>;

/** An enrollment error body (RFC 9457). Members beyond these are allowed, as the RFC allows. */
export const EnrollmentProblem = z.looseObject({
  type: z.string().max(2048),
  title: z.string().max(512),
  status: z.number().int().min(400).max(599),
  detail: z.string().max(2048).optional(),
});
export type EnrollmentProblem = z.infer<typeof EnrollmentProblem>;
