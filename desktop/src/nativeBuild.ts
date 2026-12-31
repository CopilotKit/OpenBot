/**
 * Whether this window is a Regular build's: OpenBot on Docker or Podman Compose. A native
 * Self-Contained build (`VITE_OPENBOT_NATIVE=true`) has none of Regular's own setup: vite.config.ts
 * sets it when the build compiles a native parts policy in for a computer native runs on, the same
 * test build.rs makes for `cfg(openbot_native)` (`nativeBuildEnv`). Fixed when the window is built,
 * so a native build leaves Regular's install screen, its Podman prompts and its Start screens out
 * of the bundle. There the earlier OpenBot is reached only through the move (`Scv1Move`).
 */
export const REGULAR = import.meta.env.VITE_OPENBOT_NATIVE !== "true";
