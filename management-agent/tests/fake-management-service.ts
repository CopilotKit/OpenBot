/**
 * A small but real management service for tests: HTTPS with a test CA, a client certificate
 * required and checked, the contract's strict schemas on every body, Ed25519-signed commands, and a
 * signed desired state in every reply. It answers exactly as the contract says the real one does,
 * so the agent under test cannot tell.
 */
import { execFileSync } from "node:child_process";
import { randomUUID, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AGENT_CHART_HEADER,
  agentChartVersion,
  BOUND_COMMANDS_HEADER,
  CERTIFICATE_RENEWAL_PATH,
  CertificateRenewal,
  COMMAND_KEYS_HEADER,
  type CommandKey,
  CommandResult,
  commandKeyId,
  DESIRED_STATE_KIND,
  DESIRED_STATE_TTL_SECONDS,
  type DesiredState,
  forAgent,
  HEARTBEAT_PATH,
  HELD_MANIFEST_HEADER,
  Heartbeat,
  HeartbeatReply,
  heldManifestDigest,
  type MaintenanceWindow,
  readsBoundCommands,
  readsCommandKeys,
  replyFor,
  type SignedDesiredState,
  signCommand,
  signDesiredState,
  toBase64,
  type UnsignedCommand,
  type UnsignedDesiredState,
} from "../../shared/management-contract";

/** Where the metrics collector sends, under the management URL (the agent chart's exporter). */
const OTLP_PATH_PREFIX = "/v1/otlp/";

export interface TestPki {
  directory: string;
  ca: string;
  server: { cert: string; key: string };
  client: { cert: string; key: string };
  /** A client certificate from another CA, which the service must refuse. */
  stranger: { cert: string; key: string };
}

function openssl(args: string[], cwd: string) {
  execFileSync("openssl", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
}

function issue(
  cwd: string,
  name: string,
  subject: string,
  ca: string,
  extensions: string,
) {
  writeFileSync(join(cwd, `${name}.ext`), extensions);
  openssl(
    [
      "req",
      "-new",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-keyout",
      `${name}.key`,
      "-subj",
      subject,
      "-out",
      `${name}.csr`,
    ],
    cwd,
  );
  openssl(
    [
      "x509",
      "-req",
      "-in",
      `${name}.csr`,
      "-CA",
      `${ca}.crt`,
      "-CAkey",
      `${ca}.key`,
      "-CAcreateserial",
      "-days",
      "2",
      "-extfile",
      `${name}.ext`,
      "-out",
      `${name}.crt`,
    ],
    cwd,
  );
}

function authority(cwd: string, name: string) {
  openssl(
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-keyout",
      `${name}.key`,
      "-subj",
      `/CN=${name}`,
      "-days",
      "2",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-addext",
      "keyUsage=critical,keyCertSign,cRLSign",
      "-out",
      `${name}.crt`,
    ],
    cwd,
  );
}

/** A CA, a server certificate for `hosts` (DNS names or IPs) and a client certificate whose CN is
 * the install id, as the management service issues at onboarding. */
export function makePki(installId: string, hosts: string[]): TestPki {
  const directory = mkdtempSync(join(tmpdir(), "openbot-management-pki-"));
  authority(directory, "test-ca");
  authority(directory, "stranger-ca");
  const names = hosts
    .map((host) => (/^[\d.]+$|:/.test(host) ? `IP:${host}` : `DNS:${host}`))
    .join(",");
  issue(
    directory,
    "server",
    "/CN=management",
    "test-ca",
    `subjectAltName=${names}\nextendedKeyUsage=serverAuth\n`,
  );
  issue(
    directory,
    "client",
    `/CN=${installId}`,
    "test-ca",
    "extendedKeyUsage=clientAuth\n",
  );
  issue(
    directory,
    "stranger",
    `/CN=${installId}`,
    "stranger-ca",
    "extendedKeyUsage=clientAuth\n",
  );
  const read = (name: string) => readFileSync(join(directory, name), "utf8");
  return {
    directory,
    ca: read("test-ca.crt"),
    server: { cert: read("server.crt"), key: read("server.key") },
    client: { cert: read("client.crt"), key: read("client.key") },
    stranger: { cert: read("stranger.crt"), key: read("stranger.key") },
  };
}

