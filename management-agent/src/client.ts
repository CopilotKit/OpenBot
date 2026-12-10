/**
 * The agent's only connection out: HTTPS to the management service with the install's client
 * certificate. Every call is started here; nothing listens for the service in the cluster.
 */
import {
  AGENT_CHART_HEADER,
  AGENT_PRODUCT_HEADER,
  type CommandResult,
  commandResultPath,
  HEARTBEAT_PATH,
  HELD_MANIFEST_HEADER,
  type Heartbeat,
  HeartbeatReplyWire,
  PLATFORM_HEARTBEAT_HEADER,
} from "../../shared/management-contract";
import type { Credentials } from "./config";

/** An error message keeps its first 300 characters, but reading stops well before a huge body. */
const MAX_ERROR_BODY_BYTES = 4096;
/** A reply carries at most one 256 KiB release manifest and 32 commands; 1 MiB is generous. */
const MAX_REPLY_BODY_BYTES = 1024 * 1024;

/** Read at most `limit` bytes from a response, so a hostile body cannot fill the agent's memory. */
async function boundedText(response: Response, limit: number) {
  const body = response.body;
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error(
          `response body is larger than ${limit} bytes; refusing to read it`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export class ManagementClient {
  /**
   * Whether the service accepts the platform heartbeat: it said so on a reply
   * (`PLATFORM_HEARTBEAT_HEADER`). Kept in memory; a restarted agent learns it from its first reply.
   */
  platformHeartbeat = false;
  /** The product chart this agent upgrades, named on every heartbeat (`AGENT_PRODUCT_HEADER`). */
  product: string | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly credentials: Credentials,
    private readonly timeoutMs = 20_000,
  ) {}

  private async post(
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) {
    const response = await fetch(new URL(path, this.baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
      tls: {
        cert: this.credentials.cert,
        key: this.credentials.key,
        ...(this.credentials.ca ? { ca: this.credentials.ca } : {}),
      },
    });
    if (!response.ok)
      throw new Error(
        `${path} answered ${response.status}: ${(
          await boundedText(response, MAX_ERROR_BODY_BYTES)
        ).slice(0, 300)}`,
      );
    return response;
  }

  /** `held`: the SHA-256 of the release manifest the agent holds, so the reply can leave it out.
   * `agentChart`: the agent chart version this agent runs from, when it moves its own release, so
   * the desired state names the release's agent chart (`AGENT_CHART_HEADER`). */
  async heartbeat(
    heartbeat: Heartbeat,
    held: string | null = null,
    agentChart: string | null = null,
  ) {
    const response = await this.post(HEARTBEAT_PATH, heartbeat, {
      ...(held ? { [HELD_MANIFEST_HEADER]: held } : {}),
      ...(agentChart ? { [AGENT_CHART_HEADER]: agentChart } : {}),
      ...(this.product ? { [AGENT_PRODUCT_HEADER]: this.product } : {}),
    });
    if (response.headers.get(PLATFORM_HEARTBEAT_HEADER)?.trim() === "1")
      this.platformHeartbeat = true;
    return HeartbeatReplyWire.parse(
      JSON.parse(await boundedText(response, MAX_REPLY_BODY_BYTES)),
    );
  }

  async result(result: CommandResult) {
    await this.post(commandResultPath(result.commandId), result);
  }
}
