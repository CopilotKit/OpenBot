import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build, type Plugin } from "esbuild";
import { DEFAULT_THEME } from "../src/components/artifacts/kinds/designs";
import { resolveThemeVariables } from "../src/components/artifacts/kinds/theme-colors";

/**
 * `bun run artifacts:kit`: the kit a page artifact is compiled against.
 *
 * A Bot's page (an artifact of kind `page`) is compiled on the server into one self-contained HTML
 * file that runs in a sandboxed frame with no network. By default it draws with OpenBot's own design
 * system, so the compiler needs that design system as files it can bundle from, with no
 * node_modules of the app's: the primitives in app/src/components/ui as an ESM package with the app's
 * own icons beside them (app/src/components/icons, the design system's one icon set), React, the
 * tokens, the Tailwind input stylesheet that maps them, Tailwind's own stylesheets, and the bridge's
 * in-page runtime. A page draws the same icon the app does, by the same name (`IconCheck` from
 * `@openbot/ui`), and never names the set the glyphs come from. This writes that kit, by default to app/dist-artifacts-kit/:
 *
 *   kit.json                      { kit: 1, provided: { <package>: <exact version> } }
 *   theme.css                     Tailwind input: tokens, the app's @theme mapping and base rules, Inter
 *   tokens.css                    the generated tokens (app/src/lib/artifacts/tokens.css)
 *   tailwindcss/                  index.css, theme.css, preflight.css, utilities.css
 *   runtime.js                    the bridge's in-page runtime, a minified IIFE
 *   node_modules/                 react, react-dom, scheduler, @openbot/ui (its icons included)
 *
 * `--out <dir>` writes it elsewhere. `--allow-missing-runtime` builds a kit without runtime.js when
 * the bridge's runtime source is not there yet; without it, a missing runtime fails the build.
 */

const appDir = resolve(import.meta.dir, "..");
const repoRoot = resolve(appDir, "..");
const uiDir = join(appDir, "src/components/ui");
const utilsFile = join(appDir, "src/lib/utils.ts");
const tokensFile = join(appDir, "src/lib/artifacts/tokens.css");
const appThemeFile = join(appDir, "src/theme.css");
const runtimeSource = join(appDir, "src/lib/artifacts/bridge/page-runtime.ts");

const { values: args } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    out: { type: "string" },
    "allow-missing-runtime": { type: "boolean", default: false },
  },
  strict: true,
});

const defaultOut = join(appDir, "dist-artifacts-kit");
const outDir = resolve(args.out ?? defaultOut);

/** What a page imports from the kit at run time, kept out of @openbot/ui so there is one copy. */
const EXTERNAL = [
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react-dom",
  "react-dom/client",
];

/** The packages a primitive may import for it to go into @openbot/ui. */
const ALLOWED_PACKAGES = [
  "react",
  "react-dom",
  "@base-ui/react",
  "class-variance-authority",
  "clsx",
  "tailwind-merge",
  // The glyphs the app's icons module draws, bundled into @openbot/ui: only the ones it names.
  "@hugeicons/react",
  "@hugeicons/core-free-icons",
];

/** The app's icons module, which @openbot/ui carries as its own (`icons.js`). */
const iconsFile = join(appDir, "src/components/icons/index.tsx");

/** The real packages copied into the kit's node_modules, besides @openbot/ui. */
const COPIED = ["react", "react-dom", "scheduler"];

const PRODUCTION = { "process.env.NODE_ENV": '"production"' };

function fail(message: string): never {
  console.error(`artifacts kit: ${message}`);
  process.exit(1);
}

/** The real directory of an installed package, found the way Node finds it, from `from` upwards. */
function packageDir(name: string, from: string): string {
  let dir = from;
  for (;;) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json")))
      return realpathSync(candidate);
    const parent = dirname(dir);
    if (parent === dir) fail(`${name} is not installed (looked from ${from})`);
    dir = parent;
  }
}

function packageVersion(dir: string): string {
  const { version } = JSON.parse(
    readFileSync(join(dir, "package.json"), "utf8"),
  );
  if (typeof version !== "string") fail(`${dir}/package.json has no version`);
  return version;
}

/** What a kit directory holds, and nothing else. */
const KIT_ENTRIES = [
  "kit.json",
  "theme.css",
  "tokens.css",
  "tailwindcss",
  "runtime.js",
  "node_modules",
];

