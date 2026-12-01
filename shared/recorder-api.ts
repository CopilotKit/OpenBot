import { z } from "zod";

export const RECORDER_TOKEN_PREFIX = "obr_";
export const RECORDER_CODE_PREFIX = "obc_";
export const RECORDER_CONNECT_CODE_TTL_MS = 5 * 60_000;
/** The `code` on every 401 the recorder bearer gets. Only this code means "signed out". */
export const RECORDER_SIGNED_OUT = "RECORDER_SIGNED_OUT";
/** The `code` on the 503 the recorder guard and the trajectory gate answer when the organization's sign-in server could not
 * answer for now (Decision 19): transient, never a sign-out; the caller retries. */
export const RECORDER_AUTHORITY_UNAVAILABLE = "RECORDER_AUTHORITY_UNAVAILABLE";
/** The refusals OpenBot's trajectory gate shares with the Recorder's pass table (rows 1, 3 and 4a). */
export const TRAJECTORY_GATE_REFUSALS = {
  invalidId: {
    status: 400,
    code: "INVALID_REQUEST",
    message: "Trajectory ID must be a UUID.",
  },
  forbidden: {
    status: 403,
    code: "FORBIDDEN",
    message: "Authorization required.",
  },
  authorityUnavailable: {
    status: 503,
    code: RECORDER_AUTHORITY_UNAVAILABLE,
    message: "Your organization could not answer. Try again in a moment.",
  },
} as const;

/** How a browser was connected: Connect this browser in OpenBot (`web`), OpenBot Desktop's handoff (`desktop`), OpenBot
 * itself when it opened the person's own OpenBot browser, with no Connect step (`openbot-browser`), or OpenBot when the
 * person pressed Record in a Bot's browser, for that one recording (`bot-browser`, shared/bot-browser.ts). */
export type RecorderConnectVia =
  | "web"
  | "desktop"
  | "openbot-browser"
  | "bot-browser";
export type RecorderUser = { id: string; name: string; email: string };
export type RecorderConnection = {
  id: string;
  label: string;
  via: RecorderConnectVia;
  extensionId: string;
  /** The connecting copy's install id for this OpenBot origin (Decision 18): 32 lowercase hex digits. */
  installId: string;
  createdAt: string;
  lastUsedAt: string | null;
};
const RECORDER_INSTALL_ID = /^[0-9a-f]{32}$/;
export type ConnectCodeResponse = { code: string; expiresAt: string };
/** A connection as Settings, Browsers lists it. */
export type ListedRecorderConnection = RecorderConnection & {
  /**
   * Its Recorder said it is recording, in a report recent enough to stand (`RECORDER_ACTIVITY_STALE_MS`): a browser
   * recording now, whose last use says nothing useful, since a recording streams to the gateway rather than OpenBot.
   */
  recording: boolean;
};
export type RecorderConnectionsResponse = {
  connections: ListedRecorderConnection[];
  extensionIds: string[];
};
export type RecordingEnded =
  | "succeeded"
  | "stopped"
  | "sending"
  | "unknown"
  | "missing";
export type RecordingRow = {
  id: string;
  title: string | null;
  recordedAt: string;
  ended: RecordingEnded;
  reason: string | null;
};
export type RecordingsPage = {
  recordings: RecordingRow[];
  nextCursor: string | null;
  unavailable?: "unavailable" | "unreachable";
};
export type ExchangeResponse = {
  token: string;
  connection: RecorderConnection;
  user: RecorderUser;
};
export type RecorderMe = {
  user: RecorderUser;
  connectionId: string;
  /** The organization the connection records into. Absent from an OpenBot that keeps every connection in `default`. */
  organization?: { id: string; name: string };
};
/** Decision 10, for the person's own Learning space: assigned (it exists), unassigned (Automatic Learning is off, so
 * there is no space), missing (it does not exist and could not be made), learning-off (Intelligence's Learning delivery
 * is off, unlicensed or unavailable, so existence was not checked), unverified (Intelligence could not be asked, or the
 * space was still being made), unjoined (the runtime's 5 s deadline passed and it joined no space). */