export class FakeManagementService {
  readonly heartbeats: Heartbeat[] = [];
  /** The held manifest each heartbeat named (`HELD_MANIFEST_HEADER`), null where it named none. */
  readonly held: (string | null)[] = [];
  /** The agent chart each heartbeat named (`AGENT_CHART_HEADER`), null where it named none. */
  readonly agentCharts: (string | null)[] = [];
  /** Whether each heartbeat said its agent reads bound commands (`BOUND_COMMANDS_HEADER`). */
  readonly bound: boolean[] = [];
  /** Whether each heartbeat said its agent trusts command keys by id (`COMMAND_KEYS_HEADER`). */
  readonly keyed: boolean[] = [];
  /** The headers of each heartbeat, as they came. This service answers the same without them. */
  readonly headers: Record<string, string>[] = [];
  /** The certificates renewed (CertificateRenewal), as issued. */
  readonly renewed: string[] = [];
  /** How many days a renewed certificate lasts. */
  renewalDays = 2;
  /** The command key it signs with: its id, as the real service names it to an agent that asks. */
  keyId = "";
  /** The key it publishes for agents to stage before it signs with it (`stageKey`). */
  next: (CommandKey & { privateKey: CryptoKey }) | null = null;
  /** The key ids it revoked, published in every signed desired state to an agent that asks. */
  revoked: string[] = [];
  /** The private keys it signed with before `switchKey`, by id, for a test to sign with a retired key. */
  readonly retired = new Map<string, CryptoKey>();
  /** Every OTLP metrics export the collector sent, as it sent it. */
  readonly metrics: {
    path: string;
    encoding: string | null;
    body: Uint8Array<ArrayBuffer>;
  }[] = [];
  /** The size of each heartbeat reply's body, in bytes. */
  readonly replyBytes: number[] = [];
  readonly results: CommandResult[] = [];
  readonly refused: string[] = [];
  desired: DesiredState | null = null;
  window: MaintenanceWindow = { weekday: 0, startUtc: "00:00", hours: 168 };
  paused = false;
  /**
   * The reply's unsigned `desired` field. Undefined: `desired`, as the service sends both while
   * agents from before the signed desired state remain.
   */
  unsignedDesired: DesiredState | null | undefined = undefined;
  /**
   * Sent in place of the signed desired state this service would sign (a replayed, expired or
   * foreign one, say); null sends none. Undefined: a new one is signed for every reply.
   */
  signedDesired: unknown = undefined;
  /** Changes each reply just before it goes out, as anything between here and the agent could. */
  tamper:
    | ((reply: { [key: string]: unknown; commands: unknown[] }) => void)
    | null = null;
  /** The counter of the last desired state signed, which only goes up. */
  counter = 0;
  private pending: UnsignedCommand[] = [];
  private server: ReturnType<typeof Bun.serve> | null = null;
  publicKey = "";
  private privateKey: CryptoKey | null = null;

  constructor(
    private readonly pki: TestPki,
    /** The install the service accepts heartbeats from: another one is refused, as a revoked one is. */
    public installId: string,
  ) {}

  async start(port = 0, hostname = "127.0.0.1") {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    this.privateKey = pair.privateKey;
    this.publicKey = toBase64(
      new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
    );
    this.keyId = await commandKeyId(this.publicKey);
    const service = this;
    this.server = Bun.serve({
      port,
      hostname,
      tls: {
        cert: this.pki.server.cert,
        key: this.pki.server.key,
        ca: this.pki.ca,
        requestCert: true,
        rejectUnauthorized: true,
      },
      async fetch(request) {
        return service.handle(request);
      },
    });
    return this.server.port;
  }

  stop() {
    this.server?.stop(true);
  }

  /** Makes the next command key and publishes it, still signing with the current one. */
  async stageKey() {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const publicKey = toBase64(
      new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
    );
    this.next = {
      keyId: await commandKeyId(publicKey),
      publicKey,
      privateKey: pair.privateKey,
    };
    return this.next.keyId;
  }

