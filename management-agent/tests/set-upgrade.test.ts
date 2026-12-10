/**
 * A SET UPGRADE'S ORDER (design "Intelligence platform: managed updates", 2.5, v2 sets): one backup
 * of every database that needs it, every product held (suspended at its old digest), Intelligence
 * first and waited for, then each product released. A failure is `recovery-required`, touches no
 * further member, rolls nothing back, and leaves the held products held.
 *
 * A pure rule over the steps the agent runs (set-upgrade.ts): what is pinned, suspended and backed up
 * in which order is the behaviour under test.
 */
import { describe, expect, test } from "bun:test";
import {
  runSetUpgrade,
  type SetJournal,
  type SetSteps,
} from "../src/set-upgrade";

function recorder(failAt?: string) {
  const calls: string[] = [];
  const journals: SetJournal[] = [];
  const logs: string[] = [];
  const step = async (name: string) => {
    calls.push(name);
    if (name === failAt) throw new Error(`${name} failed`);
  };
  const steps: SetSteps = {
    backup: async (databases) => {
      await step(`backup:${databases.join("+")}`);
      return "set-backup-1";
    },
    hold: (product) => step(`hold:${product}`),
    pinPlatform: (digest) => step(`pin:intelligence@${digest}`),
    awaitPlatform: () => step("await:intelligence"),
    release: (product, digest) => step(`release:${product}@${digest}`),
    save: async (journal) => {
      journals.push(structuredClone(journal));
    },
    log: (message) => logs.push(message),
  };
  return { calls, journals, logs, steps };
}

const set = {
  version: "set-2027.1",
  platform: { name: "intelligence", digest: "sha256:i2", needsBackup: true },
  products: [
    { name: "openbot", digest: "sha256:o2", needsBackup: true },
    { name: "other", digest: "sha256:x2", needsBackup: false },
  ],
};

describe("a set upgrade", () => {
  test("backs up every database once, holds every product, moves Intelligence first", async () => {
    const { calls, journals, logs, steps } = recorder();
    const journal = await runSetUpgrade(set, steps);
    expect(calls).toEqual([
      "backup:intelligence+openbot",
      "hold:openbot",
      "hold:other",
      "pin:intelligence@sha256:i2",
      "await:intelligence",
      "release:openbot@sha256:o2",
      "release:other@sha256:x2",
    ]);
    expect(journal.phase).toBe("accepted");
    expect(journal.moved).toEqual(["intelligence", "openbot", "other"]);
    expect(journal.held).toEqual([]);
    expect(journal.backupReference).toBe("set-backup-1");
    expect(journals.map((entry) => entry.phase)).toContain(
      "promoting-platform",
    );
    expect(logs).toEqual(
      expect.arrayContaining([
        "backup started",
        "backup done",
        "pin held: product suspended at its old digest",
        "pinned Intelligence",
        "Intelligence promotion check passed",
        "pin released: product resumed at the set's digest",
        "set accepted",
      ]),
    );
  });

  test("no member needs it: no backup", async () => {
    const { calls, steps } = recorder();
    await runSetUpgrade(
      {
        ...set,
        platform: { ...set.platform, needsBackup: false },
        products: set.products.map((p) => ({ ...p, needsBackup: false })),
      },
      steps,
    );
    expect(calls[0]).toBe("hold:openbot");
  });

  test("Intelligence never reaches the release: recovery-required, products still held, nothing rolled back", async () => {
    const { calls, journals, logs, steps } = recorder("await:intelligence");
    await expect(runSetUpgrade(set, steps)).rejects.toThrow(
      "intelligence: await:intelligence failed",
    );
    // No product was released; nothing was pinned back.
    expect(calls).toEqual([
      "backup:intelligence+openbot",
      "hold:openbot",
      "hold:other",
      "pin:intelligence@sha256:i2",
      "await:intelligence",
    ]);
    const last = journals.at(-1);
    expect(last?.phase).toBe("recovery-required");
    expect(last?.held).toEqual(["openbot", "other"]);
    expect(last?.moved).toEqual([]);
    expect(logs).toContain("recovery-required");
  });

  test("a product fails: the members after it are not touched", async () => {
    const { calls, journals, steps } = recorder("release:openbot@sha256:o2");
    await expect(runSetUpgrade(set, steps)).rejects.toThrow();
    expect(calls.at(-1)).toBe("release:openbot@sha256:o2");
    expect(calls).not.toContain("release:other@sha256:x2");
    expect(journals.at(-1)?.moved).toEqual(["intelligence"]);
    expect(journals.at(-1)?.held).toEqual(["openbot", "other"]);
  });

  test("the backup fails: nothing is held or pinned", async () => {
    const { calls, journals, steps } = recorder("backup:intelligence+openbot");
    await expect(runSetUpgrade(set, steps)).rejects.toThrow();
    expect(calls).toEqual(["backup:intelligence+openbot"]);
    expect(journals.at(-1)?.phase).toBe("recovery-required");
  });
});
