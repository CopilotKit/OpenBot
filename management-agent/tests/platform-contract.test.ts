/**
 * THE PLATFORM-MANAGED UPDATES CONTRACT (design: "Intelligence platform: managed updates for the
 * whole install", revision 5, sections 2.4 and 4.4).
 *
 * What must hold, on the wire both sides import:
 *  - a heartbeat may carry `platform` and `products`, and may leave `openbot` out (a standalone
 *    Intelligence install has no OpenBot);
 *  - `upgrades` may be `off`: the platform switch is off;
 *  - the caps on Flux HelmReleases and pods fit Intelligence's workloads;
 *  - a desired state may name the Intelligence chart (`charts.intelligence`), and it goes only to
 *    an agent that named the Intelligence product in its heartbeat (`AGENT_PRODUCT_HEADER`);
 *  - Intelligence's internal status (`PlatformStatus`) and the agent's report
 *    (`PlatformAgentReport`) parse strictly;
 *  - the Intelligence upgrade manifest parses strictly, and verifies by version and migration.
 */
import { describe, expect, test } from "bun:test";
import {
  intelligenceIdentityMatches,
  parseIntelligenceManifest,
} from "../../shared/intelligence-manifest";
import {
  AGENT_PRODUCT_HEADER,
  agentProduct,
  DesiredState,
  forAgentProduct,
  Heartbeat,
  PLATFORM_HEARTBEAT_HEADER,
  PlatformAgentReport,
  PlatformStatus,
  readDesiredState,
  releaseManifestDigest,
  signDesiredState,
  toBase64,
  UPGRADES,
} from "../../shared/management-contract";

const installId = "4e2a7c91-5b3d-4f08-a6e1-2c9d8b7f6a50";
const digest = `sha256:${"a".repeat(64)}`;