export const LEARNING_SPACE_STATES = [
  "assigned",
  "unassigned",
  "missing",
  "learning-off",
  "unverified",
  "unjoined",
] as const;
/** Whether the person's recordings land in their own Learning space (Decision 10, Task 15). */
export type LearningSpaceState = {
  state: (typeof LEARNING_SPACE_STATES)[number];
  containerId: string | null;
};
/**
 * The Learning container a capture pass joins for this answer, or null when it joins none. Only no space at all, or one
 * that does not exist and could not be made, joins none: an answer Intelligence could not give (unverified, or Learning
 * delivery off) still names the person's container, so one failed check does not change where a trajectory lands. The
 * server's selector joins by this, and the Recorder warns that Learning will not see a recording by it.
 */
export function joinedLearningContainer(
  learning: LearningSpaceState,
): string | null {
  const joins =
    learning.state === "assigned" ||
    learning.state === "unverified" ||
    learning.state === "learning-off";
  return joins && typeof learning.containerId === "string"
    ? learning.containerId
    : null;
}
/** `getRecorderLearning`: the person's own Learning space, which every recording they make joins. */
export type RecorderLearningResponse = { learning: LearningSpaceState };
export type TrajectoryGrant = {
  joinToken: string;
  realtime: {
    clientUrl: string;
    topic: string;
    /**
     * Where the socket carries the join token. Absent: in its address's query (`join_token`), as the gateway itself
     * takes it. `protocol`: in the socket's subprotocol list ({@link joinTokenProtocols}), which OpenBot reads where it
     * carries the socket on to the gateway itself, so the token is never in an address that a load balancer in front
     * of OpenBot writes to its access log. Only OpenBot says `protocol`, and only for a socket it carries; a Recorder
     * that does not know the field puts the token in the query, which OpenBot still takes.
     */
    joinTokenIn?: "protocol";
  };
};

/** The subprotocol that carries a join token: Phoenix's own name for a bearer token in a socket's protocols. */
export const JOIN_TOKEN_PROTOCOL_PREFIX = "base64url.bearer.phx.";

/**
 * The subprotocols a socket offers to carry `joinToken` (`joinTokenIn: "protocol"`): `phoenix`, which the server
 * answers with, and the token in base64url without padding. Base64url, not phoenix.js's own `btoa`, whose `+` and `/`
 * a subprotocol may not hold.
 */
export function joinTokenProtocols(joinToken: string): string[] {
  const bytes = new TextEncoder().encode(joinToken);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const encoded = btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return ["phoenix", `${JOIN_TOKEN_PROTOCOL_PREFIX}${encoded}`];
}

/** The join token a socket's `Sec-WebSocket-Protocol` header carries ({@link joinTokenProtocols}), or null. */
export function joinTokenFromProtocols(header: string | null): string | null {
  if (!header) return null;
  for (const offered of header.split(",")) {
    const protocol = offered.trim();
    if (!protocol.startsWith(JOIN_TOKEN_PROTOCOL_PREFIX)) continue;
    const encoded = protocol.slice(JOIN_TOKEN_PROTOCOL_PREFIX.length);
    if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
    try {
      const binary = atob(
        encoded
          .replace(/-/g, "+")
          .replace(/_/g, "/")
          .padEnd(Math.ceil(encoded.length / 4) * 4, "="),
      );
      const token = new TextDecoder("utf-8", { fatal: true }).decode(
        Uint8Array.from(binary, (char) => char.charCodeAt(0)),
      );
      return token === "" ? null : token;
    } catch {
      return null;
    }
  }
  return null;
}
/**
 * A refusal as the Recorder reads it: the API's problem details (RFC 9457). `detail` is the sentence a person reads,
 * `code` the refusal's stable name (`RECORDER_SIGNED_OUT`, `RECORDER_AUTHORITY_UNAVAILABLE`), and `reason` why a
 * connection ended, on a sign-out. The capture pass's gate answers `error` in place of `detail`; both are read.
 */
export type RecorderErrorBody = {
  detail?: string;
  error?: string;
  code?: string;
  reason?: "revoked" | "removed" | "organization";
};

/** Only `web` and `desktop` are asked for: OpenBot mints an OpenBot browser's connection itself, with no code anybody
 * could ask for. */
