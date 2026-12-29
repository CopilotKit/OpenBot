import { join } from "node:path";

/** The app's folder: the Vite project every test starts. */
export const APP = join(import.meta.dir, "..");

/**
 * THE APP'S VITE, AS A TEST STARTS IT: ALONGSIDE ANY OTHER VITE OF THE APP.
 *
 * Since Vite 8.4, the Vite CLI takes a lock for its project (`node_modules/.vite/lock`), and a second
 * `vite` or `vite build` of the same project, mode and config exits while the first runs: "Found
 * another Vite build process for this project ... Pass --bypass-lock to bypass this check." Tests run
 * in parallel workers, so two tests building the app at once, or a test starting the dev server while
 * a person's own `bun run dev` is up, failed on whichever came second (browser shard 8 of 8, 20 Dec
 * 2026: trusted-types-build.test.ts, beside another build of the app).
 *
 * Every test's Vite goes to a place of its own: a build to a fresh `--outDir`, a dev server to a port
 * reserved for it. So it runs alongside the others, as Vite's CLI documents for running another
 * instance of a project: `--bypass-lock`, "Allow running alongside another Vite process for this
 * project" (vite.dev/guide/cli, read 20 Dec 2026). Vite itself means to stop counting builds into
 * different folders as the same (vitejs/vite#24238, open).
 *
 * `args` are the CLI's, after `vite`: `["build", "--outDir", dir]`, or `["--port", port]` for the
 * dev server. Everything else is `Bun.spawn`'s; it runs in the app's folder unless told otherwise.
 */
export function appVite<
  const In extends Bun.SpawnOptions.Writable = "ignore",
  const Out extends Bun.SpawnOptions.Readable = "pipe",
  const Err extends Bun.SpawnOptions.Readable = "inherit",
>(
  args: string[],
  options: Bun.SpawnOptions.SpawnOptions<In, Out, Err> = {},
): Bun.Subprocess<In, Out, Err> {
  return Bun.spawn<In, Out, Err>(
    [
      process.execPath,
      "--bun",
      "node_modules/vite/bin/vite.js",
      ...args,
      "--bypass-lock",
    ],
    { cwd: APP, ...options },
  );
}
