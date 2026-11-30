import { expect, test } from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preparePreviewBuild } from "./preview-version";
import { previewCandidate } from "../../scripts/preview-release";

const sourceSha = "a".repeat(40);
const legacy = `1.2.4-internal.200.g${sourceSha.slice(0, 12)}`;
function tree() {
  const dir = mkdtempSync(join(tmpdir(), "preview-version-"));
  mkdirSync(join(dir, "src-tauri"));
  writeFileSync(
    join(dir, "build-version.json"),
    JSON.stringify({
      version: legacy,
      releaseVersion: "1.2.3",
      sourceSha,
      channel: "internal",
    }),
  );
  writeFileSync(
    join(dir, "src-tauri/tauri.build-version.conf.json"),
    JSON.stringify({
      version: legacy,
      bundle: { macOS: { infoPlist: "build-version.plist" } },
    }),
  );
  writeFileSync(
    join(dir, "src-tauri/build-version.plist"),
    `<plist><dict><key>CFBundleVersion</key><string>1.2.4</string><key>OpenBotBuildVersion</key><string>${legacy}</string></dict></plist>`,
  );
  return dir;
}
test("same source has channel-distinct immutable tags and standard ordered SemVer", () => {
  const night = tree(),
    dev = tree();
  try {
    const n = preparePreviewBuild(night, "nightly", "CopilotKit/OpenBot");
    const d = preparePreviewBuild(dev, "dev", "CopilotKit/OpenBot");
    expect(n.version).toBe(`1.2.4-internal.200.0.g${sourceSha.slice(0, 12)}`);
    expect(d.version).toBe(`1.2.4-internal.200.1.g${sourceSha.slice(0, 12)}`);
    expect(`v${n.version}`).not.toBe(`v${d.version}`);
    expect(Bun.semver.order(n.version, d.version)).toBe(-1);
    expect(
      Bun.semver.order(d.version, `1.2.4-internal.201.0.gbbbbbbbbbbbb`),
    ).toBe(-1);
    expect(Bun.semver.order(d.version, "1.2.4")).toBe(-1);
    expect(
      JSON.parse(
        readFileSync(
          join(night, "src-tauri/tauri.build-version.conf.json"),
          "utf8",
        ),
      ).version,
    ).toBe(n.version);
    const plist = readFileSync(
      join(night, "src-tauri/build-version.plist"),
      "utf8",
    );
    expect(plist).toContain(`<string>${n.version}</string>`);
    expect(plist).toContain("<key>CFBundleVersion</key><string>1.2.4</string>");
    expect(
      previewCandidate(
        JSON.parse(readFileSync(join(night, "build-version.json"), "utf8")),
        "nightly",
        "CopilotKit/OpenBot",
      ).version,
    ).toBe(n.version);
    expect(
      preparePreviewBuild(night, "nightly", "CopilotKit/OpenBot").version,
    ).toBe(n.version);
    expect(() =>
      preparePreviewBuild(night, "dev", "CopilotKit/OpenBot"),
    ).toThrow();
  } finally {
    rmSync(night, { recursive: true, force: true });
    rmSync(dev, { recursive: true, force: true });
  }
});