  /** Signs with the staged key from now on; returns the id of the key it signed with before. */
  switchKey() {
    if (!this.next) throw new Error("stage a key first");
    const previous = this.keyId;
    if (this.privateKey) this.retired.set(previous, this.privateKey);
    this.privateKey = this.next.privateKey;
    this.publicKey = this.next.publicKey;
    this.keyId = this.next.keyId;
    this.next = null;
    return previous;
  }

  /** The keys and revocations a signed desired state carries to an agent that trusts keys by id. */
  private keyFields() {
    return {
      keyId: this.keyId,
      commandKeys: {
        trust: [
          { keyId: this.keyId, publicKey: this.publicKey },
          ...(this.next
            ? [{ keyId: this.next.keyId, publicKey: this.next.publicKey }]
            : []),
        ],
        revoke: [...this.revoked],
      },
    };
  }

  /**
   * Queues a command, signed with the service's key when it goes out: as the service does, for this
   * service's install when the agent says it reads bound commands (`BOUND_COMMANDS_HEADER`), and
   * naming no install for one that does not. `installId` names another install instead.
   */
  async command(
    command: Omit<UnsignedCommand, "issuedAt" | "expiresAt"> &
      Partial<UnsignedCommand>,
  ) {
    if (!this.privateKey) throw new Error("start the service first");
    const now = Date.now();
    const unsigned: UnsignedCommand = {
      issuedAt: new Date(now - 1000).toISOString(),
      expiresAt: new Date(now + 15 * 60_000).toISOString(),
      ...command,
    };
    this.pending.push(unsigned);
    return unsigned;
  }

  private async deliver(
    unsigned: UnsignedCommand,
    bound: boolean,
    keyed: boolean,
  ) {
    if (!this.privateKey) throw new Error("start the service first");
    const { installId, ...rest } = unsigned;
    return signCommand(
      {
        ...(bound ? { ...rest, installId: installId ?? this.installId } : rest),
        ...(keyed ? { keyId: this.keyId } : {}),
      },
      this.privateKey,
    );
  }

  /** Signs this service's desired state for its install with the next counter; `overrides` changes
   * what is signed. */
  async signDesired(
    overrides: Partial<UnsignedDesiredState> = {},
  ): Promise<SignedDesiredState> {
    if (!this.privateKey) throw new Error("start the service first");
    const now = Date.now();
    this.counter += 1;
    return signDesiredState(
      {
        kind: DESIRED_STATE_KIND,
        installId: this.installId,
        counter: this.counter,
        issuedAt: new Date(now - 1000).toISOString(),
        expiresAt: new Date(
          now + DESIRED_STATE_TTL_SECONDS * 1000,
        ).toISOString(),
        desired: this.desired,
        window: this.window,
        paused: this.paused,
        ...overrides,
      },
      this.privateKey,
    );
  }

  private signRequest(csrPem: string) {
    return signWithTestCa(this.pki, csrPem, this.renewalDays);
  }

