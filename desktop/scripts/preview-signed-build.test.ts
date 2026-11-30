import { expect, test } from "bun:test";
import { previewSignedBuild } from "./preview-signed-build";
const sourceSha = "a".repeat(40);
const metadata = {
  version: `1.2.4-internal.200.1.g${sourceSha.slice(0, 12)}`,
  sourceSha,
  channel: "internal",
};
const manifest = {
  version: `v${metadata.version}`,
  commit: sourceSha,
  images: {
    openbot: {
      reference: `ghcr.io/copilotkit/openbot@sha256:${"b".repeat(64)}`,
    },
    server: {
      reference: `ghcr.io/copilotkit/openbot@sha256:${"b".repeat(64)}`,
    },
  },
};
const overlay = {
  plugins: {
    updater: {
      pubkey: "compiled-key",
      endpoints: ["https://updates.example/stable/latest.json"],
    },
  },
};
const env = {
  OPENBOT_UPDATE_BUILD_CHANNEL: "dev",
  OPENBOT_DEV_UPDATE_ENDPOINT: "https://updates.example/dev/latest.json",
  TAURI_SIGNING_PRIVATE_KEY: "test-only-signing-key",
};
test("preview packaging keeps signature trust and pins the exact runtime", () => {
  const plan = previewSignedBuild(metadata, manifest, overlay, env);
  expect(plan.channel).toBe("dev");
  expect(plan.manifest.version).toBe(`v${metadata.version}`);
  expect(plan.updater).toEqual(overlay.plugins.updater);
});
test.each(["nightly", "dev"])(
  "requires an explicit HTTPS endpoint for %s",
  (channel) => {
    expect(() =>
      previewSignedBuild(metadata, manifest, overlay, {
        ...env,
        OPENBOT_UPDATE_BUILD_CHANNEL: channel,
        OPENBOT_DEV_UPDATE_ENDPOINT: "http://updates.example/dev.json",
      }),
    ).toThrow();
  },
);
test("refuses incomplete runtime, unsigned config, or another source commit", () => {
  expect(() =>
    previewSignedBuild(
      metadata,
      { ...manifest, commit: "c".repeat(40) },
      overlay,
      env,
    ),
  ).toThrow();
  expect(() =>
    previewSignedBuild(metadata, manifest, { plugins: {} }, env),
  ).toThrow();
  expect(() =>
    previewSignedBuild(metadata, manifest, overlay, {
      ...env,
      TAURI_SIGNING_PRIVATE_KEY: "",
    }),
  ).toThrow();
});

test("Nightly packaging uses its distinct app version and exact native runtime tag", () => {
  const nightlyVersion = metadata.version.replace(".200.1.", ".200.0.");
  const nightlyMetadata = {
    ...metadata,
    version: nightlyVersion,
    previewChannel: "nightly",
  };
  const nightlyManifest = { ...manifest, version: `v${nightlyVersion}` };
  const nightlyEnv = {
    ...env,
    OPENBOT_UPDATE_BUILD_CHANNEL: "nightly",
    OPENBOT_NIGHTLY_UPDATE_ENDPOINT:
      "https://updates.example/nightly/latest.json",
  };
  const plan = previewSignedBuild(
    nightlyMetadata,
    nightlyManifest,
    overlay,
    nightlyEnv,
  );
  expect(plan.candidate.version).toBe(nightlyVersion);
  expect(plan.manifest.version).toBe(`v${nightlyVersion}`);
  expect(() =>
    previewSignedBuild(nightlyMetadata, manifest, overlay, nightlyEnv),
  ).toThrow();
});
