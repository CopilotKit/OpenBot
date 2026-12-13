/**
 * The command key replaced without a chart upgrade, and the client certificate renewed before it
 * expires, through the agent's real heartbeat over mutual TLS to the fake management service, which
 * rotates and renews as the real one does:
 *
 *  - a key the agent was never given is refused, for commands and the desired state alike: the
 *    service switching keys without staging first leaves the agent refusing everything;
 *  - staged first, in a desired state signed by the current key, the new key is trusted before the
 *    service signs with it, so the switch loses no command; then the old key, revoked, is refused for
 *    good, across a restart, and a desired state never revokes the key that signed it;
 *  - with unnamed signatures refused, a command that names no key is refused;
 *  - at two thirds of its life the certificate is renewed for a new key, written to the agent's
 *    Secret and only then used for the next heartbeat; a Secret it cannot write costs no certificate,
 *    a renewed one it could not write is never used, and the next renewal is never held up by
 *    either; before that nothing is asked, and an agent whose
 *    certificate is mounted from the customer's Secret says once that a person must replace it.
 *
 * The Kubernetes API is fake-kube-api.ts.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  type Mock,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";
import {
  commandKeyId,
  signCommand,
  type UnsignedCommand,
} from "../../shared/management-contract";
import { ManagementAgent } from "../src/agent";
import { CertificateRenewal, renewalDue } from "../src/certificate-renewal";
import { ManagementClient } from "../src/client";
import { applyCommandKeys } from "../src/command-keys";
import { AgentConfig, type ReadyAgent } from "../src/config";
import type { SecretStore } from "../src/enroll";
import { Kube } from "../src/kube";
import { internalReleaseUrl } from "../src/status";
import { FakeKubeApi, type KubeObject } from "./fake-kube-api";
import {
  FakeManagementService,
  makePki,
  type TestPki,
} from "./fake-management-service";

// It starts real processes (openssl, for the renewal; scripts/test-timeouts.ts): at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const TIMEOUT_MS = 30_000;
const installId = "8d1b6c2e-4f7a-4e19-b3c5-0a9e8f7d6c51";
let pki: TestPki;
const services: FakeManagementService[] = [];
const apis: FakeKubeApi[] = [];
let internalStatus: Mock<typeof fetch>;

beforeAll(() => {
  pki = makePki(installId, ["127.0.0.1"]);
});
beforeEach(() => {
  // As agent-only.test.ts: the server's internal status Service is not here, refused at once.
  const realFetch = globalThis.fetch;
  const statusUrl = internalReleaseUrl(
    agentConfig(
      "https://127.0.0.1:1",
      "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    ),
  );
  internalStatus = spyOn(globalThis, "fetch").mockImplementation(((
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const target = input instanceof Request ? input.url : String(input);
    if (target === statusUrl)
      return Promise.reject(new TypeError("fetch failed: connection refused"));
    return realFetch(input, init);
  }) as typeof fetch);
});
afterEach(() => internalStatus.mockRestore());
afterAll(() => {
  for (const api of apis) api.stop();
  for (const service of services) service.stop();
  rmSync(pki.directory, { recursive: true, force: true });
});

async function service() {
  const fleet = new FakeManagementService(pki, installId);
  services.push(fleet);
  const url = `https://127.0.0.1:${await fleet.start()}`;
  return { fleet, url };
}

/** A cluster with the product's server Deployment, which a restart command rolls out at once. */
async function cluster() {
  const api = new FakeKubeApi(pki);
  apis.push(api);
  api.flux = false;
  await api.start();
  const labels = {
    "app.kubernetes.io/instance": "openbot",
    "app.kubernetes.io/component": "server",
  };
  api.put({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: "openbot-server", namespace: "openbot", labels },
    spec: { replicas: 1, selector: { matchLabels: labels } },
  });
  const rollOut = (deployment?: KubeObject) => {
    if (deployment?.kind !== "Deployment") return;
    deployment.status = {
      observedGeneration: deployment.metadata.generation,
      replicas: 1,
      updatedReplicas: 1,
      availableReplicas: 1,
      readyReplicas: 1,
    };
  };
  rollOut(api.object("Deployment", "openbot", "openbot-server"));
  api.onWrite = (object) => rollOut(object);
  return { api, kube: new Kube(api.kubeConfig()) };
}