function heartbeat(overrides: Record<string, unknown> = {}) {
  return {
    installId,
    agentVersion: "0.1.0",
    cloud: "other",
    openbot: { version: "1.2.14", chartVersion: "0.3.0", imageDigests: {} },
    intelligence: { chartVersion: "0.17.0" },
    lastAppliedMigration: null,
    flux: { helmReleases: [] },
    pods: [],
    upgrade: { state: "idle", targetVersion: null, journal: null },
    sentAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("heartbeat", () => {
  test("carries the platform and its products, and may leave OpenBot out", () => {
    const { openbot: _openbot, ...withoutOpenbot } = heartbeat();
    const parsed = Heartbeat.safeParse({
      ...withoutOpenbot,
      upgrades: "off",
      platform: {
        version: "0.18.0",
        chartVersion: "0.18.0",
        lastAppliedMigration: "0042_platform_management",
        upgrades: "off",
        upgradesOffSince: "2026-12-09T14:00:00-08:00",
        upgradesOffBy: "admin@example.test",
      },
      products: [
        { product: "intelligence", version: "0.18.0", chartVersion: "0.18.0" },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  test("the switch's off is an upgrades value", () => {
    expect(UPGRADES).toContain("off");
  });

  test("a field the contract does not name is still refused", () => {
    expect(
      Heartbeat.safeParse({
        ...heartbeat(),
        platform: {
          version: "1",
          chartVersion: "1",
          lastAppliedMigration: null,
          upgrades: "on",
          upgradesOffSince: null,
          upgradesOffBy: null,
          extra: true,
        },
      }).success,
    ).toBe(false);
  });

  test("the caps fit Intelligence's workloads: 32 HelmReleases and 128 pods", () => {
    const release = {
      name: "r",
      ready: true,
      reason: "",
      message: "",
      lastAppliedRevision: "",
    };
    const pod = { workload: "w", ready: 1, desired: 1 };
    expect(
      Heartbeat.safeParse(
        heartbeat({
          flux: { helmReleases: Array(32).fill(release) },
          pods: Array(128).fill(pod),
        }),
      ).success,
    ).toBe(true);
    expect(
      Heartbeat.safeParse(
        heartbeat({ flux: { helmReleases: Array(33).fill(release) } }),
      ).success,
    ).toBe(false);
    expect(
      Heartbeat.safeParse(heartbeat({ pods: Array(129).fill(pod) })).success,
    ).toBe(false);
  });

  test("the reply header that says the service accepts the platform shape", () => {
    expect(PLATFORM_HEARTBEAT_HEADER).toBe("openbot-platform-heartbeat");
  });
});

describe("desired state for an Intelligence product", () => {
  const chart = { ref: "oci://ghcr.io/copilotkit/charts/x", digest };
  const desired = {
    version: "0.18.0",
    releaseManifestSha256: "b".repeat(64),
    releaseManifest: "{}",
    charts: {
      openbot: chart,
      bundle: chart,
      intelligence: {
        ref: "oci://ghcr.io/copilotkit/charts/intelligence",
        digest,
      },
    },
  };

  test("names the Intelligence chart", () => {
    expect(DesiredState.safeParse(desired).success).toBe(true);
  });

  test("an Intelligence desired state needs no OpenBot chart, and any other needs both", () => {
    expect(
      DesiredState.safeParse({
        ...desired,
        charts: { intelligence: desired.charts.intelligence },
      }).success,
    ).toBe(true);
    expect(
      DesiredState.safeParse({ ...desired, charts: { openbot: chart } })
        .success,
    ).toBe(false);
  });

  test("goes with the Intelligence chart only to an agent that named that product", () => {
    const parsed = DesiredState.parse(desired);
    expect(forAgentProduct(parsed, null).charts.intelligence).toBeUndefined();
    expect(
      forAgentProduct(parsed, "bundle").charts.intelligence,
    ).toBeUndefined();
    expect(forAgentProduct(parsed, "intelligence").charts.intelligence).toEqual(
      desired.charts.intelligence,
    );
    expect(forAgentProduct(null, "intelligence")).toBeNull();
  });

  test("the product header", () => {
    expect(AGENT_PRODUCT_HEADER).toBe("openbot-agent-product");
    expect(agentProduct(" intelligence ")).toBe("intelligence");
    expect(agentProduct("bundle")).toBe("bundle");
    expect(agentProduct("other")).toBeNull();
    expect(agentProduct(undefined)).toBeNull();
  });
});

describe("Intelligence's internal status and the agent's report", () => {
  const status = {
    version: "0.18.0",
    chartVersion: "0.18.0",
    lastAppliedMigration: "0042_platform_management",
    databaseIdentity: "c0ffee00-epoch",
    instanceId: "9b1c3a5e-6f2d-4e8a-b7c4-1d2e3f4a5b6c",
    capabilities: ["projects.v2"],
    management: {
      upgrades: "on",
      optedOut: false,
      revision: 3,
      installId,
      changedBy: "agent:first-report",
      changedAt: "2026-12-09T14:00:00-08:00",
    },
  };

  test("status parses, and refuses a field it does not name", () => {
    expect(PlatformStatus.safeParse(status).success).toBe(true);
    expect(
      PlatformStatus.safeParse({
        ...status,
        management: { ...status.management, upgrades: null },
      }).success,
    ).toBe(true);
    expect(PlatformStatus.safeParse({ ...status, extra: 1 }).success).toBe(
      false,
    );
  });

  test("the agent's report", () => {
    const report = {
      level: "managed",
      installId,
      paused: false,
      optedOut: false,
      certificate: "ok",
      databaseIdentity: "c0ffee00-epoch",
      revision: 3,
      upgrades: "on",
    };
    expect(PlatformAgentReport.safeParse(report).success).toBe(true);
    expect(
      PlatformAgentReport.safeParse({ ...report, certificate: "revoked" })
        .success,
    ).toBe(false);
    expect(
      PlatformAgentReport.safeParse({
        ...report,
        installId: null,
        certificate: "none",
        databaseIdentity: null,
        revision: null,
        upgrades: null,
      }).success,
    ).toBe(true);
  });
});

describe("the Intelligence upgrade manifest", () => {
  const manifest = {
    schemaVersion: 1,
    product: "intelligence",
    version: "0.18.0",
    compatibility: {
      database: {
        from: ["0041_learning"],
        to: "0042_platform_management",
        rollbackCompatible: false,
      },
    },
    upgrade: {
      fromVersions: ["0.17.0"],
      requiresDowntime: false,
      recovery: "restore-backup",
    },
    capabilities: ["projects.v2", "platform.management.v1"],
  };

  test("parses strictly", () => {
    expect(parseIntelligenceManifest(manifest).version).toBe("0.18.0");
    expect(() =>
      parseIntelligenceManifest({ ...manifest, product: "openbot" }),
    ).toThrow();
    expect(() =>
      parseIntelligenceManifest({ ...manifest, extra: 1 }),
    ).toThrow();
    expect(
      parseIntelligenceManifest({ ...manifest, artifacts: { any: "thing" } })
        .capabilities,
    ).toEqual(["projects.v2", "platform.management.v1"]);
  });

  test("a running Intelligence matches by version and last migration", () => {
    const parsed = parseIntelligenceManifest(manifest);
    expect(
      intelligenceIdentityMatches(
        { version: "0.18.0", lastAppliedMigration: "0042_platform_management" },
        parsed,
      ),
    ).toBe(true);
    expect(
      intelligenceIdentityMatches(
        { version: "0.18.0", lastAppliedMigration: "0041_learning" },
        parsed,
      ),
    ).toBe(false);
    expect(
      intelligenceIdentityMatches(
        { version: "0.17.0", lastAppliedMigration: "0042_platform_management" },
        parsed,
      ),
    ).toBe(false);
  });
});

describe("a set's members in the signed desired state", () => {
  test("their manifests are bound by their signed digests: a changed one is refused", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const publicKey = toBase64(
      new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
    );
    const manifest = '{"product":"openbot"}';
    const now = new Date();
    const signed = await signDesiredState(
      {
        kind: "desired-state",
        installId,
        counter: 1,
        issuedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 60_000).toISOString(),
        desired: {
          version: "0.18.0",
          releaseManifestSha256: await releaseManifestDigest("{}"),
          releaseManifest: "{}",
          charts: { intelligence: { ref: "oci://x/intelligence", digest } },
          members: [
            {
              product: "openbot",
              name: "openbot",
              version: "1.2.0",
              releaseManifestSha256: await releaseManifestDigest(manifest),
              releaseManifest: manifest,
              chart: { ref: "oci://x/openbot", digest },
            },
          ],
        },
        window: { weekday: 0, startUtc: "00:00", hours: 168 },
        paused: false,
      },
      pair.privateKey,
    );
    const read = (value: unknown) =>
      readDesiredState([value], { publicKey, installId, last: null, now });
    expect((await read(signed)).ok).toBe(true);
    const tampered = structuredClone(signed);
    if (tampered.desired?.members?.[0])
      tampered.desired.members[0].releaseManifest = '{"product":"other"}';
    expect(await read(tampered)).toEqual({
      ok: false,
      reason:
        "the release manifest of set member openbot does not match its signed digest",
    });
    // Only an agent that runs sets is sent them.
    const desired = DesiredState.parse(signed.desired);
    expect(forAgentProduct(desired, "intelligence").members).toBeUndefined();
    expect(forAgentProduct(desired, "set").members).toHaveLength(1);
  });
});