  /** Bun has verified the client certificate chains to the test CA before a request gets here. */
  private async handle(request: Request) {
    const url = new URL(request.url);
    // The metrics collector's OTLP export (protobuf, gzip): kept as sent, for a test to read.
    if (
      request.method === "POST" &&
      url.pathname.startsWith(OTLP_PATH_PREFIX)
    ) {
      this.metrics.push({
        path: url.pathname,
        encoding: request.headers.get("content-encoding"),
        body: new Uint8Array(await request.arrayBuffer()),
      });
      return new Response(new Uint8Array(), {
        headers: { "content-type": "application/x-protobuf" },
      });
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return new Response("not JSON", { status: 400 });
    }
    if (request.method === "POST" && url.pathname === HEARTBEAT_PATH) {
      const parsed = Heartbeat.safeParse(body);
      if (!parsed.success || parsed.data.installId !== this.installId) {
        this.refused.push(
          parsed.success ? "wrong install" : parsed.error.message,
        );
        return new Response("refused", { status: 400 });
      }
      this.heartbeats.push(parsed.data);
      this.headers.push(Object.fromEntries(request.headers));
      const held = heldManifestDigest(
        request.headers.get(HELD_MANIFEST_HEADER),
      );
      this.held.push(held);
      const agentChart = agentChartVersion(
        request.headers.get(AGENT_CHART_HEADER),
      );
      this.agentCharts.push(agentChart);
      const bound = readsBoundCommands(
        request.headers.get(BOUND_COMMANDS_HEADER),
      );
      this.bound.push(bound);
      const keyed = readsCommandKeys(request.headers.get(COMMAND_KEYS_HEADER));
      this.keyed.push(keyed);
      // As the service signs it: the release's agent chart only for an agent that named its own,
      // and the cut-over to bound commands only for an agent that reads them.
      const signed =
        this.signedDesired === undefined
          ? await this.signDesired({
              desired: forAgent(this.desired, agentChart),
              ...(bound ? { boundCommands: true as const } : {}),
              ...(keyed ? this.keyFields() : {}),
            })
          : this.signedDesired;
      const commands = await Promise.all(
        this.pending
          .splice(0)
          .map((entry) => this.deliver(entry, bound, keyed)),
      );
      // As the service sends it: what it signs, and the unsigned fields older agents read, never
      // with the agent chart.
      const reply: HeartbeatReply = {
        desired: forAgent(
          this.unsignedDesired === undefined
            ? this.desired
            : this.unsignedDesired,
          null,
        ),
        window: this.window,
        paused: this.paused,
        commands,
      };
      const full = HeartbeatReply.parse(reply);
      // The signed desired state is one the service would sign (`signedDesired` is any value a
      // test sends in its place), so `replyFor` sees it only when it parses as one.
      const parsedSigned =
        HeartbeatReply.shape.commands.element.safeParse(signed);
      const lean = replyFor(
        {
          ...full,
          commands: parsedSigned.success
            ? [...full.commands, parsedSigned.data]
            : full.commands,
        },
        held,
      );
      const sent: { [key: string]: unknown; commands: unknown[] } = {
        ...lean,
        commands:
          parsedSigned.success || signed === null
            ? lean.commands
            : [...lean.commands, signed],
      };
      this.tamper?.(sent);
      const text = JSON.stringify(sent);
      this.replyBytes.push(new TextEncoder().encode(text).byteLength);
      return new Response(text, {
        headers: { "content-type": "application/json" },
      });
    }
    if (
      request.method === "POST" &&
      url.pathname === CERTIFICATE_RENEWAL_PATH
    ) {
      const parsed = CertificateRenewal.safeParse(body);
      if (!parsed.success) {
        this.refused.push("bad renewal");
        return new Response("refused", { status: 400 });
      }
      const certificatePem = this.signRequest(parsed.data.csrPem);
      this.renewed.push(certificatePem);
      return Response.json(
        { installId: this.installId, certificatePem, caChainPem: this.pki.ca },
        { status: 201 },
      );
    }
    const result = url.pathname.match(/^\/v1\/commands\/([^/]+)\/result$/);
    if (request.method === "POST" && result) {
      const parsed = CommandResult.safeParse(body);
      if (
        !parsed.success ||
        parsed.data.commandId !== decodeURIComponent(result[1] ?? "")
      ) {
        this.refused.push("bad result");
        return new Response("refused", { status: 400 });
      }
      this.results.push(parsed.data);
      return new Response(null, { status: 204 });
    }
    return new Response("not found", { status: 404 });
  }
}

/** Signs a certificate request as is with the test CA, for `days`: its key stays the agent's. */
function signWithTestCa(pki: TestPki, csrPem: string, days: number) {
  const name = `renewed-${randomUUID()}`;
  const cwd = pki.directory;
  writeFileSync(join(cwd, `${name}.csr`), csrPem);
  writeFileSync(join(cwd, `${name}.ext`), "extendedKeyUsage=clientAuth\n");
  openssl(
    [
      "x509",
      "-req",
      "-in",
      `${name}.csr`,
      "-CA",
      "test-ca.crt",
      "-CAkey",
      "test-ca.key",
      "-CAcreateserial",
      "-days",
      String(days),
      "-extfile",
      `${name}.ext`,
      "-out",
      `${name}.crt`,
    ],
    cwd,
  );
  return readFileSync(join(cwd, `${name}.crt`), "utf8");
}

/** The CN of a PEM certificate, for checks that a client certificate names its install. */
export function commonName(pem: string) {
  return new X509Certificate(pem).subject.match(/CN=([^\n,]+)/)?.[1] ?? null;
}
