/**
 * The agent's only connection out: HTTPS to the management service with the install's client
 * certificate. Every call is started here; nothing listens for the service in the cluster.
 */
import {
  AGENT_CHART_HEADER,
  BOUND_COMMANDS_HEADER,
  BOUND_COMMANDS_VERSION,
  CERTIFICATE_RENEWAL_PATH,
  CertificateIssued,
  COMMAND_KEYS_HEADER,
  COMMAND_KEYS_VERSION,
  type CommandResult,
  commandResultPath,
  HEARTBEAT_PATH,
  HELD_MANIFEST_HEADER,
  type Heartbeat,
  HeartbeatReplyWire,
  OTLP_METRICS_PATH,
  REPORTS_USAGE_HEADER,
  REPORTS_USAGE_VERSION,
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
  /** On a trial (trial.ts): CopilotKit's own address, in place of the configured one. */
  private held: string | null = null;

  constructor(
    readonly baseUrl: string,
    private credentials: Credentials,
    private readonly timeoutMs = 20_000,
  ) {}

  /** Every call from now on goes with these: a renewed certificate (certificate-renewal.ts). */
  useCredentials(credentials: Credentials) {
    this.credentials = credentials;
  }

  /** Every call from now on goes to `url`, checked against the public authorities, whatever address
   * and private CA the agent was given; null puts those back. Says whether that is a change. */
  holdTo(url: string | null) {
    const changed = url !== this.held;
    this.held = url;
    return changed;
  }

  private post(
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) {
    return this.send(path, JSON.stringify(body), {
      "content-type": "application/json",
      ...headers,
    });
  }

  private async send(
    path: string,
    body: string | Uint8Array<ArrayBuffer>,
    headers: Record<string, string>,
  ) {
    const response = await fetch(new URL(path, this.held ?? this.baseUrl), {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(this.timeoutMs),
      tls: {
        cert: this.credentials.cert,
        key: this.credentials.key,
        ...(this.credentials.ca && !this.held
          ? { ca: this.credentials.ca }
          : {}),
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
      // This agent reads commands bound to its install, and refuses one bound to another.
      [BOUND_COMMANDS_HEADER]: BOUND_COMMANDS_VERSION,
      // This agent trusts command keys by id, and stages and revokes them as the service says.
      [COMMAND_KEYS_HEADER]: COMMAND_KEYS_VERSION,
      // This agent can report usage. Whether it does is the license's to say, not this header's.
      [REPORTS_USAGE_HEADER]: REPORTS_USAGE_VERSION,
      ...(held ? { [HELD_MANIFEST_HEADER]: held } : {}),
      ...(agentChart ? { [AGENT_CHART_HEADER]: agentChart } : {}),
    });
    return HeartbeatReplyWire.parse(
      JSON.parse(await boundedText(response, MAX_REPLY_BODY_BYTES)),
    );
  }

  /** A certificate for the key in `csrPem`, renewed with the current one (CertificateRenewal). */
  async renewCertificate(csrPem: string) {
    const response = await this.post(CERTIFICATE_RENEWAL_PATH, { csrPem });
    return CertificateIssued.parse(
      JSON.parse(await boundedText(response, MAX_ERROR_BODY_BYTES * 32)),
    );
  }

  async result(result: CommandResult) {
    await this.post(commandResultPath(result.commandId), result);
  }

  /** An OTLP/HTTP metrics request the server made (usage.ts), sent as it is, compressed. */
  async metrics(request: Uint8Array<ArrayBuffer>) {
    const response = await this.send(OTLP_METRICS_PATH, Bun.gzipSync(request), {
      "content-type": "application/x-protobuf",
      "content-encoding": "gzip",
    });
    await response.body?.cancel();
  }
}
