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
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(30_000);

const root = join(import.meta.dir, "..");
const script = join(root, "desktop/scripts/publish-native-guest.rb");

type Step = {
  name?: string;
  run?: string;
  env?: Record<string, string>;
  "continue-on-error"?: unknown;
};
type Job = { if?: string; needs?: string | string[]; steps?: Step[] };
type Workflow = {
  defaults?: { run?: { shell?: string } };
  jobs?: Record<string, Job>;
};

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
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = join(dir, "throwaway.pem");
  writeFileSync(
    key,
    privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  );
  // The raw 32-byte key, base64, as the workflow's OPENBOT_GUEST_PUBLIC_KEY holds it.
  const trusted = publicKey
    .export({ type: "spki", format: "der" })
    .subarray(12)
    .toString("base64");
  // A descriptor envelope signed with the throwaway key, or with a forged all-zero signature.
  const published = (
    fields: Record<string, unknown>,
    { forged = false }: { forged?: boolean } = {},
  ) => {
    const path = join(
      dir,
      `published-${Bun.hash(JSON.stringify([fields, forged]))}.json`,
    );
    const payload = Buffer.from(
      JSON.stringify({
        kind: "openbot-native-guest",
        version: 1,
        channel: "stable",
        host_target: "aarch64-apple-darwin",
        sequence: 5,
        minimum_eligible_sequence: 3,
        ...fields,
      }),
    );
    const signature = forged
      ? Buffer.alloc(64)
      : signBytes(null, payload, privateKey);
    writeFileSync(
      path,
      JSON.stringify({
        payload: payload.toString("base64"),
        signature: signature.toString("base64"),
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

  test("a published descriptor whose signature does not verify is no baseline", () => {
    const { ok, stderr } = publish(
      6,
      3,
      "--published-descriptor",
      published({}, { forged: true }),
    );
    expect(ok).toBe(false);
    expect(stderr).toMatch(/not signed by the guest key Desktop trusts/);
  });

  // Right before descriptor.json is uploaded, the publish job checks again: a re-run of an older
  // run's publish job uploads that run's kept artifact, long after its sign job checked.
  const checkUpload = (upload: string, ...channelState: string[]) => {
    const proc = Bun.spawnSync([
      "ruby",
      script,
      "--check-upload",
      upload,
      ...channelState,
      "--host-target",
      "aarch64-apple-darwin",
      "--channel",
      "stable",
      "--expect-public-key",
      trusted,
    ]);
    return { ok: proc.exitCode === 0, stderr: proc.stderr.toString() };
  };

  test("the upload check refuses a descriptor behind the live one", () => {
    const live = published({ sequence: 2, minimum_eligible_sequence: 2 });
    const older = published({ sequence: 1, minimum_eligible_sequence: 1 });
    const { ok, stderr } = checkUpload(older, "--published-descriptor", live);
    expect(ok).toBe(false);
    expect(stderr).toMatch(/sequence 1 is not higher than the published 2/);
    const lowerFloor = published({
      sequence: 3,
      minimum_eligible_sequence: 1,
    });
    const floor = checkUpload(lowerFloor, "--published-descriptor", live);
    expect(floor.ok).toBe(false);
    expect(floor.stderr).toMatch(/floor 1 is lower than the published 2/);
  });

  test("the upload check refuses a live descriptor whose signature does not verify", () => {
    const live = published(
      { sequence: 2, minimum_eligible_sequence: 1 },
      { forged: true },
    );
    const next = published({ sequence: 3, minimum_eligible_sequence: 1 });
    const { ok, stderr } = checkUpload(next, "--published-descriptor", live);
    expect(ok).toBe(false);
    expect(stderr).toMatch(/published descriptor is not signed/);
  });

  test("the upload check refuses a descriptor to upload that the trusted key did not sign", () => {
    const upload = published({ sequence: 3 }, { forged: true });
    const { ok, stderr } = checkUpload(upload, "--first-on-channel");
    expect(ok).toBe(false);
    expect(stderr).toMatch(/descriptor to upload is not signed/);
  });

  test("the upload check lets a forward move, a retry of the same descriptor, and a first guest through", () => {
    const live = published({ sequence: 2, minimum_eligible_sequence: 2 });
    const next = published({ sequence: 3, minimum_eligible_sequence: 2 });
    expect(checkUpload(next, "--published-descriptor", live).ok).toBe(true);
    expect(checkUpload(live, "--published-descriptor", live).ok).toBe(true);
    expect(checkUpload(next, "--first-on-channel").ok).toBe(true);
  });

  test("publish runs the upload check right before it uploads descriptor.json", () => {
    const run =
      jobs.publish?.steps?.find((step) =>
        step.run?.includes("descriptor.immutable_path"),
      )?.run ?? "";
    const check = run.indexOf(
      'publish-native-guest.rb" --check-upload "$current"',
    );
    const upload = run.indexOf('aws s3 cp "$current"');
    expect(check).toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(upload);
    expect(run.slice(check, upload)).toContain("--expect-public-key");
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});

/**
 * THE SCRIPT SIGNS ONLY VALUES DESKTOP READS AS GIVEN.
 *
 * WHY (19 Dec 2026, review of #4300). The script read --sequence 0100 as 64 and --launcher 010 as 8
 * (Ruby's Integer() reads octal, hex and underscores) and signed the changed number. It wrote a
 * --launcher above 4294967295, and origins such as https://Downloads.Example.test, https://127.1,
 * https://[0:0:0:0:0:0:0:1], https://exa%41mple.test and port 65536, all of which
 * desktop/src-tauri/src/native_guest_delivery.rs refuses outright (a u32 launcher; an origin the url
 * crate serialises back to the same text), leaving Desktop without a working guest policy. Port 0
 * passed both sides, and nothing can download from it. The workflow passes these inputs straight in.
 */
describe("the script signs only values Desktop reads as given", () => {
  const dir = mkdtempSync(join(tmpdir(), "native-guest-publish-inputs-"));
  const { privateKey } = generateKeyPairSync("ed25519");
  const key = join(dir, "throwaway.pem");
  writeFileSync(
    key,
    privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  );
  let runs = 0;
  const publish = (overrides: Record<string, string>) => {
    const args: Record<string, string> = {
      "--sequence": "11",
      "--minimum-eligible-sequence": "10",
      "--launcher": "1",
      "--origin": "https://downloads.copilotkit.ai",
      ...overrides,
    };
    const proc = Bun.spawnSync([
      "ruby",
      script,
      "--image",
      join(dir, "absent.qcow2"),
      "--host-target",
      "aarch64-apple-darwin",
      "--channel",
      "stable",
      "--qemu-img",
      join(dir, "absent-qemu-img"),
      "--firmware",
      "uefi-v1",
      "--boot-policy",
      "vnext-boot-v1",
      "--data-layout",
      "split-data-v1",
      "--signing-key",
      key,
      "--first-on-channel",
      "--output",
      join(dir, `out-${runs++}`),
      ...Object.entries(args).flat(),
    ]);
    return { ok: proc.exitCode === 0, stderr: proc.stderr.toString() };
  };
  // Past the input checks, the script goes on to the image, which this test does not give it.
  const PAST_THE_CHECK = /No such file or directory/;

  test("a number that is not plain decimal, or is out of Desktop's range, is refused", () => {
    for (const [flag, value] of [
      ["--sequence", "0100"],
      ["--minimum-eligible-sequence", "010"],
      ["--launcher", "010"],
      ["--launcher", "0x2"],
      ["--sequence", "1_1"],
      ["--sequence", "+11"],
      ["--sequence", " 11"],
      ["--sequence", "0"],
      ["--sequence", "9007199254740992"],
      ["--launcher", "0"],
      ["--launcher", "4294967296"],
    ] as const) {
      const { ok, stderr } = publish({ [flag]: value });
      expect(ok).toBe(false);
      expect(stderr).toContain(`${flag} must be a plain decimal number`);
    }
  });

  test("an origin Desktop would refuse, or could not download from, is refused", () => {
    for (const origin of [
      "https://Downloads.Example.test",
      "https://127.1",
      "https://0x7f.0.0.1",
      "https://127.000.0.1",
      "https://256.0.0.1",
      "https://[0:0:0:0:0:0:0:1]",
      "https://[::1]",
      "https://exa%41mple.test",
      "https://downloads.example.test:65536",
      "https://downloads.example.test:0",
      "https://downloads.example.test:08443",
      "https://downloads.example.test:443",
      "https://downloads.example.test/",
      "https://downloads.example.test/path",
      "https://downloads.example.test?q",
      "https://user@downloads.example.test",
      "https://downloads..example.test",
      "https://-downloads.example.test",
      "https://xn--bcher-kva.example",
      "http://downloads.example.test",
    ]) {
      const { ok, stderr } = publish({ "--origin": origin });
      expect(ok).toBe(false);
      expect(stderr).toContain("The origin must be an exact HTTPS origin");
    }
  });

  test("plain decimal numbers in range and canonical origins go on", () => {
    const valid: Record<string, string>[] = [
      {},
      { "--launcher": "4294967295" },
      {
        "--sequence": "9007199254740991",
        "--minimum-eligible-sequence": "1",
      },
      { "--origin": "https://127.0.0.1:8443" },
      { "--origin": "https://downloads.example.test:65535" },
    ];
    for (const overrides of valid)
      expect(publish(overrides).stderr).toMatch(PAST_THE_CHECK);
  });

  test("the workflow fails the run when the script refuses its inputs", () => {
    // bash -e: the script's non-zero exit ends the Sign step, so nothing is uploaded or published.
    expect(String(workflow.defaults?.run?.shell ?? "")).toMatch(
      /^bash\b.*\s-e/,
    );
    const sign = (jobs.sign?.steps ?? []).find((step) =>
      step.run?.includes("publish-native-guest.rb"),
    );
    expect(sign?.["continue-on-error"]).toBeUndefined();
    for (const input of ['"$SEQUENCE"', '"$MINIMUM"', '"$LAUNCHER"'])
      expect(sign?.run).toContain(input);
    expect(jobs.publish?.needs).toBe("sign");
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});