function agentConfig(
  url: string,
  commandPublicKey: string,
  extra: Record<string, unknown> = {},
) {
  return AgentConfig.parse({
    managementUrl: url,
    installId,
    managedUpgrades: false,
    cloud: "other",
    commandPublicKey,
    window: null,
    agentNamespace: "openbot-system",
    product: {
      chart: "openbot",
      releaseName: "openbot",
      namespace: "openbot",
      helmRelease: "openbot",
      ociRepository: "openbot",
      pinsConfigMap: "openbot-agent-pins",
      source: {
        url: "oci://registry.example.test/charts/openbot",
        digest: null,
        insecure: false,
        pullSecret: null,
        verify: null,
      },
      release: {
        serviceAccountName: "openbot-deployer",
        timeout: "15m",
        valuesFrom: [],
      },
    },
    backup: { kind: "none", timeoutSeconds: 900 },
    stateConfigMap: "openbot-agent-state",
    supportBundle: { pvc: "openbot-support-bundles" },
    ...extra,
  }) as ReadyAgent["config"];
}

function readyAgent(config: ReadyAgent["config"]): ReadyAgent {
  return {
    config,
    credentials: { cert: pki.client.cert, key: pki.client.key, ca: pki.ca },
    jobs: { backup: "kind: Job\n", supportBundle: "kind: Job\n" },
  };
}

function running(ready: ReadyAgent, kube: Kube, url: string) {
  const lines: { message: string; fields?: Record<string, unknown> }[] = [];
  const client = new ManagementClient(url, ready.credentials);
  const management = new ManagementAgent(
    ready,
    kube,
    client,
    (message, fields) => lines.push({ message, fields }),
  );
  return { management, client, lines };
}

const restart = (id: string) => ({
  id,
  kind: "restart" as const,
  args: { workload: "openbot-server" },
});

function keyState(api: FakeKubeApi) {
  const map = api.object("ConfigMap", "openbot-system", "openbot-agent-state");
  const value = (map as { data?: Record<string, string> } | undefined)?.data?.[
    "command-keys.json"
  ];
  return value
    ? (JSON.parse(value) as { staged: { keyId: string }[]; revoked: string[] })
    : null;
}

/** A restart command signed by `privateKey`, naming `keyId` (or no key) and this install. */
function signedWith(privateKey: CryptoKey, id: string, keyId?: string) {
  const now = Date.now();
  const unsigned: UnsignedCommand = {
    ...restart(id),
    installId,
    ...(keyId ? { keyId } : {}),
    issuedAt: new Date(now - 1000).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
  };
  return signCommand(unsigned, privateKey);
}

test(
  "a service that switches to a key the agent was never given gets every command and desired state refused",
  async () => {
    const { fleet, url } = await service();
    const { kube } = await cluster();
    const { management, lines } = running(
      readyAgent(agentConfig(url, fleet.publicKey)),
      kube,
      url,
    );
    await fleet.command(restart("before-switch"));
    await management.tick();
    expect(fleet.results.map((r) => [r.commandId, r.ok])).toEqual([
      ["before-switch", true],
    ]);
    // Staged and switched between two heartbeats: the agent never saw the new key published.
    const next = await fleet.stageKey();
    fleet.switchKey();
    await fleet.command(restart("after-switch"));
    await management.tick();
    expect(fleet.results.map((r) => r.commandId)).toEqual(["before-switch"]);
    const reason = `signed by ${next}, a key this agent does not trust`;
    expect(lines).toContainEqual({
      message: "command ignored",
      fields: { id: "after-switch", reason },
    });
    expect(lines).toContainEqual({
      message: "desired state refused",
      fields: { reason },
    });
  },
  TIMEOUT_MS,
);

test(
  "a key staged by the signed desired state is trusted before the switch, and the old key, revoked, is refused for good",
  async () => {
    const { fleet, url } = await service();
    const { api, kube } = await cluster();
    const ready = readyAgent(agentConfig(url, fleet.publicKey));
    const { management, lines } = running(ready, kube, url);
    await management.tick();
    expect(fleet.keyed.at(-1)).toBe(true);

    const old = fleet.keyId;
    const next = await fleet.stageKey();
    await management.tick();
    expect(keyState(api)?.staged.map((key) => key.keyId)).toEqual([next]);
    expect(lines).toContainEqual({
      message: "command key",
      fields: { change: `staged ${next}` },
    });

    fleet.switchKey();
    await fleet.command(restart("signed-by-new"));
    await management.tick();
    expect(fleet.results.map((r) => [r.commandId, r.ok])).toEqual([
      ["signed-by-new", true],
    ]);

    fleet.revoked = [old];
    await management.tick();
    expect(keyState(api)?.revoked).toEqual([old]);

    const oldKey = fleet.retired.get(old);
    if (!oldKey) throw new Error("the old key was not kept");
    const refused = `signed by ${old}, a key this agent does not trust`;
    await management.handleCommands([
      await signedWith(oldKey, "signed-by-old", old),
    ]);
    expect(lines).toContainEqual({
      message: "command ignored",
      fields: { id: "signed-by-old", reason: refused },
    });
    // Unnamed, the old key verifies nothing either: it is no longer trusted at all.
    await management.handleCommands([
      await signedWith(oldKey, "unnamed-by-old"),
    ]);
    expect(lines).toContainEqual({
      message: "command ignored",
      fields: { id: "unnamed-by-old", reason: "signature does not verify" },
    });

    // A restarted agent reads the staged key and the revocation from its state, chart unchanged.
    const restarted = running(ready, kube, url);
    await restarted.management.handleCommands([
      await signedWith(oldKey, "old-after-restart", old),
    ]);
    expect(restarted.lines).toContainEqual({
      message: "command ignored",
      fields: { id: "old-after-restart", reason: refused },
    });
    await fleet.command(restart("new-after-restart"));
    await restarted.management.tick();
    expect(fleet.results.map((r) => r.commandId)).toContain(
      "new-after-restart",
    );
  },
  TIMEOUT_MS,
);

