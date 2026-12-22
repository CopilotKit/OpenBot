import { readFileSync } from "node:fs";

/**
 * Release and internal installers offer OpenBot Cloud on the first screen. The channel comes
 * from build-version.json, written by desktop-version.ts before Vite builds the window.
 * An explicit VITE_OPENBOT_CLOUD_ENABLED value still wins, including false.
 */
export const RELEASE_BUILD_ENV: Readonly<Record<string, string>> = {
  VITE_OPENBOT_CLOUD_ENABLED: "true",
};

/** Defaults for release and internal installers; unversioned development keeps its own choices. */
export function releaseBuildEnv(
  channel: string | undefined,
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  if (channel !== "release" && channel !== "internal") return {};
  return Object.fromEntries(
    Object.entries(RELEASE_BUILD_ENV).filter(
      ([name]) => environment[name] === undefined,
    ),
  );
}

/**
 * Whether the window is a native Self-Contained build's (`VITE_OPENBOT_NATIVE`): only when the
 * build compiles a native parts policy in (OPENBOT_NATIVE_PARTS_POLICY) for a computer native runs
 * on, an Apple silicon Mac or 64-bit Windows. The same test build.rs makes for `cfg(openbot_native)`
 * (`native_only_build`), so the window and the shell agree. `tauri build` and `tauri dev` name the
 * target to the window's Vite in TAURI_ENV_TARGET_TRIPLE. Any other build is Regular's, whatever was set before.
 */
export function nativeBuildEnv(
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const policy = Boolean(environment.OPENBOT_NATIVE_PARTS_POLICY);
  const target = environment.TAURI_ENV_TARGET_TRIPLE ?? "";
  const nativeTarget =
    target === "aarch64-apple-darwin" ||
    target.startsWith("x86_64-pc-windows-");
  return { VITE_OPENBOT_NATIVE: policy && nativeTarget ? "true" : "false" };
}

/** The channel `desktop-version.ts` wrote for this build, or none before it has run. */
export function buildChannel(file: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // No build-version.json: a development build, or a build that never ran desktop-version.ts.
    return undefined;
  }
  const channel = (JSON.parse(text) as { channel?: unknown }).channel;
  return typeof channel === "string" ? channel : undefined;
}
