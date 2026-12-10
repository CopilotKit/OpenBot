import { describe, expect, test } from "bun:test";
import {
  type IntelligenceManifest,
  planIntelligenceUpgrade,
} from "../../shared/intelligence-manifest";

/** An Intelligence upgrade manifest as scripts/platform-release.mjs publishes it. */
function manifest(
  version: string,
  options: { from?: string[]; to?: string; databaseFrom?: string[] } = {},
): IntelligenceManifest {
  return {
    schemaVersion: 1,
    product: "intelligence",
    version,
    compatibility: {
      database: {
        from: options.databaseFrom ?? [],
        to: options.to ?? "000132.sql",
        rollbackCompatible: false,
      },
    },
    upgrade: {
      fromVersions: options.from ?? [],
      requiresDowntime: false,
      recovery: "restart-previous",
    },
    capabilities: ["platform-management.v1"],
  };
}

describe("planIntelligenceUpgrade", () => {
  test("a release that names no version it upgrades from (Intelligence's own default) upgrades any earlier one", () => {
    expect(
      planIntelligenceUpgrade(manifest("0.18.0-mu.1"), manifest("0.18.0-mu.2")),
    ).toEqual({ allowed: true, reasons: [] });
    expect(
      planIntelligenceUpgrade(manifest("0.17.9"), manifest("0.18.0")).allowed,
    ).toBe(true);
  });

  test("an empty list never allows a downgrade or the same version", () => {
    const older = planIntelligenceUpgrade(
      manifest("0.18.0"),
      manifest("0.17.9"),
    );
    expect(older.allowed).toBe(false);
    expect(older.reasons[0]).toContain("is not newer than 0.18.0");
    expect(
      planIntelligenceUpgrade(manifest("0.18.0"), manifest("0.18.0")).allowed,
    ).toBe(false);
    expect(
      planIntelligenceUpgrade(manifest("0.18.0"), manifest("0.18.0-rc.1"))
        .allowed,
    ).toBe(false);
  });

  test("a release that names its versions upgrades only from them (N-2 is refused)", () => {
    const n2 = planIntelligenceUpgrade(
      manifest("0.18.0-mu.1"),
      manifest("0.18.0-mu.3", { from: ["0.18.0-mu.2"] }),
    );
    expect(n2).toEqual({
      allowed: false,
      reasons: ["0.18.0-mu.3 does not upgrade from 0.18.0-mu.1"],
    });
    expect(
      planIntelligenceUpgrade(
        manifest("0.18.0-mu.2"),
        manifest("0.18.0-mu.3", { from: ["v0.18.0-mu.2"] }),
      ).allowed,
    ).toBe(true);
  });

  test("the database: empty `from` takes any earlier migration; a named list only those", () => {
    expect(
      planIntelligenceUpgrade(
        manifest("0.18.0", { to: "000131.sql" }),
        manifest("0.18.1", { to: "000132.sql" }),
      ).allowed,
    ).toBe(true);
    const named = planIntelligenceUpgrade(
      manifest("0.18.0", { to: "000130.sql" }),
      manifest("0.18.1", { to: "000132.sql", databaseFrom: ["000131.sql"] }),
    );
    expect(named.reasons).toEqual([
      "0.18.1 does not migrate from database 000130.sql",
    ]);
  });
});