test("a desired state never revokes the key that signed it, nor stages a key under another key's id", async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey),
  );
  const publicKey = Buffer.from(raw).toString("base64");
  const keyId = await commandKeyId(publicKey);
  const signer = "ed25519:0000000000000000";
  const { state, changes } = await applyCommandKeys(
    { staged: [], revoked: [] },
    {
      trust: [{ keyId: "ed25519:1111111111111111", publicKey }],
      revoke: [signer],
    },
    signer,
    [],
  );
  expect(state).toEqual({ staged: [], revoked: [] });
  expect(changes).toEqual([
    `not revoked: ${signer} signed this desired state`,
    "not staged: ed25519:1111111111111111 is not that key's id",
  ]);
  // Revoked and trusted in the same desired state: revoked wins, and stays so.
  const both = await applyCommandKeys(
    { staged: [], revoked: [] },
    { trust: [{ keyId, publicKey }], revoke: [keyId] },
    signer,
    [],
  );
  expect(both.state).toEqual({ staged: [], revoked: [keyId] });
});

test(
  "with unnamed signatures refused, a command that names no key is refused, and a named one runs",
  async () => {
    const { fleet, url } = await service();
    const { kube } = await cluster();
    const { management, lines } = running(
      readyAgent(
        agentConfig(url, fleet.publicKey, { acceptUnkeyedSignatures: false }),
      ),
      kube,
      url,
    );
    const key = fleet.retired.get(fleet.keyId);
    expect(key).toBeUndefined();
    // The service signs named commands for this agent: they run.
    await fleet.command(restart("named"));
    await management.tick();
    expect(fleet.results.map((r) => r.commandId)).toEqual(["named"]);
    // One signed by the same key but naming none, as a service from before key ids sends it.
    const current = await fleet.stageKey();
    fleet.switchKey();
    const previous = [...fleet.retired.values()][0];
    if (!previous) throw new Error("no key");
    await management.handleCommands([await signedWith(previous, "unnamed")]);
    expect(lines).toContainEqual({
      message: "command ignored",
      fields: { id: "unnamed", reason: "names no signing key" },
    });
    expect(current).toMatch(/^ed25519:[0-9a-f]{16}$/);
  },
  TIMEOUT_MS,
);

/** The agent's own Secret, kept in memory as the API server keeps its data. */
function memorySecret(initial: Record<string, string>) {
  let data: Record<string, string> | null = { ...initial };
  const store: SecretStore & { data: () => Record<string, string> | null } = {
    read: async () => (data ? { ...data } : null),
    write: async (next) => {
      data = { ...next };
    },
    data: () => data,
  };
  return store;
}

test(
  "the certificate is renewed at two thirds of its life, written to the agent's Secret, and used for the next heartbeat",
  async () => {
    const { fleet, url } = await service();
    const { kube } = await cluster();
    const ready = readyAgent(agentConfig(url, fleet.publicKey));
    const { management, client } = running(ready, kube, url);
    const secret = memorySecret({
      "tls.crt": pki.client.cert,
      "tls.key": pki.client.key,
      "ca.crt": pki.ca,
    });
    const { dueAt, lifetimeMs, serial } = renewalDue(pki.client.cert);
    const clock = { now: new Date(dueAt.getTime() - lifetimeMs / 10) };
    const lines: string[] = [];
    management.renewal = new CertificateRenewal(
      ready,
      client,
      secret,
      (message) => lines.push(message),
      () => clock.now,
    );
    await management.tick();
    expect(fleet.renewed).toEqual([]);

    clock.now = new Date(dueAt.getTime() + 1000);
    const heartbeats = fleet.heartbeats.length;
    await management.tick();
    expect(fleet.renewed).toHaveLength(1);
    const renewed = fleet.renewed[0] ?? "";
    expect(renewalDue(renewed).serial).not.toBe(serial);
    expect(ready.credentials.cert).toBe(renewed);
    expect(ready.credentials.key).not.toBe(pki.client.key);
    expect(secret.data()).toEqual({
      "tls.crt": renewed,
      "tls.key": ready.credentials.key,
      "ca.crt": pki.ca,
    });
    expect(lines).toContain("certificate renewed");
    // The heartbeat after the renewal went with the new certificate, and was answered.
    expect(fleet.heartbeats.length).toBe(heartbeats + 1);
    // Not renewed again: the new certificate, issued now, is not due.
    clock.now = new Date();
    await management.tick();
    expect(fleet.renewed).toHaveLength(1);
    expect(fleet.heartbeats.length).toBe(heartbeats + 2);
  },
  TIMEOUT_MS,
);