/** Clear the output, refusing to wipe a directory that holds anything but a kit (or part of one). */
function prepareOut() {
  if (existsSync(outDir)) {
    const foreign = readdirSync(outDir).filter(
      (entry) => !KIT_ENTRIES.includes(entry),
    );
    if (foreign.length)
      fail(
        `${outDir} holds ${foreign.join(", ")}, which no kit has; refusing to replace it`,
      );
    rmSync(outDir, { recursive: true, force: true });
  }
  mkdirSync(outDir, { recursive: true });
}

function allowedPackage(path: string) {
  return ALLOWED_PACKAGES.some(
    (name) => path === name || path.startsWith(`${name}/`),
  );
}

/**
 * The primitives that can go into @openbot/ui: every file in components/ui whose imports are only
 * the allowed packages, `@/lib/utils`, and primitives that are themselves in. One that reaches into
 * the app (its hooks, its stores) or into another package stays out, with the reason.
 */
function choosePrimitives() {
  const transpiler = new Bun.Transpiler({ loader: "tsx" });
  const files = readdirSync(uiDir)
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .sort();
  const siblings = new Map<string, string[]>();
  const skipped = new Map<string, string>();
  for (const file of files) {
    const name = file.replace(/\.tsx?$/, "");
    const imports = transpiler
      .scanImports(readFileSync(join(uiDir, file), "utf8"))
      .map((entry) => entry.path);
    const own: string[] = [];
    const outside: string[] = [];
    for (const path of imports) {
      if (
        path === "@/lib/utils" ||
        path === "@/components/icons" ||
        allowedPackage(path)
      )
        continue;
      const sibling = /^@\/components\/ui\/(.+)$/.exec(path)?.[1];
      if (sibling) own.push(sibling);
      else outside.push(path);
    }
    if (outside.length) skipped.set(name, `imports ${outside.join(", ")}`);
    else siblings.set(name, own);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, own] of siblings) {
      const missing = own.filter((sibling) => !siblings.has(sibling));
      if (!missing.length) continue;
      siblings.delete(name);
      skipped.set(name, `uses ${missing.join(", ")}, which is left out`);
      changed = true;
    }
  }
  return { included: [...siblings.keys()].sort(), skipped };
}

function primitiveFile(name: string) {
  const tsx = join(uiDir, `${name}.tsx`);
  return existsSync(tsx) ? tsx : join(uiDir, `${name}.ts`);
}

/**
 * A CommonJS dependency of Base UI that calls `require("react")` would, with React external, be
 * left as a `require` an ES module can't make in a browser. Each such call is pointed at a small ES
 * module that re-exports the external, which the page compiler then resolves to the kit's React.
 */
const externalsFromCommonJs: Plugin = {
  name: "externals-from-commonjs",
  setup(pluginBuild) {
    const filter = /^(react|react-dom)(\/.*)?$/;
    pluginBuild.onResolve({ filter }, (resolveArgs) =>
      resolveArgs.kind === "require-call"
        ? { path: resolveArgs.path, namespace: "external-as-esm" }
        : undefined,
    );
    pluginBuild.onLoad(
      { filter: /.*/, namespace: "external-as-esm" },
      (loadArgs) => ({
        contents: `export * from ${JSON.stringify(loadArgs.path)};\nexport { default } from ${JSON.stringify(loadArgs.path)};\n`,
        loader: "js",
      }),
    );
  },
};

/**
 * Base UI's one CommonJS dependency, use-sync-external-store, as ES modules, so nothing in
 * @openbot/ui runs at the top level and a page's bundler can leave out what it doesn't use.
 * Bundled as CommonJS, each chunk that touched it called it at load (`__toESM(require_shim())`),
 * which a bundler must keep.
 *
 * - `use-sync-external-store/shim` is React's own `useSyncExternalStore` whenever React has one
 *   (its code: `React.useSyncExternalStore !== undefined ? React.useSyncExternalStore : shim`), and
 *   the kit's React 19 has, so it is that export.
 * - `.../shim/with-selector` is the package's own production file, unchanged, run the first time
 *   the hook is called rather than when the module loads.
 */