export const connectCodeRequestSchema = z
  .object({ via: z.enum(["web", "desktop"]) })
  .strict();
export const exchangeRequestSchema = z
  .object({
    code: z.string().startsWith(RECORDER_CODE_PREFIX).max(80),
    label: z.string().trim().min(1).max(80),
    installId: z.string().regex(RECORDER_INSTALL_ID),
  })
  .strict();

type OriginCheck = { ok: true; origin: string } | { ok: false; reason: string };

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]"]);

/** https:// any host; http:// only for a loopback address with a port, 127.0.0.1 or [::1] (OpenBot Desktop's local stack,
 * Decision 21; never a name such as localhost); no userinfo, path other than "/", query or fragment. The Recorder's rule
 * for every OpenBot it connects to, here so the server never hands the Recorder an address it would refuse. */
export function normaliseOpenBotOrigin(raw: string): OriginCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "That is not a web address." };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: "OpenBot's address must start with https://." };
  }
  if (url.username || url.password)
    return {
      ok: false,
      reason: "The address must not contain a user name or password.",
    };
  if (url.pathname !== "/" || url.search || url.hash) {
    return {
      ok: false,
      reason: "Use only the address, such as https://openbot.example.com.",
    };
  }
  if (
    url.protocol === "http:" &&
    !(LOOPBACK_HOSTS.has(url.hostname) && url.port)
  ) {
    return { ok: false, reason: "OpenBot's address must use HTTPS." };
  }
  return { ok: true, origin: url.origin };
}

/** The Recorder's rule for the Intelligence gateway a capture pass names: wss:// any host; ws:// only on a loopback
 * address, 127.0.0.1 or [::1] (Decision 21; never a name such as localhost); and when `allowed` is not null, the origin of
 * one of the allowed URLs. Here so the server never hands the Recorder a gateway it would refuse. */
export function isAllowedGatewayUrl(
  clientUrl: string,
  allowed: readonly string[] | null,
): boolean {
  let url: URL;
  try {
    url = new URL(clientUrl);
  } catch {
    return false;
  }
  const secure = url.protocol === "wss:";
  if (!secure && !(url.protocol === "ws:" && LOOPBACK_HOSTS.has(url.hostname)))
    return false;
  if (allowed === null) return true;
  return allowed.some((entry) => {
    try {
      return new URL(entry).origin === url.origin;
    } catch {
      return false;
    }
  });
}

const id = (value: string) => encodeURIComponent(value);

/**
 * The Recorder's two addresses outside the API. `connectCodes` is where the Desktop shells released as 1.0.2 and 1.0.3
 * ask for the connect code they hand a Recorder; nothing newer calls it. `trajectoryConnect` is the capture pass, which
 * is the runtime's. Everything else the Recorder reaches through its generated client (extension/src/shared/generated,
 * the spec's Recorder tag), and OpenBot's own screens through theirs.
 */
export const recorderPaths = {
  connectCodes: "/api/recorder/connect-codes",
  trajectoryConnect: (t: string) =>
    `/api/copilotkit/trajectory/${id(t)}/connect`,
} as const;

/**
 * What a connected Recorder is doing, as it tells OpenBot whenever its recording phase changes and every 30 s while a
 * recording runs, so OpenBot can show it (the Browser button's red dot) wherever the person recorded: their own
 * everyday browser or the OpenBot browser. Best effort on the Recorder's side; OpenBot treats one older than 90 s as
 * stale.
 */
/**
 * How long a Recorder's report of what it is doing stands without another. It reports every 30 s while a recording runs,
 * so three missed reports in a row: a browser that quit or lost its network mid-recording stops reading as recording
 * after this, rather than forever.
 */
export const RECORDER_ACTIVITY_STALE_MS = 90_000;

export const recorderActivitySchema = z
  .object({
    phase: z.enum(["idle", "starting", "recording", "stopping"]),
    recordingId: z.string().min(1).max(200).optional(),
    title: z.string().max(200).optional(),
    startedAt: z.number().int().positive().optional(),
    actions: z.number().int().nonnegative(),
  })
  .strict();
export type RecorderActivity = z.infer<typeof recorderActivitySchema>;
