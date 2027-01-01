import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildChannel, nativeBuildEnv, releaseBuildEnv } from "./release-build";

setDefaultTimeout(15_000);

/*
 * OpenBot Cloud is on in a release or candidate installer and off in every other build: an internal
 * build, a pull request's, and the window run in development. A release build can still turn it
 * off from its environment.
 */
describe("the release build config", () => {
  test("a release build turns OpenBot Cloud on", () => {
    expect(releaseBuildEnv("release", {})).toEqual({
      VITE_OPENBOT_CLOUD_ENABLED: "true",
    });
  });

  test("an internal build offers the same Cloud choice as a release", () => {
    expect(releaseBuildEnv("internal", {})).toEqual({
      VITE_OPENBOT_CLOUD_ENABLED: "true",
    });
  });

  test("an unversioned development build adds nothing", () => {
    expect(releaseBuildEnv(undefined, {})).toEqual({});
  });

  test("a value in the build's environment wins, so a release build can turn Cloud off", () => {
    expect(
      releaseBuildEnv("release", { VITE_OPENBOT_CLOUD_ENABLED: "false" }),
    ).toEqual({});
  });

  test("reads the channel desktop-version.ts writes, and none where it has not run", () => {
    const folder = mkdtempSync(join(tmpdir(), "release-build-"));
    const file = join(folder, "build-version.json");
    expect(buildChannel(file)).toBeUndefined();
    // As `desktop-version.ts release` writes it.
    writeFileSync(
      file,
      `${JSON.stringify({ version: "1.1.3-rc.1", releaseVersion: "1.1.3-rc.1", sourceSha: "0".repeat(40), channel: "release" }, null, 2)}\n`,
    );
    expect(buildChannel(file)).toBe("release");
  });
});

/*
 * A native Self-Contained build's window leaves Regular's own setup out, as its shell does
 * (build.rs, `cfg(openbot_native)`): only a build with a native parts policy, for an Apple silicon
 * Mac or 64-bit Windows. Linux and Intel Mac builds, and any build without a policy, are Regular.
 */
describe("the native window build", () => {
  const policy = { OPENBOT_NATIVE_PARTS_POLICY: "native-parts-policy.json" };

  test("a policy build for an Apple silicon Mac or 64-bit Windows is native", () => {
    for (const target of ["aarch64-apple-darwin", "x86_64-pc-windows-msvc"])
      expect(
        nativeBuildEnv({ ...policy, TAURI_ENV_TARGET_TRIPLE: target }),
      ).toEqual({ VITE_OPENBOT_NATIVE: "true" });
  });

  test("every other build is Regular, whatever the environment said", () => {
    for (const environment of [
      { ...policy, TAURI_ENV_TARGET_TRIPLE: "x86_64-apple-darwin" },
      { ...policy, TAURI_ENV_TARGET_TRIPLE: "x86_64-unknown-linux-gnu" },
      { ...policy, TAURI_ENV_TARGET_TRIPLE: "aarch64-pc-windows-msvc" },
      { ...policy },
      { TAURI_ENV_TARGET_TRIPLE: "aarch64-apple-darwin" },
      {
        TAURI_ENV_TARGET_TRIPLE: "aarch64-apple-darwin",
        VITE_OPENBOT_NATIVE: "true",
      },
    ])
      expect(nativeBuildEnv(environment)).toEqual({
        VITE_OPENBOT_NATIVE: "false",
      });
  });

  /*
   * The window as `tauri build` builds it (`bun run build`, its beforeBuildCommand), native and
   * Regular. A native bundle carries none of Regular's install screen or Podman prompts, and a
   * Regular one still carries them all.
   */
  test("a native window's bundle has no Regular install screen or Podman prompt", async () => {
    const desktop = fileURLToPath(new URL("..", import.meta.url));
    const regularOnly = [
      "Retry installation",
      "Repair installation",
      "allow_pause_podman",
      "podman_machine_plan",
    ];
    const bundle = async (environment: Record<string, string>) => {
      const out = mkdtempSync(join(tmpdir(), "native-window-"));
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) =>
            !name.startsWith("OPENBOT_NATIVE_PARTS_POLICY") &&
            !name.startsWith("TAURI_ENV_") &&
            name !== "VITE_OPENBOT_NATIVE",
        ),
      );
      const built = Bun.spawnSync(
        [
          process.execPath,
          "x",
          "vite",
          "build",
          "--outDir",
          out,
          "--emptyOutDir",
          "--logLevel",
          "error",
        ],
        { cwd: desktop, env: { ...env, ...environment } },
      );
      expect(built.exitCode).toBe(0);
      // ci-reads: none (what its own build wrote)
      const scripts = readdirSync(join(out, "assets"))
        .filter((file) => file.endsWith(".js"))
        .map((file) => readFileSync(join(out, "assets", file), "utf8"))
        .join("\n");
      return regularOnly.filter((text) => scripts.includes(text));
    };
    const target = { TAURI_ENV_TARGET_TRIPLE: "aarch64-apple-darwin" };
    const [native, regular] = await Promise.all([
      bundle({ ...policy, ...target }),
      bundle(target),
    ]);
    expect({ native, regular }).toEqual({ native: [], regular: regularOnly });
  }, 120_000);
});