const syncExternalStoreAsEsm: Plugin = {
  name: "use-sync-external-store-as-esm",
  setup(pluginBuild) {
    pluginBuild.onResolve(
      { filter: /^use-sync-external-store\/shim(\/index(\.js)?)?$/ },
      () => ({ path: "shim", namespace: "sync-external-store" }),
    );
    pluginBuild.onResolve(
      { filter: /^use-sync-external-store\/shim\/with-selector(\.js)?$/ },
      async (resolveArgs) => {
        if (resolveArgs.pluginData === "original") return undefined;
        const original = await pluginBuild.resolve(resolveArgs.path, {
          kind: resolveArgs.kind,
          resolveDir: resolveArgs.resolveDir,
          importer: resolveArgs.importer,
          pluginData: "original",
        });
        if (original.errors.length)
          fail(`can't find ${resolveArgs.path}: ${original.errors[0]?.text}`);
        // A short name, not the file's path, which would name this machine in the bundle.
        return {
          path: "with-selector",
          namespace: "sync-external-store",
          pluginData: join(
            dirname(original.path),
            "../cjs/use-sync-external-store-shim/with-selector.production.js",
          ),
        };
      },
    );
    pluginBuild.onLoad(
      { filter: /^shim$/, namespace: "sync-external-store" },
      () => ({
        contents: 'export { useSyncExternalStore } from "react";\n',
        loader: "js",
      }),
    );
    pluginBuild.onLoad(
      { filter: /^with-selector$/, namespace: "sync-external-store" },
      (loadArgs) => ({
        contents: [
          'import * as React from "react";',
          'import { useSyncExternalStore } from "react";',
          "let loaded;",
          "function load() {",
          "  if (loaded) return loaded;",
          "  const module = { exports: {} };",
          "  const exports = module.exports;",
          "  const require = (id) => {",
          '    if (id === "react") return React;',
          '    if (id === "use-sync-external-store/shim") return { useSyncExternalStore };',
          '    throw new Error("use-sync-external-store/shim/with-selector requires " + id);',
          "  };",
          readFileSync(loadArgs.pluginData as string, "utf8"),
          "  loaded = module.exports;",
          "  return loaded;",
          "}",
          "export function useSyncExternalStoreWithSelector(subscribe, getSnapshot, getServerSnapshot, selector, isEqual) {",
          "  return load().useSyncExternalStoreWithSelector(subscribe, getSnapshot, getServerSnapshot, selector, isEqual);",
          "}",
          "",
        ].join("\n"),
        loader: "js",
      }),
    );
  },
};

/**
 * Each of the app's icons is one `defineIcon(...)` call, which makes a component and nothing else.
 * Marked `@__PURE__` in what @openbot/ui ships, a page's bundler leaves out every icon the page
 * doesn't draw, so a page that draws one icon carries that one glyph and not the whole set (a
 * primitive's own icon, Dialog's close, included).
 *
 * Every call is marked, wherever it stands, and each set of icons the module exports
 * (`export const ListIcon = { add: defineIcon(...), ... };`) is made in a pure function called once,
 * so a page that uses no icon of a set carries none of it. A set is an object, and a bundler keeps
 * an object whose values read another one (`WorkIcon = { manage: ListIcon.choose }`): marking only
 * `= defineIcon(` left the new design's sets in every page that drew any icon, about 36 KB of
 * glyphs (Dialog went from 96 KB to 140 KB, 1 Jan 2027; artifacts-kit.test.ts holds the budget).
 */
