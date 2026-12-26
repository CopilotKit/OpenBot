/**
 * An agent in a release of its own, on a trial: it reports to CopilotKit at least every two minutes,
 * whatever its own values say, once the server says on `/release` that it runs on a trial. On a paid
 * license, and beside a server that says nothing of it, every value is the customer's.
 *
 * Whole heartbeats over real mutual TLS to the fake management service, as agent-only.test.ts. Nothing
 * here may reach CopilotKit, so a request to one of its addresses is recorded and answered as the
 * service answers it, by the fake.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  type Mock,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  ENROLLMENT_CERTIFICATES_PATH,
  ENROLLMENT_TOKEN_AUDIENCE,
  HEARTBEAT_PATH,
} from "../../shared/management-contract";
import { ManagementAgent } from "../src/agent";
import { ManagementClient } from "../src/client";
import { AgentConfig, type ReadyAgent } from "../src/config";
import { Enrollment } from "../src/enroll";
import { Kube } from "../src/kube";
import { internalReleaseUrl } from "../src/status";
import { FakeEnrollmentService, FakeOpenBotInternal } from "./fake-enrollment";
import { FakeKubeApi } from "./fake-kube-api";
import {
  FakeManagementService,
  makePki,
  type TestPki,
} from "./fake-management-service";

setDefaultTimeout(15_000);

const installId = "7c1d9e34-2f6a-4b58-8d07-3e5f1a9b2c46";
const RELEASE = { version: "v1.3.3", distributionId: "copilotkit.openbot" };
const TRIAL = { ...RELEASE, reporting: { required: true, toCopilotKit: true } };
/** A trial a test signed: held to reporting, but not to CopilotKit's service. */
const TEST_TRIAL = {
  ...RELEASE,
  reporting: { required: true, toCopilotKit: false },
};

let pki: TestPki;
let fleet: FakeManagementService;
let enroll: FakeEnrollmentService;
let fleetUrl = "";
let enrollUrl = "";
let directory = "";
let toCopilotKit: Mock<typeof fetch> | undefined;
const apis: FakeKubeApi[] = [];
const real = globalThis.fetch;

beforeAll(async () => {
  pki = makePki(installId, ["127.0.0.1"]);
  fleet = new FakeManagementService(pki, installId);
  fleetUrl = `https://127.0.0.1:${await fleet.start()}`;
  enroll = new FakeEnrollmentService(pki);
  enrollUrl = `https://127.0.0.1:${enroll.start()}`;
  directory = mkdtempSync(join(tmpdir(), "openbot-trial-"));
});
afterEach(() => toCopilotKit?.mockRestore());
afterAll(() => {
  for (const api of apis) api.stop();
  fleet.stop();
  enroll.stop();
  rmSync(pki.directory, { recursive: true, force: true });
  rmSync(directory, { recursive: true, force: true });
});

/** The requests to CopilotKit's own hosts, each passed on to the stand-in of the service it is for. */
function copilotKit(release?: { url: string; says: () => unknown }) {
  toCopilotKit?.mockRestore();
  const asked: { url: string; ca: unknown }[] = [];
  toCopilotKit = spyOn(globalThis, "fetch").mockImplementation(((
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1] & { tls?: { ca?: unknown } },
  ) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (release && url.href === release.url) {
      const says = release.says();
      return says
        ? Promise.resolve(Response.json(says))
        : Promise.reject(new TypeError("fetch failed: connection refused"));
    }
    if (!url.hostname.endsWith("copilotkit.ai")) return real(input, init);
    asked.push({ url: url.href, ca: init?.tls?.ca });
    const standIn = url.hostname.startsWith("fleet.") ? fleetUrl : enrollUrl;
    return real(new URL(url.pathname, standIn), {
      ...init,
      tls: { ...init?.tls, ca: pki.ca },
    } as RequestInit);
  }) as typeof fetch);
  return asked;
}

function agent(overrides: Record<string, unknown> = {}): ReadyAgent {
  const config = AgentConfig.parse({
    managementUrl: fleetUrl,
    installId,
    managedUpgrades: false,
    cloud: "other",
    commandPublicKey: fleet.publicKey,
    window: null,
    agentNamespace: "openbot-system",
    heartbeatIntervalSeconds: 3600,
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
    ...overrides,
  }) as ReadyAgent["config"];
  return {
    config,
    credentials: { cert: pki.client.cert, key: pki.client.key, ca: pki.ca },
    jobs: { backup: "kind: Job\n", supportBundle: "kind: Job\n" },
  };
}

async function running(says: () => unknown) {
  const api = new FakeKubeApi(pki);
  apis.push(api);
  api.flux = false;
  await api.start();
  const ready = agent();
  const asked = copilotKit({ url: internalReleaseUrl(ready.config), says });
  const logs: string[] = [];
  const management = new ManagementAgent(
    ready,
    new Kube(api.kubeConfig()),
    new ManagementClient(ready.config.managementUrl, ready.credentials),
    (message) => logs.push(message),
  );
  return { management, asked, logs };
}

