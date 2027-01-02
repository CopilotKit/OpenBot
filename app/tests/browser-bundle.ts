import { extname, resolve } from "node:path";
import type { BrowserContext, Route } from "playwright-core";
import { marksPlugin } from "./marks-plugin";
import { NOT_INSTALLED } from "./not-installed";
import { onEveryContext } from "./renderer-crash";

/*
 * A REAL-BROWSER TEST BUNDLES ITS FIXTURE THE WAY THE APP'S OWN BUILD DOES: WHAT THE APP LOADS WITH
 * `import()` IS A CHUNK OF ITS OWN, FETCHED ONLY WHEN THE PAGE ASKS FOR IT.
 *
 * Vite's build (the app's) splits every dynamic `import()` into a chunk of its own
 * (https://vite.dev/guide/features: "dynamic import ... split into separate chunks"). `Bun.build`
 * without `splitting` does not: it writes every module the fixture can ever reach, lazily or not,
 * into the one file the page loads (https://bun.com/docs/bundler, `splitting`). So Mermaid, PDF.js
 * and Shiki's 8 MB of grammars, which the app loads only to draw a diagram, a PDF or a code block,
 * were in nearly every test's page: a median of 31.5 MB a page, and up to 61, against 7.0 and 20
 * split (what the page loads at once: the entry and the chunks it imports statically).
 *
 * FOUND IN CI (15 December 2026). main's real-browser shards took 6 to 8 minutes more of runner time
 * per run after "Files and links in every conversation" (#3989), with no test of theirs changed:
 * its card reached the artifact viewer, whose diagrams and PDFs are lazy in the app, and that put
 * 9 to 15 MB more into every bundle that draws a conversation's cards (people-lists' from 17 to 31
 * MB). A page's script reaches the browser through Playwright's `route.fulfill`, which carries it
 * over Playwright's own connection: 31 MB took 2.2 seconds a page in Chromium and 2.0 in WebKit,
 * where the same fixture split took 0.16 and 0.20 (measured on a laptop, six pages each), and a
 * test opens dozens of pages.
 *
 * So a browser test builds with `browserBuild` (browser-bundle-guard.test.ts holds every
 * browser test to it). It is `Bun.build` with `splitting` on. The page still gets the entry point
 * however the test serves it today; every other file (the lazy chunks, and assets such as KaTeX's
 * fonts) is addressed at `BUNDLE_ORIGIN` and answered there for every browser context the test
 * makes (`onEveryContext`), from this process's builds: a context's route, under any route of the
 * test's own, which never reaches that origin. A test whose page must load scripts from its own
 * origin alone (the app's Content-Security-Policy), or that answers every address itself, keeps
 * `Bun.build`, and the guard lists it with why.
 */

/** Where a split bundle's chunks and assets are answered: an address no test serves itself. */
export const BUNDLE_ORIGIN = "https://bundle.openbot.test";

/*
 * THE MOST A PAGE MAY LOAD WITH ITS ENTRY POINT: the entry and the chunks it imports statically.
 * Split, the most today is 20.1 MB (artifacts-app.fixture.tsx, 15 December 2026), the median 7.0,
 * where whole they were 61 and 31.5. A page pays for every megabyte of it on every load (about 70
 * ms a megabyte through `route.fulfill`), so a static import of something heavy (a diagram library,
 * every code grammar) into what most screens draw fails here, in the pull request that adds it,
 * naming what grew, rather than as runner minutes on main days later. Bring it in with `import()`,
 * as the app's build wants too, or raise this with the reason. About 20% above the most today.
 */
export const ENTRY_CEILING_BYTES = 24_000_000;

/*
 * A FILE THE APP FINDS FROM ITS OWN SCRIPT'S ADDRESS RESOLVES WHERE IT DID IN THE WHOLE BUNDLE.
 *
 * The app finds PDF.js's worker and the voice worklet with `new URL("./pdf-worker.ts",
 * import.meta.url)`, Vite's way of pointing at a file beside the code
 * (https://vite.dev/guide/assets#new-url-url-import-meta-url). Whole, that code was in the entry
 * point, so `import.meta.url` was the entry's address, on the page's own origin, where the test
 * answers the worker. Split, it is in a chunk at `BUNDLE_ORIGIN`, and a browser refuses a worker
 * from another origin: file-viewer-browser's PDF never drew in CI (15 December 2026). So the entry
 * notes its own address before anything of it runs, and a chunk's `import.meta.url` reads that
 * address, the one the whole bundle had, wherever the code was split to.
 */