const iconsArePure: Plugin = {
  name: "icons-are-pure",
  setup(pluginBuild) {
    pluginBuild.onLoad({ filter: /components\/icons\/index\.tsx$/ }, (args) => {
      const source = readFileSync(args.path, "utf8");
      // Each call, never the declaration (`function defineIcon(`).
      const marked = source.replace(
        /(?<!function\s+)\bdefineIcon\(/g,
        "/* @__PURE__ */ defineIcon(",
      );
      if (marked === source) fail(`${args.path} defines no icon`);
      // Each exported set: `{` ending its first line, indented entries, and `};` alone closing it.
      const sets = marked.replace(
        /^export const (\w+)(: [^=\n]+)? = \{\n((?:[ \t].*\n|\n)*?)\};$/gm,
        (_whole, name: string, type: string | undefined, body: string) =>
          `export const ${name}${type ?? ""} = /* @__PURE__ */ (() => ({\n${body}}))();`,
      );
      return { contents: sets, loader: "tsx" };
    });
  },
};

/** Every name each primitive exports, failing when two export the same name. */
async function exportedNames(files: string[]) {
  const result = await build({
    entryPoints: files,
    bundle: false,
    write: false,
    metafile: true,
    format: "esm",
    outdir: join(tmpdir(), "openbot-artifacts-kit-exports"),
    tsconfig: join(appDir, "tsconfig.json"),
    jsx: "automatic",
    absWorkingDir: repoRoot,
    logLevel: "silent",
  });
  const owner = new Map<string, string>();
  for (const [output, meta] of Object.entries(result.metafile.outputs)) {
    for (const name of meta.exports) {
      const earlier = owner.get(name);
      if (earlier)
        fail(
          `${name} is exported by both ${earlier} and ${output}; @openbot/ui needs one`,
        );
      owner.set(name, output);
    }
  }
  return [...owner.keys()].sort();
}

async function buildUi(version: string) {
  const { included, skipped } = choosePrimitives();
  if (!included.includes("button") || !included.includes("card"))
    fail("Button and Card must be in @openbot/ui");
  const files = included.map(primitiveFile);
  const names = await exportedNames([...files, utilsFile, iconsFile]);

  const dir = join(outDir, "node_modules/@openbot/ui");
  mkdirSync(dir, { recursive: true });
  /*
   * One module per primitive (button.js, dialog.js, ...) and `cn` in utils.js, with what several
   * share (Base UI's internals, cva, clsx, tailwind-merge) split into chunks/, and an index.js that
   * only re-exports them. With `"sideEffects": false`, a page that imports Button from the index
   * bundles button.js and the chunks it reaches, and nothing else. One bundled file was one module
   * to the page's bundler, which kept almost all of it whatever the page used.
   */
  const entryPoints = Object.fromEntries([
    ...included.map((name) => [name, primitiveFile(name)]),
    ["utils", utilsFile],
    ["icons", iconsFile],
  ]);
  const result = await build({
    entryPoints,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    outdir: dir,
    entryNames: "[name]",
    chunkNames: "chunks/[name]-[hash]",
    external: EXTERNAL,
    define: PRODUCTION,
    tsconfig: join(appDir, "tsconfig.json"),
    jsx: "automatic",
    jsxDev: false,
    legalComments: "inline",
    metafile: true,
    plugins: [syncExternalStoreAsEsm, externalsFromCommonJs, iconsArePure],
    // Paths in the bundle's comments start at the repository, not at whoever built it.
    absWorkingDir: repoRoot,
    logLevel: "warning",
  });
  const built = Object.values(result.metafile.outputs).flatMap((output) =>
    output.entryPoint ? output.exports : [],
  );
  const lost = names.filter((name) => !built.includes(name));
  if (lost.length)
    fail(`@openbot/ui lost exports in bundling: ${lost.join(", ")}`);
  writeFileSync(
    join(dir, "index.js"),
    `${[...included, "utils", "icons"].map((name) => `export * from "./${name}.js";`).join("\n")}\n`,
  );

  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify(
      {
        name: "@openbot/ui",
        version,
        type: "module",
        main: "./index.js",
        module: "./index.js",
        exports: { ".": "./index.js" },
        sideEffects: false,
      },
      null,
      2,
    )}\n`,
  );
  return { included, skipped, names };
}

/**
 * The first `<prelude> { ... }` rule in `css` that starts a line (so never a mention of it in a
 * comment), braces balanced, comments and strings skipped.
 */
function cssBlock(css: string, prelude: string, file: string) {
  const escaped = prelude.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = new RegExp(`^${escaped}\\s*\\{`, "m").exec(css)?.index ?? -1;
  if (start < 0) fail(`${file} has no ${prelude} rule`);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css.startsWith("/*", i)) {
      i = css.indexOf("*/", i + 2) + 1;
      continue;
    }
    const char = css[i];
    if (char === '"' || char === "'") {
      i = css.indexOf(char, i + 1);
      continue;
    }
    if (char === "{") depth++;
    if (char === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  fail(`${file}: ${prelude} is never closed`);
}

/**
 * The default artifact design ("Ink and blue", shared/artifacts/default-design.ts) over the tokens,
 * as the app's renderer lays it over a deck, a dashboard or a document nobody themed: the brand blue
 * as `primary`, with the text on it worked out readable, in light and in dark. A page's own CSS comes
 * after the kit, so a page that sets its own colours keeps them.
 */
function defaultDesignCss() {
  const block = (selector: string, mode: "light" | "dark") =>
    [
      `${selector} {`,
      ...Object.entries(resolveThemeVariables(DEFAULT_THEME, mode)).map(
        ([name, value]) => `  ${name}: ${value};`,
      ),
      "}",
    ].join("\n");
  return [
    "/* The default artifact design, from shared/artifacts/default-design.ts */",
    block(":root", "light"),
    block(".dark", "dark"),
  ].join("\n");
}

function themeCss() {
  const appTheme = readFileSync(appThemeFile, "utf8");
  const darkVariant = /^@custom-variant dark .*;$/m.exec(appTheme)?.[0];
  if (!darkVariant) fail("app/src/theme.css has no dark variant");
  // The app's page text face, from its `body` rule. The rest of that rule sizes the app's window
  // (a minimum height of the viewport, which would stop a page's frame from fitting its content),
  // so only the face is taken, into the base layer where a page's own classes can still change it.
  const bodyFont = /font-family:\s*([^;]+);/.exec(
    cssBlock(appTheme, "body", "app/src/theme.css"),
  )?.[1];
  if (!bodyFont) fail("app/src/theme.css: body has no font-family");

  // The variants (data-open:, data-checked:, ...) and animations (animate-in, fade-in-0, ...) the
  // primitives are written with, which the app's stylesheet takes from these two packages.
  const shadcn = readFileSync(
    join(packageDir("shadcn", appDir), "dist/tailwind.css"),
    "utf8",
  );
  const animateDir = packageDir("tw-animate-css", appDir);
  const animate = readFileSync(join(animateDir, "dist/tw-animate.css"), "utf8");

  // Inter, as the app loads it from @fontsource-variable/inter: the latin subset, inlined, since
  // a page can fetch nothing.
  const faceDir = packageDir("@fontsource-variable/inter", appDir);
  const faceCss = readFileSync(join(faceDir, "index.css"), "utf8");
  const latin = cssBlock(
    faceCss.slice(faceCss.indexOf("/* inter-latin-wght-normal */")),
    "@font-face",
    "@fontsource-variable/inter/index.css",
  );
  const unicodeRange = /unicode-range:\s*([^;]+);/.exec(latin)?.[1];
  if (!unicodeRange) fail("Inter's latin @font-face has no unicode-range");
  const woff2 = readFileSync(
    join(faceDir, "files/inter-latin-wght-normal.woff2"),
  );
  // Registered under the name the app's stylesheet uses ("Inter Variable") and under the font's
  // own name ("Inter"), which is what a Bot writes when it names the font. CSS has no aliases, so
  // the face is declared once per name, from the same bytes.
  const src = `url("data:font/woff2;base64,${woff2.toString("base64")}") format("woff2-variations")`;
  const fontFace = ["Inter Variable", "Inter"]
    .map((family) =>
      [
        "@font-face {",
        `  font-family: "${family}";`,
        "  font-style: normal;",
        "  font-display: swap;",
        "  font-weight: 300 900;",
        `  src: ${src};`,
        `  unicode-range: ${unicodeRange};`,
        "}",
      ].join("\n"),
    )
    .join("\n");

  return [
    "/*",
    " * OpenBot's design system for an artifact's page: a Tailwind v4 input stylesheet. Written by",
    " * `bun run artifacts:kit` from app/src/theme.css; don't edit it. The page compiler imports",
    " * Tailwind itself (from tailwindcss/ beside this file) before it.",
    " */",
    '@import "./tokens.css";',
    "",
    defaultDesignCss(),
    "",
    darkVariant,
    "",
    `/* shadcn/tailwind.css, shadcn ${packageVersion(packageDir("shadcn", appDir))} */`,
    shadcn.trim(),
    "",
    `/* tw-animate-css ${packageVersion(animateDir)} */`,
    animate.trim(),
    "",
    `/* Inter Variable, latin, @fontsource-variable/inter ${packageVersion(faceDir)} */`,
    fontFace,
    "",
    "/* From app/src/theme.css */",
    cssBlock(appTheme, "@theme inline", "app/src/theme.css"),
    "",
    cssBlock(appTheme, "@layer base", "app/src/theme.css"),
    "",
    "@layer base {",
    "  body {",
    `    font-family: ${bodyFont};`,
    "  }",
    "}",
    "",
    cssBlock(appTheme, '[data-slot="item-description"]', "app/src/theme.css"),
    "",
  ].join("\n");
}

function checkRuntimeSource() {
  if (existsSync(runtimeSource) || args["allow-missing-runtime"]) return;
  fail(
    "app/src/lib/artifacts/bridge/page-runtime.ts is missing, so there is no runtime.js to build. " +
      "Pass --allow-missing-runtime to build the kit without it.",
  );
}

async function buildRuntime() {
  if (!existsSync(runtimeSource)) {
    console.warn(
      "artifacts kit: no page runtime yet; runtime.js left out (--allow-missing-runtime)",
    );
    return false;
  }
  await build({
    entryPoints: [runtimeSource],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2020",
    minify: true,
    define: PRODUCTION,
    tsconfig: join(appDir, "tsconfig.json"),
    legalComments: "none",
    outfile: join(outDir, "runtime.js"),
    // Paths in the bundle's comments start at the repository, not at whoever built it.
    absWorkingDir: repoRoot,
    logLevel: "warning",
  });
  return true;
}

function sizeOf(path: string): number {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.size;
  return readdirSync(path).reduce(
    (total, entry) => total + sizeOf(join(path, entry)),
    0,
  );
}

function kb(bytes: number) {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${(bytes / 1024).toFixed(1)} KB`;
}

if (!existsSync(tokensFile))
  fail(
    "app/src/lib/artifacts/tokens.css is missing; run `bun run tokens:generate`",
  );
checkRuntimeSource();

prepareOut();

const provided: Record<string, string> = {};
for (const name of COPIED) {
  // scheduler is react-dom's dependency, so it is found from react-dom, as react-dom finds it.
  const from = name === "scheduler" ? packageDir("react-dom", appDir) : appDir;
  const source = packageDir(name, from);
  cpSync(source, join(outDir, "node_modules", name), {
    recursive: true,
    dereference: true,
  });
  provided[name] = packageVersion(source);
}

const openbotVersion = packageVersion(repoRoot);
const ui = await buildUi(openbotVersion);
provided["@openbot/ui"] = openbotVersion;

cpSync(tokensFile, join(outDir, "tokens.css"));
writeFileSync(join(outDir, "theme.css"), themeCss());

const tailwindDir = packageDir("tailwindcss", appDir);
mkdirSync(join(outDir, "tailwindcss"), { recursive: true });
for (const file of [
  "index.css",
  "theme.css",
  "preflight.css",
  "utilities.css",
]) {
  cpSync(join(tailwindDir, file), join(outDir, "tailwindcss", file));
}

const hasRuntime = await buildRuntime();

const sorted = Object.fromEntries(
  Object.entries(provided).sort(([a], [b]) => a.localeCompare(b)),
);
// `tailwindcss` names the version the stylesheets in tailwindcss/ come from, so the compiler can
// run the same one; `provided` is exactly what node_modules/ holds.
writeFileSync(
  join(outDir, "kit.json"),
  `${JSON.stringify(
    { kit: 1, tailwindcss: packageVersion(tailwindDir), provided: sorted },
    null,
    2,
  )}\n`,
);

console.log(`artifacts kit written to ${outDir}`);
for (const entry of [
  "kit.json",
  "theme.css",
  "tokens.css",
  "tailwindcss",
  ...(hasRuntime ? ["runtime.js"] : []),
  ...COPIED.map((name) => `node_modules/${name}`),
  "node_modules/@openbot/ui",
]) {
  console.log(`  ${entry.padEnd(30)} ${kb(sizeOf(join(outDir, entry)))}`);
}
console.log(
  `  @openbot/ui: ${ui.included.length} primitives, ${ui.names.length} exports`,
);
for (const [name, reason] of ui.skipped)
  console.log(`  left out ${name}: ${reason}`);
