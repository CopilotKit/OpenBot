import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP, appVite } from "./app-vite";
import { type BuiltChunk, CHUNK_MAP } from "./first-screen.vite.config";

// It starts a real process, a production build (scripts/test-timeouts.ts): at least 15 s.
setDefaultTimeout(15_000);

/*
 * A signed-in person's first screen, Home or a conversation, loads a few scripts before it draws, not
 * hundreds.
 *
 * Found on the 1.5 branch's staging: first paint took 1 to 1.4 s where production's took 0.2 to 0.3 s.
 * Rolldown gave every set of routes sharing a module a chunk of its own, and Home loaded 412 scripts
 * before its first screen, a conversation 279, where production loads about ten. Each is a request a
 * browser makes and runs before the page draws. So the app is built here as a release builds it, and
 * the scripts each first screen loads are counted: the app's start, and each route on the way to the
 * page with everything it imports as it loads (what it imports later, through `import()`, it loads only
 * when it is used).
 */

/** Scripts a first screen may load before it draws: 8 once grouped (vite.config.ts, signedInFrameChunk). */
const MOST_SCRIPTS = 12;
/**
 * Its bytes, unzipped: 9.35 MB (Home's and a conversation's own code arrive together), where Home
 * loaded 11.2 MB and a conversation 9.9 MB before they were grouped. It had grown to 10.1 MB with a
 * page's helper imported from the file of a panel it doesn't draw: Bot settings' address took Bot
 * settings' pages and their usage charts, an interrupt's hash the whole model-call policy, and the
 * artifact panel the viewer (about 0.8 MB, each now a file of its own or a lazy import). The room
 * above is for ordinary growth, and well under what one such import adds.
 *
 * What stays, and why (measured 1 Jan 2027, sizes before minifying): CopilotKit's provider brings its
 * generative-UI renderer, @a2ui/web_core, katex and redos-detector, about 0.9 MB. @copilotkit/react-core
 * 1.93.2 exports the provider only from its main entries, whose module imports all of them, and its
 * subpaths (`v2/headless`, `v2/context`) have no provider; so nothing on our side moves them. Our own
 * generative-UI catalog (lib/copilot/a2ui.ts, about 0.2 MB) and the icon set (about 0.35 MB, one
 * module every page draws from) stay too: each would save about 1% for a much larger change.
 */
const MOST_BYTES = 9_600_000;

/** The routes drawn on the way to each first screen, under src/routes. */
const FIRST_SCREENS = {
  Home: ["_authed.tsx", "_authed/_app.tsx", "_authed/_app/index.tsx"],
  "a conversation": [
    "_authed.tsx",
    "_authed/_app.tsx",
    "_authed/_app/channel/$channelId.tsx",
  ],
};

let out = "";
let chunks: BuiltChunk[] = [];

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "openbot-first-screen-"));
  const build = appVite(
    [
      "build",
      "--config",
      "tests/first-screen.vite.config.ts",
      "--outDir",
      out,
      "--emptyOutDir",
      "--logLevel",
      "error",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stderr] = await Promise.all([
    build.exited,
    new Response(build.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`the app did not build:\n${stderr}`);
  chunks = JSON.parse(readFileSync(join(out, CHUNK_MAP), "utf8"));
}, 600_000);

afterAll(() => {
  if (out) rmSync(out, { recursive: true, force: true });
});

/** Every script `file` loads as it loads, itself included. */
function loads(file: string, into: Set<string>) {
  if (into.has(file)) return into;
  into.add(file);
  const chunk = chunks.find((each) => each.fileName === file);
  if (!chunk) throw new Error(`no built script ${file}`);
  for (const next of chunk.imports) loads(next, into);
  return into;
}

/** The script that holds `module`. */
function holding(module: string) {
  const chunk = chunks.find((each) => each.moduleIds.includes(module));
  if (!chunk) throw new Error(`no built script holds ${module}`);
  return chunk.fileName;
}

test.each(Object.entries(FIRST_SCREENS))(
  "%s loads a few scripts before it draws",
  (screen, routes) => {
    const start = chunks.find(
      (chunk) =>
        chunk.isEntry && chunk.facadeModuleId === join(APP, "index.html"),
    );
    expect(start).toBeDefined();
    const scripts = loads(start?.fileName ?? "", new Set());
    for (const route of routes)
      loads(
        holding(`${join(APP, "src/routes", route)}?tsr-split=component`),
        scripts,
      );
    const bytes = [...scripts].reduce(
      (sum, file) =>
        sum + (chunks.find((chunk) => chunk.fileName === file)?.bytes ?? 0),
      0,
    );
    console.log(`${screen}: ${scripts.size} scripts, ${bytes} bytes`);
    expect(scripts.size).toBeLessThanOrEqual(MOST_SCRIPTS);
    expect(bytes).toBeLessThanOrEqual(MOST_BYTES);
  },
);