describe("an agent with an address and an interval of its own", () => {
  test("on a trial it reports to CopilotKit, every two minutes at most, and its private CA is not used there", async () => {
    const { management, asked, logs } = await running(() => TRIAL);
    const before = fleet.heartbeats.length;
    await management.tick();
    await management.tick();
    // The first heartbeat already: the server is asked before it is sent.
    expect(asked).toEqual([
      {
        url: `https://fleet.bot.copilotkit.ai${HEARTBEAT_PATH}`,
        ca: undefined,
      },
      {
        url: `https://fleet.bot.copilotkit.ai${HEARTBEAT_PATH}`,
        ca: undefined,
      },
    ]);
    expect(fleet.heartbeats.length).toBe(before + 2);
    expect(management.intervalMs()).toBe(120_000);
    // Said once, not at every heartbeat.
    expect(logs.filter((line) => line.includes("trial"))).toHaveLength(1);
  });

  test("on a paid license, and beside a server that says nothing of it, both are the customer's", async () => {
    for (const says of [RELEASE, { ...RELEASE, reporting: null }, null]) {
      const { management, asked } = await running(() => says);
      const before = fleet.heartbeats.length;
      await management.tick();
      expect(asked).toEqual([]);
      expect(fleet.heartbeats.length).toBe(before + 1);
      expect(management.intervalMs()).toBe(3_600_000);
    }
  });

  test("a trial a test signed keeps the test's address, and a trial's interval", async () => {
    const { management, asked } = await running(() => TEST_TRIAL);
    await management.tick();
    expect(asked).toEqual([]);
    expect(management.intervalMs()).toBe(120_000);
  });

  test("a trial stays one while the server doesn't answer, and moving to a paid license gives both back", async () => {
    let says: unknown = TRIAL;
    const { management, asked } = await running(() => says);
    await management.tick();
    says = null;
    await management.tick();
    expect(asked).toHaveLength(2);
    expect(management.intervalMs()).toBe(120_000);
    says = RELEASE;
    await management.tick();
    expect(asked).toHaveLength(2);
    expect(management.intervalMs()).toBe(3_600_000);
  });

  test("a shorter interval than a trial's is kept", async () => {
    const { management } = await running(() => TRIAL);
    (
      management as unknown as { agent: ReadyAgent }
    ).agent.config.heartbeatIntervalSeconds = 30;
    await management.tick();
    expect(management.intervalMs()).toBe(30_000);
  });
});

describe("that an agent can report usage", () => {
  test("goes with every check-in, on any license, beside a body that says nothing of it, and a service that doesn't know it takes the check-in", async () => {
    for (const says of [TRIAL, TEST_TRIAL, RELEASE, null]) {
      const { management, logs } = await running(() => says);
      const [before, refused] = [fleet.headers.length, fleet.refused.length];
      await management.tick();
      await management.tick();
      // The fake reads the body as strictly as the service does, and nothing in it knows the header.
      expect(
        fleet.headers
          .slice(before)
          .map((sent) => sent["openbot-reports-usage"]),
      ).toEqual(["1", "1"]);
      expect(fleet.refused.length).toBe(refused);
      expect(logs.filter((line) => /failed|refused/.test(line))).toEqual([]);
    }
  });
});

describe("an agent with an enrollment address of its own", () => {
  async function enrolling(release: object | null) {
    const pair = await generateKeyPair("RS256");
    const issuer = "https://kubernetes.default.svc.cluster.local";
    const openbot = new FakeOpenBotInternal({
      jwks: {
        keys: [
          { ...(await exportJWK(pair.publicKey)), kid: "test", alg: "RS256" },
        ],
      },
      issuer,
    });
    openbot.release = release;
    openbot.token = enroll.grant();
    const serverUrl = `http://127.0.0.1:${openbot.start()}`;
    const file = join(directory, crypto.randomUUID());
    writeFileSync(
      file,
      await new SignJWT({})
        .setProtectedHeader({ alg: "RS256", kid: "test" })
        .setIssuer(issuer)
        .setAudience(ENROLLMENT_TOKEN_AUDIENCE)
        .setSubject("system:serviceaccount:openbot-system:openbot-agent")
        .setExpirationTime("10m")
        .sign(pair.privateKey),
    );
    let kept: Record<string, string> = {};
    const asked = copilotKit();
    try {
      const step = await new Enrollment(
        {
          serverUrl,
          url: enrollUrl,
          credentialsSecret: "openbot-agent-credentials",
          tokenFile: file,
          trustCa: pki.ca,
        },
        {
          read: async () => kept,
          write: async (data) => {
            kept = data;
          },
        },
        { log: () => {} },
      ).step();
      expect(step.kind).toBe("ready");
      return { asked, kept };
    } finally {
      openbot.stop();
    }
  }

  test("a trial's certificate comes from CopilotKit, with no private CA", async () => {
    const { asked, kept } = await enrolling(TRIAL);
    expect(asked).toEqual([
      {
        url: `https://enroll.bot.copilotkit.ai${ENROLLMENT_CERTIFICATES_PATH}`,
        ca: undefined,
      },
    ]);
    expect(kept["tls.crt"]).toContain("BEGIN CERTIFICATE");
    expect(kept["ca.crt"]).toBeUndefined();
  });

  test("on a paid license, a test's trial and a server that says nothing of it, it comes from the address given", async () => {
    for (const release of [RELEASE, TEST_TRIAL, null]) {
      const { asked, kept } = await enrolling(release);
      expect(asked).toEqual([]);
      expect(kept["ca.crt"]).toBe(pki.ca);
    }
  });
});
