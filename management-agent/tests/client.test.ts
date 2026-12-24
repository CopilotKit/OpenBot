/**
 * The agent's connection to the management service over real mutual TLS: a test CA issues the
 * server's certificate and the install's client certificate, and the service refuses any client
 * without a certificate from that CA.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  setDefaultTimeout,
} from "bun:test";
import { rmSync } from "node:fs";
import { ManagementClient } from "../src/client";
import {
  FakeManagementService,
  makePki,
  type TestPki,
} from "./fake-management-service";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (10 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const installId = "6f1c1a52-2f0e-4c3b-9b1e-6a3f0f6b2d11";
let pki: TestPki;
let service: FakeManagementService;
let url = "";

const heartbeat = () => ({
  installId,
  agentVersion: "0.1.0",
  cloud: "other" as const,
  openbot: { version: "v1.1.0", chartVersion: "0.1.0", imageDigests: {} },
  intelligence: { chartVersion: "none" },
  lastAppliedMigration: null,
  flux: { helmReleases: [] },
  pods: [],
  upgrade: { state: "idle" as const, targetVersion: null, journal: null },
  sentAt: new Date().toISOString(),
});

beforeAll(() => {
  pki = makePki(installId, ["127.0.0.1"]);
});
// Each test its own service: what one test sent it is never counted in the next, in any order.
beforeEach(async () => {
  service = new FakeManagementService(pki, installId);
  url = `https://127.0.0.1:${await service.start()}`;
});
afterEach(() => service.stop());
afterAll(() => {
  rmSync(pki.directory, { recursive: true, force: true });
});

describe("management client", () => {
  test("sends a heartbeat with the install's certificate and reads the reply and its signed commands", async () => {
    await service.command({ id: "c1", kind: "pause", args: {} });
    const client = new ManagementClient(url, { ...pki.client, ca: pki.ca });
    const reply = await client.heartbeat(heartbeat());
    expect(service.heartbeats).toHaveLength(1);
    // The command, and the signed desired state every reply carries.
    expect(
      reply.commands.map((entry) => (entry as { kind: string }).kind),
    ).toEqual(["pause", "desired-state"]);
    // It says it reads commands bound to its install, so the command names it, and the signed
    // desired state carries the cut-over.
    expect(service.bound).toEqual([true]);
    expect(reply.commands).toContainEqual(
      expect.objectContaining({ id: "c1", installId }),
    );
    expect(reply.commands).toContainEqual(
      expect.objectContaining({ kind: "desired-state", boundCommands: true }),
    );
    await client.result({
      commandId: "c1",
      ok: true,
      reason: "paused",
      finishedAt: new Date().toISOString(),
    });
    expect(service.results.map((result) => result.commandId)).toEqual(["c1"]);
  });

  test("a certificate from another CA, or none, never reaches the service", async () => {
    const stranger = new ManagementClient(url, { ...pki.stranger, ca: pki.ca });
    await expect(stranger.heartbeat(heartbeat())).rejects.toThrow();
    const anonymous = new ManagementClient(url, {
      cert: "",
      key: "",
      ca: pki.ca,
    });
    await expect(anonymous.heartbeat(heartbeat())).rejects.toThrow();
    expect(service.heartbeats).toHaveLength(0);
  });

  test("a server the agent's CA did not issue is refused", async () => {
    const client = new ManagementClient(url, {
      ...pki.client,
      ca: pki.stranger.cert,
    });
    await expect(client.heartbeat(heartbeat())).rejects.toThrow();
  });
});
