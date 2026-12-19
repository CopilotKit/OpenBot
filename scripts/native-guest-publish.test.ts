/**
 * THE NATIVE GUEST PUBLISH NEVER SIGNS OFF MAIN, NEVER MOVES A CHANNEL BACK, AND NEVER REPLACES A
 * NUMBERED DESCRIPTOR.
 *
 * WHY (19 Dec 2026, review of #4300). Native guest publish signs with the guest key Desktop trusts.
 * - Its `sign` job ran the dispatched branch's code with that key: only `publish` checked main, and
 *   a signed descriptor is enough to attack Desktop once someone can serve it.
 * - Nothing compared a new descriptor with the one the channel serves. Desktop keeps a floor per
 *   installation only, so a new install takes a lower sequence, an older guest and a lower security
 *   floor without complaint. One mistyped input rolled the channel back.
 * - A failed `head-object` (a throttle, an expired credential, a 403) counted as "not published",
 *   and the copy that followed replaced descriptors/<n>.json with different bytes.
 *
 * So, read from the workflow and run through desktop/scripts/publish-native-guest.rb itself:
 * - `sign` and `publish` both run on refs/heads/main only;
 * - the script refuses a sequence that is not higher, or a floor that is lower, than the channel's
 *   published descriptor, and must be told explicitly when nothing is published yet;
 * - descriptors/<n>.json is written with S3's conditional write (If-None-Match: *), and only its
 *   412 counts as "already published".
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(30_000);

const root = join(import.meta.dir, "..");
const script = join(root, "desktop/scripts/publish-native-guest.rb");

type Step = { name?: string; run?: string; env?: Record<string, string> };
type Job = { if?: string; steps?: Step[] };
type Workflow = { jobs?: Record<string, Job> };

const workflow = Bun.YAML.parse(
  readFileSync(
    join(root, ".github/workflows/native-guest-publish.yml"),
    "utf8",
  ),
) as Workflow;
const jobs = workflow.jobs ?? {};

describe("the guest signing key never runs a branch's code", () => {
  test("sign and publish both run on refs/heads/main only", () => {
    for (const name of ["sign", "publish"])
      expect(String(jobs[name]?.if ?? "")).toContain(
        "github.ref == 'refs/heads/main'",
      );
  });
});

describe("a publish never replaces a numbered descriptor", () => {
  const run =
    jobs.publish?.steps?.find((step) =>
      step.run?.includes("descriptor.immutable_path"),
    )?.run ?? "";

  test("descriptors/<n>.json is a conditional write, and only its 412 means already published", () => {
    expect(run).toMatch(
      /aws s3api put-object[^\n]*(\\\n[^\n]*)*--key "\$numbered"[^\n]*(\\\n[^\n]*)*--if-none-match '\*'/,
    );
    expect(run).toContain("PreconditionFailed");
    // No probe that reads every error as "absent" guards the numbered descriptor.
    expect(run).not.toMatch(/head-object[^\n]*"\$numbered"/);
    expect(run).not.toMatch(/put_immutable "\$numbered"/);
  });
});

describe("a publish never moves the channel back", () => {
  const sign = jobs.sign?.steps ?? [];

  test("sign reads the channel's published descriptor and gives it to the script", () => {
    const read = sign.findIndex((step) =>
      step.run?.includes("/descriptor.json"),
    );
    const signs = sign.findIndex((step) =>
      step.run?.includes("publish-native-guest.rb"),
    );
    expect(read).toBeGreaterThanOrEqual(0);
    expect(read).toBeLessThan(signs);
    expect(sign[signs]?.run).toContain("--published-descriptor");
    expect(sign[signs]?.run).toContain("--first-on-channel");
  });

  const dir = mkdtempSync(join(tmpdir(), "native-guest-publish-"));
  const { privateKey } = generateKeyPairSync("ed25519");
  const key = join(dir, "throwaway.pem");
  writeFileSync(
    key,
    privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  );
  const published = (fields: Record<string, unknown>) => {
    const path = join(
      dir,
      `published-${Bun.hash(JSON.stringify(fields))}.json`,
    );
    const payload = {
      kind: "openbot-native-guest",
      version: 1,
      channel: "stable",
      host_target: "aarch64-apple-darwin",
      sequence: 5,
      minimum_eligible_sequence: 3,
      ...fields,
    };
    writeFileSync(
      path,
      JSON.stringify({
        payload: Buffer.from(JSON.stringify(payload)).toString("base64"),
        signature: Buffer.alloc(64).toString("base64"),
      }),
    );
    return path;
  };
  const publish = (sequence: number, minimum: number, ...extra: string[]) => {
    const proc = Bun.spawnSync([
      "ruby",
      script,
      "--image",
      join(dir, "absent.qcow2"),
      "--host-target",
      "aarch64-apple-darwin",
      "--channel",
      "stable",
      "--sequence",
      String(sequence),
      "--minimum-eligible-sequence",
      String(minimum),
      "--origin",
      "https://downloads.copilotkit.ai",
      "--qemu-img",
      join(dir, "absent-qemu-img"),
      "--launcher",
      "1",
      "--firmware",
      "uefi-v1",
      "--boot-policy",
      "vnext-boot-v1",
      "--data-layout",
      "split-data-v1",
      "--signing-key",
      key,
      "--output",
      join(dir, `out-${sequence}-${minimum}-${extra.length}`),
      ...extra,
    ]);
    return { ok: proc.exitCode === 0, stderr: proc.stderr.toString() };
  };
  // Past the channel check, the script goes on to the image, which this test does not give it.
  const PAST_THE_CHECK = /No such file or directory/;

  test("a lower or equal sequence is refused", () => {
    for (const sequence of [4, 5]) {
      const { ok, stderr } = publish(
        sequence,
        3,
        "--published-descriptor",
        published({}),
      );
      expect(ok).toBe(false);
      expect(stderr).toMatch(/sequence \d+ is not higher than the published 5/);
    }
  });

  test("a lower security floor is refused", () => {
    const { ok, stderr } = publish(
      6,
      2,
      "--published-descriptor",
      published({}),
    );
    expect(ok).toBe(false);
    expect(stderr).toMatch(/floor 2 is lower than the published 3/);
  });

  test("a descriptor for another channel or target is no baseline", () => {
    for (const fields of [
      { channel: "beta" },
      { host_target: "x86_64-pc-windows-msvc" },
    ]) {
      const { ok, stderr } = publish(
        6,
        3,
        "--published-descriptor",
        published(fields),
      );
      expect(ok).toBe(false);
      expect(stderr).toMatch(/published descriptor is for/);
    }
  });

  test("the script must be told the published descriptor, or that there is none", () => {
    const { ok, stderr } = publish(6, 3);
    expect(ok).toBe(false);
    expect(stderr).toMatch(/--published-descriptor or --first-on-channel/);
    const both = publish(
      6,
      3,
      "--first-on-channel",
      "--published-descriptor",
      published({}),
    );
    expect(both.ok).toBe(false);
    expect(both.stderr).toMatch(/--published-descriptor or --first-on-channel/);
  });

  test("a higher sequence with the same or a higher floor goes on, as does a channel's first guest", () => {
    for (const minimum of [3, 6]) {
      const { stderr } = publish(
        6,
        minimum,
        "--published-descriptor",
        published({}),
      );
      expect(stderr).toMatch(PAST_THE_CHECK);
    }
    expect(publish(1, 1, "--first-on-channel").stderr).toMatch(PAST_THE_CHECK);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});