test(
  "a renewed certificate is used only once it is in the Secret, and a Secret write that keeps failing never stops the next renewal",
  async () => {
    const { fleet, url } = await service();
    const { kube } = await cluster();
    const ready = readyAgent(agentConfig(url, fleet.publicKey));
    const { management, client } = running(ready, kube, url);
    const memory = memorySecret({
      "tls.crt": pki.client.cert,
      "tls.key": pki.client.key,
      "ca.crt": pki.ca,
    });
    // Refuses every write, or only a write that changes the certificate (the one after a renewal).
    let refuse: "all" | "new certificate" | "none" = "all";
    const secret: SecretStore = {
      read: memory.read,
      write: async (next) => {
        const changes = next["tls.crt"] !== memory.data()?.["tls.crt"];
        if (refuse === "all" || (refuse === "new certificate" && changes))
          throw new Error("secrets is forbidden");
        await memory.write(next);
      },
    };
    const { dueAt, lifetimeMs } = renewalDue(pki.client.cert);
    const clock = { now: new Date(dueAt.getTime() + 1000) };
    const lines: string[] = [];
    management.renewal = new CertificateRenewal(
      ready,
      client,
      secret,
      (message, fields) => lines.push(`${message} ${fields?.error ?? ""}`),
      () => clock.now,
    );
    const later = () => {
      clock.now = new Date(clock.now.getTime() + lifetimeMs / 40);
    };

    // A Secret it cannot write: no certificate asked for, the current one kept, heartbeats go on.
    const heartbeats = fleet.heartbeats.length;
    await management.tick();
    expect(fleet.renewed).toEqual([]);
    expect(ready.credentials.cert).toBe(pki.client.cert);
    expect(fleet.heartbeats.length).toBe(heartbeats + 1);
    expect(lines.at(-1)).toContain("cannot write its Secret");

    // Only the write of the new certificate fails (the pod stopped before it, say): issued, not used.
    refuse = "new certificate";
    later();
    await management.tick();
    expect(fleet.renewed).toHaveLength(1);
    expect(ready.credentials.cert).toBe(pki.client.cert);
    expect(memory.data()?.["tls.crt"]).toBe(pki.client.cert);
    expect(lines.at(-1)).toContain("is not used");
    expect(fleet.heartbeats.length).toBe(heartbeats + 2);

    // Still failing: the agent keeps asking, each time for a new key, never stuck on the old answer.
    later();
    await management.tick();
    expect(fleet.renewed).toHaveLength(2);
    expect(ready.credentials.cert).toBe(pki.client.cert);

    // The Secret writable again: the next renewal is saved, then used.
    refuse = "none";
    later();
    await management.tick();
    expect(fleet.renewed).toHaveLength(3);
    const renewed = fleet.renewed[2] ?? "";
    expect(ready.credentials.cert).toBe(renewed);
    expect(memory.data()?.["tls.crt"]).toBe(renewed);
    expect(memory.data()?.["tls.key"]).toBe(ready.credentials.key);
    expect(lines.at(-1)).toContain("certificate renewed");
    expect(fleet.heartbeats.length).toBe(heartbeats + 4);
  },
  TIMEOUT_MS,
);

test("a certificate mounted from the customer's Secret is never renewed: the agent says once to replace it", async () => {
  const lines: string[] = [];
  const requests: string[] = [];
  const ready = readyAgent(
    agentConfig(
      "https://127.0.0.1:1",
      "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    ),
  );
  const { dueAt } = renewalDue(pki.client.cert);
  const renewal = new CertificateRenewal(
    ready,
    {
      renewCertificate: async (csrPem: string) => {
        requests.push(csrPem);
        throw new Error("not asked");
      },
      useCredentials: () => {},
    },
    null,
    (message) => lines.push(message),
    () => new Date(dueAt.getTime() + 1000),
  );
  await renewal.renewIfDue();
  await renewal.renewIfDue();
  expect(requests).toEqual([]);
  expect(
    lines.filter((line) => line.includes("mounted from your Secret")),
  ).toHaveLength(1);
});