const ENTRY_URL = "__openbotBundleEntryUrl";
const ENTRY_URL_READ = `(globalThis.${ENTRY_URL} ?? import.meta.url)`;

/** Note the entry's own address first thing in each entry point (see ENTRY_URL). */
function notingEntryUrl(entrypoints: string[]): Bun.BunPlugin {
  const paths = entrypoints.map((path) =>
    resolve(path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  return {
    name: "browser-bundle-entry-url",
    setup(build) {
      build.onLoad(
        { filter: new RegExp(`^(?:${paths.join("|")})$`) },
        async ({ path }) => {
          const loader = extname(path).replace(/^\.[cm]?/, "") as Bun.Loader;
          return {
            loader,
            contents: `globalThis.${ENTRY_URL} ??= import.meta.url;\n${await Bun.file(path).text()}`,
          };
        },
      );
    },
  };
}

/** Every file of every split build in this process, by the path it is served at. */
const served = new Map<string, Blob>();
let builds = 0;

/** Answer a request at `BUNDLE_ORIGIN` from this process's builds. */
async function answer(route: Route) {
  const { pathname } = new URL(route.request().url());
  const file = served.get(pathname);
  // Fetched cross-origin (a module script, a font), so it says any page may read it.
  const headers = { "access-control-allow-origin": "*" };
  if (!file) return route.fulfill({ status: 404, headers, body: "" });
  return route.fulfill({
    status: 200,
    headers,
    contentType: file.type || "text/javascript",
    body: Buffer.from(await file.arrayBuffer()),
  });
}

/*
 * NO ROUTE OF A TEST'S OWN ANSWERS `BUNDLE_ORIGIN`, HOWEVER WIDE ITS PATTERN.
 *
 * Many tests stub every other site, with `**\/*` or a function of the URL, so nothing leaves for a
 * vendor: import-screens-browser answers any origin but its own with an empty page. Registered after
 * the bundle's route, and a page's routes before any context's, they won it, and in CI (16 December
 * 2026) the page's chunks came back empty and nothing drew. So every route a test registers, on a
 * page or a context, passes a request to `BUNDLE_ORIGIN` on (`route.fallback()`) to the one below
 * it, down to `answer`. Patched once on the classes themselves, from the first context and the first
 * page, so it holds for a route registered on any of them; `unroute` finds the handler it was given.
 */
type Routing = {
  route(url: unknown, handler: RouteHandler, options?: unknown): Promise<void>;
  unroute(url: unknown, handler?: RouteHandler): Promise<void>;
};
type RouteHandler = (route: Route, ...rest: unknown[]) => unknown;
const shielded = new WeakSet<object>();
const passingOn = new WeakMap<RouteHandler, RouteHandler>();

function shield(target: object) {
  const routing = Object.getPrototypeOf(target) as Routing;
  if (shielded.has(routing)) return;
  shielded.add(routing);
  const { route, unroute } = routing;
  routing.route = function (this: unknown, url, handler, options) {
    if (handler === answer) return route.call(this, url, handler, options);
    let passing = passingOn.get(handler);
    if (!passing) {
      passing = (intercepted, ...rest) =>
        intercepted.request().url().startsWith(`${BUNDLE_ORIGIN}/`)
          ? intercepted.fallback()
          : handler(intercepted, ...rest);
      passingOn.set(handler, passing);
    }
    return route.call(this, url, passing, options);
  };
  routing.unroute = function (this: unknown, url, handler) {
    return unroute.call(
      this,
      url,
      handler ? (passingOn.get(handler) ?? handler) : undefined,
    );
  };
}

onEveryContext(async (context: BrowserContext) => {
  await context.route(`${BUNDLE_ORIGIN}/**`, answer);
  shield(context);
  // Told of a page before `newPage` hands it to the test, so before any route of the test's own.
  for (const page of context.pages()) shield(page);
  context.on("page", shield);
});

/**
 * Every file the page loads with the entry point, as path to text: the entry and the chunks it
 * imports statically, followed through theirs. What a dynamic `import()` asks for is not counted:
 * the page loads it only when it is drawn.
 */
export async function loadedWithEntry(
  outputs: Bun.BuildArtifact[],
  publicPath: string,
): Promise<Map<string, string>> {
  const byPath = new Map(
    outputs.map((output) => [output.path.replace(/^\.\//, ""), output]),
  );
  const loaded = new Map<string, string>();
  const visit = async (path: string) => {
    const output = byPath.get(path);
    if (!output || loaded.has(path)) return;
    const text = await output.text();
    loaded.set(path, text);
    for (const found of text.matchAll(
      /^\s*(?:import|export)(?!\s*\()\b[^;]*?["']([^"']+)["']/gm,
    )) {
      const url = found[1] ?? "";
      if (url.startsWith(publicPath)) await visit(url.slice(publicPath.length));
    }
  };
  const entry = outputs.find((output) => output.kind === "entry-point");
  if (entry) await visit(entry.path.replace(/^\.\//, ""));
  return loaded;
}

/** The biggest modules in a bundle, by the `// path` line Bun writes before each one. */
function biggest(text: string): string {
  const sizes: [string, number][] = [];
  let current = "(start)";
  let start = 0;
  for (const found of text.matchAll(/^\/\/ (\S+\.[cm]?[jt]sx?)$/gm)) {
    sizes.push([current, found.index - start]);
    current = found[1] ?? current;
    start = found.index;
  }
  sizes.push([current, text.length - start]);
  const byPackage = new Map<string, number>();
  for (const [path, size] of sizes) {
    const at = path.lastIndexOf("node_modules/");
    const parts = path.slice(at + 13).split("/");
    const key =
      at < 0
        ? path
        : parts[0]?.startsWith("@")
          ? `${parts[0]}/${parts[1]}`
          : (parts[0] ?? path);
    byPackage.set(key, (byPackage.get(key) ?? 0) + size);
  }
  return [...byPackage]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([key, size]) => `${key} ${(size / 1e6).toFixed(1)} MB`)
    .join(", ");
}

/**
 * `Bun.build` for a page in a real browser: split as the app's build is, its chunks and assets
 * answered at `BUNDLE_ORIGIN`, and its entry point held under `ENTRY_CEILING_BYTES`.
 */
export async function browserBuild(
  config: Bun.BuildConfig,
  ceilingBytes = ENTRY_CEILING_BYTES,
): Promise<Bun.BuildOutput> {
  builds += 1;
  const base = `/${process.pid}-${builds}/`;
  const publicPath = `${BUNDLE_ORIGIN}${base}`;
  const naming =
    typeof config.naming === "string"
      ? { entry: config.naming }
      : (config.naming ?? {});
  const built = await Bun.build({
    ...config,
    // What the app imports on demand and OpenBot never installs, left out of every build (./not-installed.ts).
    external: [...new Set([...NOT_INSTALLED, ...(config.external ?? [])])],
    splitting: true,
    publicPath,
    /*
     * Each chunk named after what it came from as well as its hash: two inputs that make the same
     * CSS (KaTeX's stylesheet, reached twice) otherwise get one path, and the build fails with
     * "Multiple files share the same output path" (as settings-tool-card-bundles.test.ts found).
     */
    naming: { chunk: "chunk-[name]-[hash].[ext]", ...naming },
    // The app's brand marks come from Vite's `import.meta.glob`, which Bun.build doesn't know: every
    // bundle gets them, so a screen that starts drawing a mark never breaks a test that left them out.
    plugins: [
      notingEntryUrl(config.entrypoints),
      marksPlugin,
      ...(config.plugins ?? []).filter(
        (plugin) => plugin.name !== marksPlugin.name,
      ),
    ],
  });
  if (!built.success) return built;
  for (const output of built.outputs) {
    const path = `${base}${output.path.replace(/^\.\//, "")}`;
    const text = output.kind === "chunk" ? await output.text() : "";
    served.set(
      path,
      text.includes("import.meta.url")
        ? new Blob([text.replaceAll("import.meta.url", ENTRY_URL_READ)], {
            type: "text/javascript",
          })
        : output,
    );
  }
  const loaded = [
    ...(await loadedWithEntry(built.outputs, publicPath)).values(),
  ];
  const bytes = loaded.reduce((sum, text) => sum + text.length, 0);
  if (bytes > ceilingBytes)
    throw new Error(
      `${config.entrypoints.join(", ")} loads ${(bytes / 1e6).toFixed(1)} MB with its entry point, over ${ceilingBytes / 1e6} MB (app/tests/browser-bundle.ts). Most of it: ${biggest(loaded.join("\n"))}. Load what only some screens need with import(), as the app's build splits it.`,
    );
  return built;
}
