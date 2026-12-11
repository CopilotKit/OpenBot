import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { build } from "esbuild";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { scheme, TOKENS } from "../../tokens/src/scheme";
import { DEFAULT_THEME } from "../src/components/artifacts/kinds/designs";
import { resolveThemeVariables } from "../src/components/artifacts/kinds/theme-colors";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (281 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * The artifacts kit: what a Bot's page is compiled against (app/scripts/build-artifacts-kit.ts).
 *
 * A page runs in a sandboxed frame with no network and none of the app's files, so everything it
 * draws with comes from the kit: OpenBot's primitives as `@openbot/ui` with the app's own icons, one React,
 * the tokens, and the Tailwind stylesheet that maps them. These build a real kit into a temporary
 * directory with the real script, and then use it the way the page compiler does: esbuild bundles a
 * page from the kit's node_modules alone, and Tailwind compiles its classes from the kit's
 * stylesheets alone.
 *
 * With OPENBOT_APP_BROWSER=1, a real Chromium also draws a page built from the kit and holds its
 * Button and Card to the app's own, light and dark. `OPENBOT_SHOTS=<dir>` saves what it drew.
 */

const APP = join(import.meta.dir, "..");
const ROOT = join(APP, "..");
const SCRIPT = join(APP, "scripts", "build-artifacts-kit.ts");
const RUNTIME_SOURCE = join(APP, "src/lib/artifacts/bridge/page-runtime.ts");
// Opens Chromium itself, so it runs where Chromium is selected (browser-engines.ts).
const browserAsked = ownBrowsersAsked();
const shots = process.env.OPENBOT_SHOTS;

let scratch: string;
let kit: string;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "openbot-artifacts-kit-")));
  kit = join(scratch, "kit");
  const run = Bun.spawnSync(
    [
      "bun",
      SCRIPT,
      "--out",
      kit,
      ...(existsSync(RUNTIME_SOURCE) ? [] : ["--allow-missing-runtime"]),
    ],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  );
  if (run.exitCode !== 0)
    throw new Error(
      `the kit build failed (${run.exitCode}):\n${run.stdout.toString()}${run.stderr.toString()}`,
    );
}, 240_000);

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const read = (path: string) => readFileSync(join(kit, path), "utf8");

/** Every package directory under the kit's node_modules, scoped ones by their full name. */
function packagesIn(nodeModules: string): string[] {
  return readdirSync(nodeModules).flatMap((entry) =>
    entry.startsWith("@")
      ? readdirSync(join(nodeModules, entry)).map((name) => `${entry}/${name}`)
      : [entry],
  );
}

/** A page's script, bundled by esbuild as the page compiler does: from the kit and nothing else. */
async function bundlePage(source: string, options: { minify?: boolean } = {}) {
  const dir = join(scratch, `page-${crypto.randomUUID()}`);
  mkdirSync(dir);
  const entry = join(dir, "page.tsx");
  writeFileSync(entry, source);
  const result = await build({
    entryPoints: [entry],
    absWorkingDir: dir,
    bundle: true,
    write: false,
    metafile: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    minify: options.minify ?? false,
    nodePaths: [join(kit, "node_modules")],
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  const inputs = Object.keys(result.metafile.inputs).map((input) =>
    resolve(dir, input),
  );
  // The files that put something in the bundle (esbuild reads every file a package re-exports,
  // then leaves out what nothing uses).
  const output = Object.values(result.metafile.outputs)[0];
  const used = Object.entries(output?.inputs ?? {})
    .filter(([, input]) => input.bytesInOutput > 0)
    .map(([input]) => resolve(dir, input));
  return { code: result.outputFiles[0]?.text ?? "", inputs, used };
}

/** A page's stylesheet, compiled by Tailwind from the kit's stylesheets alone. */
async function kitStylesheet(classes: string[]) {
  const compiler = await compile(
    '@import "tailwindcss";\n@import "./theme.css";\n',
    {
      base: kit,
      loadStylesheet: async (id, base) => {
        const path =
          id === "tailwindcss"
            ? join(kit, "tailwindcss", "index.css")
            : resolve(base, id);
        if (relative(kit, path).startsWith(".."))
          throw new Error(`a page's stylesheet reached outside the kit: ${id}`);
        return {
          path,
          base: dirname(path),
          content: readFileSync(path, "utf8"),
        };
      },
    },
  );
  return compiler.build(classes);
}

const PAGE = `
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, IconCheck } from "@openbot/ui";
import { createRoot } from "react-dom/client";

function Page() {
  return (
    <div className="p-6">
      <Card className="flex max-w-sm flex-col gap-3 p-4">
        <CardHeader>
          <CardTitle>Quarterly plan</CardTitle>
          <CardDescription>Ready for review</CardDescription>
        </CardHeader>
        <CardContent>
          <Button>
            <IconCheck />
            Approve
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Page />);
`;

describe("the artifacts kit", () => {
  test("kit.json names every package in node_modules at its installed version", () => {
    const kitJson = JSON.parse(read("kit.json"));
    expect(kitJson.kit).toBe(1);
    const nodeModules = join(kit, "node_modules");
    const found = Object.fromEntries(
      packagesIn(nodeModules).map((name) => [
        name,
        JSON.parse(
          readFileSync(join(nodeModules, name, "package.json"), "utf8"),
        ).version,
      ]),
    );
    expect(kitJson.provided).toEqual(found);
    expect(Object.keys(found).sort()).toEqual([
      "@openbot/ui",
      "react",
      "react-dom",
      "scheduler",
    ]);
    // The very React the app runs, so a page and the app draw the same way.
    const appReact = JSON.parse(
      readFileSync(join(APP, "node_modules/react/package.json"), "utf8"),
    ).version;
    expect(found.react).toBe(appReact);
    expect(found["react-dom"]).toBe(appReact);
    expect(kitJson.tailwindcss).toBe(
      JSON.parse(
        readFileSync(
          join(APP, "node_modules/tailwindcss/package.json"),
          "utf8",
        ),
      ).version,
    );
    for (const file of [
      "index.css",
      "theme.css",
      "preflight.css",
      "utilities.css",
    ]) {
      expect(read(`tailwindcss/${file}`)).toBe(
        readFileSync(join(APP, "node_modules/tailwindcss", file), "utf8"),
      );
    }
  });

  test("@openbot/ui is ES modules of the primitives that take React from outside", async () => {
    const pkg = JSON.parse(read("node_modules/@openbot/ui/package.json"));
    expect(pkg).toMatchObject({
      name: "@openbot/ui",
      type: "module",
      main: "./index.js",
      module: "./index.js",
      exports: { ".": "./index.js" },
      sideEffects: false,
    });
    const ui = join(kit, "node_modules/@openbot/ui");
    const files = readdirSync(ui, { recursive: true, encoding: "utf8" }).filter(
      (file) => file.endsWith(".js"),
    );
    const js = files.map((file) => readFileSync(join(ui, file), "utf8"));
    const all = js.join("\n");
    // React and React DOM are bare imports the page's bundle resolves to the kit's copy. The icons
    // are the app's own, inside it (icons.js), with no icon set for a page to import around them.
    expect(all).toMatch(/^import .* from "react";$/m);
    expect(all).toMatch(/^import .* from "react\/jsx-runtime";$/m);
    expect(all).not.toMatch(/from "@(tabler|hugeicons)\//);
    expect(read("node_modules/@openbot/ui/index.js")).toContain(
      'export * from "./icons.js";',
    );
    // No copy of React or React DOM is inside it, no require an ES module can't make, and no
    // CommonJS wrapper whose call at load would have to be kept by every page that reaches it.
    for (const inside of [
      "react.production",
      "react.development",
      "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE",
      "__SECRET_INTERNALS",
      "ReactCurrentDispatcher",
      "exports.Children",
      "Dynamic require of",
      "__commonJS",
      "__toESM",
    ]) {
      expect(`${inside}: ${all.includes(inside)}`).toBe(`${inside}: false`);
    }
    // Nor a path from the machine that built it.
    expect(all.includes(ROOT)).toBe(false);
    // The index only re-exports, one module per primitive.
    expect(read("node_modules/@openbot/ui/index.js")).toMatch(
      /^(export \* from "\.\/[\w-]+\.js";\n)+$/,
    );

    const result = await build({
      entryPoints: [join(ui, "index.js")],
      bundle: true,
      write: false,
      metafile: true,
      format: "esm",
      outdir: join(scratch, "exports"),
      external: ["react", "react-dom"],
      logLevel: "silent",
    });
    const exported = Object.values(result.metafile.outputs)[0]?.exports ?? [];
    for (const name of [
      "Button",
      "buttonVariants",
      "Card",
      "CardContent",
      "CardHeader",
      "CardTitle",
      "Checkbox",
      "Dialog",
      "DialogContent",
      "DropdownMenu",
      "Empty",
      "Field",
      "Input",
      "Item",
      "Label",
      "Popover",
      "Progress",
      "Select",
      "Separator",
      "Skeleton",
      "Switch",
      "Table",
      "Tabs",
      "Textarea",
      "Tooltip",
      "cn",
      "toast",
      // The app's icons, by the names its screens use.
      "IconCheck",
      "IconPlus",
      "IconLayoutDashboard",
    ]) {
      expect(exported).toContain(name);
    }
    // The primitives that reach into the app stay out.
    expect(exported).not.toContain("Sidebar");
    expect(exported).not.toContain("Carousel");
  });

  test("theme.css is the app's theme for Tailwind, with Figtree inlined", () => {
    const css = read("theme.css");
    const appTheme = readFileSync(join(APP, "src/theme.css"), "utf8");
    expect(css).toContain(
      /^@custom-variant dark .*;$/m.exec(appTheme)?.[0] ?? "no dark variant",
    );
    expect(css).toContain("@custom-variant dark (&:is(.dark *");
    expect(css).toContain('@import "./tokens.css";');
    expect(/@import\s+["']tailwindcss/.test(css)).toBe(false);
    // Every mapping the app's @theme makes: colors, radius steps, text sizes, the font.
    const mappings = [...appTheme.matchAll(/^\s*(--[\w-]+:\s*[^;]+;)/gm)]
      .map((match) => match[1] as string)
      .filter((line) => !/^--(background|foreground|empty-pattern)/.test(line));
    expect(mappings.length).toBeGreaterThan(40);
    for (const line of mappings.filter((line) =>
      /^--(color|radius|text|font)-/.test(line),
    )) {
      expect(css).toContain(line);
    }
    for (const token of TOKENS.filter(
      (name) => name !== "empty-pattern-color",
    )) {
      expect(css).toContain(`--color-${token}: var(--${token});`);
    }
    // The variants and animations the primitives are written with.
    expect(css).toContain("@custom-variant data-open");
    expect(css).toContain("--animate-in");

    // The face, under the app's name for it and under the font's own name, which is what a Bot
    // writes in a page ("font-family: Figtree"). Both from the same bytes.
    const face = readFileSync(
      join(
        APP,
        "node_modules/@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2",
      ),
    );
    const faces = [...css.matchAll(/@font-face\s*{[^}]*}/g)].map(
      (match) => match[0],
    );
    const families = faces.map(
      (rule) => /font-family:\s*"([^"]+)"/.exec(rule)?.[1],
    );
    expect(families).toEqual(["Figtree Variable", "Figtree"]);
    for (const rule of faces) {
      expect(rule).toContain("font-display: swap");
      expect(rule).toContain("font-weight: 300 900");
      const data = /url\("data:font\/woff2;base64,([A-Za-z0-9+/=]+)"\)/.exec(
        rule,
      )?.[1];
      expect(data).toBeDefined();
      expect(Buffer.from(data as string, "base64").equals(face)).toBe(true);
    }
  });

  test("tokens.css holds every token, light and dark", () => {
    const css = read("tokens.css");
    expect(css).toBe(
      readFileSync(join(APP, "src/lib/artifacts/tokens.css"), "utf8"),
    );
    const light = /:root\s*{([^}]*)}/.exec(css)?.[1] ?? "";
    const dark = /\.dark\s*{([^}]*)}/.exec(css)?.[1] ?? "";
    expect(light).toContain("color-scheme: light;");
    expect(dark).toContain("color-scheme: dark;");
    // The web app's own corner radius (app/src/theme.css), so a page's corners match the app's.
    const radius = /:root\s*{[^}]*?--radius:\s*([^;]+);/
      .exec(readFileSync(join(APP, "src/theme.css"), "utf8"))?.[1]
      ?.trim();
    expect(radius).toBeDefined();
    expect(light).toContain(`--radius: ${radius};`);
    for (const name of TOKENS) {
      expect(light).toContain(`--${name}: ${scheme.light[name]};`);
      expect(dark).toContain(`--${name}: ${scheme.dark[name]};`);
    }
  });

  test.skipIf(!existsSync(RUNTIME_SOURCE))(
    "runtime.js is one self-contained script",
    () => {
      const js = read("runtime.js").trim();
      expect(js).toMatch(/^("use strict";)?\(\(\)=>\{/);
      expect(js).not.toMatch(/\bimport\s*[{*"']|\brequire\(/);
    },
  );

  test("Tailwind compiles a page's classes from the kit's stylesheets alone", async () => {
    const css = await kitStylesheet([
      "bg-primary",
      "text-primary-foreground",
      "rounded-lg",
      "font-sans",
      "dark:bg-card",
      "data-open:animate-in",
      "text-sm",
    ]);
    const expected = [
      // The tokens, and the utilities that read them.
      /--primary: oklch\(/,
      /\.bg-primary\s*{\s*background-color: var\(--primary\);/,
      // Dark under `.dark`, and not inside an artifact drawn in its own light scheme.
      /\.dark\\:bg-card:is\(\.dark \*, \[data-color-scheme="dark"\], \[data-color-scheme="dark"\] \*\):not\(\[data-color-scheme="light"\], \[data-color-scheme="light"\] \*\)\s*{\s*background-color: var\(--card\);/,
      /\.rounded-lg\s*{\s*border-radius: var\(--radius\);/,
      // The app's type scale: Tailwind's own, so text-sm is 14px.
      /\.text-sm\s*{\s*font-size: var\(--text-sm\);/,
      /--text-sm: 0\.875rem;/,
      /\.data-open\\:animate-in:where\(\[data-state="open"\]\)/,
      // The app's base layer and its text face.
      /border-color: var\(--border\);/,
      /\.font-sans\s*{\s*font-family: "Figtree Variable", ui-sans-serif, system-ui, sans-serif;/,
      /body\s*{\s*font-family: "Figtree Variable", ui-sans-serif, system-ui, sans-serif;/,
      /src: url\("data:font\/woff2;base64,/,
    ];
    expect(
      expected.filter((pattern) => !pattern.test(css)).map(String),
    ).toEqual([]);
  });

  test("esbuild bundles a page from the kit with exactly one React", async () => {
    const { code, inputs, used } = await bundlePage(PAGE);
    // Everything came from the page and the kit, nothing from the app's own node_modules.
    for (const input of inputs) {
      expect(input.startsWith(scratch)).toBe(true);
    }
    const reactCores = inputs.filter((input) =>
      /node_modules\/react\/cjs\/react\.(production|development)\.js$/.test(
        input,
      ),
    );
    expect(reactCores).toEqual([
      join(kit, "node_modules/react/cjs/react.production.js"),
    ]);
    expect(
      inputs.filter((input) => input.includes("/react-dom/cjs/")).length,
    ).toBeGreaterThan(0);
    expect(inputs.some((input) => input.includes("development"))).toBe(false);
    // React's own `Children` export, defined once in the whole bundle.
    expect(code.split("exports.Children = ").length - 1).toBe(1);
    // The one icon the page uses, not the app's whole set.
    expect(
      used.some((input) => input.includes("node_modules/@openbot/ui/")),
    ).toBe(true);
    expect(code).toContain('"check"');
    for (const other of ['"trash"', '"brand-github"', '"layout-dashboard"'])
      expect(`${other}: ${code.includes(other)}`).toBe(`${other}: false`);
  });

  /*
   * A page pays for the primitives it imports, not for all of them. Measured as the page compiler
   * would build it (minified, with React, React DOM and the icons left out, since every page pays
   * for those anyway), and held to the same primitive bundled straight from the app's source with
   * the app's own packages: the kit may add almost nothing to that.
   *
   * What Button really costs, measured when this was written: 37 KB, of which 27 KB is `cn`
   * (tailwind-merge) and the rest Base UI's button. Dialog: 96 KB. Everything: 405 KB. One bundled
   * file instead, which a page's bundler could not shake, cost 353 KB for Button alone.
   */
  test("a page pays only for the primitives it imports", async () => {
    const external = ["react", "react-dom"];
    const define = { "process.env.NODE_ENV": '"production"' };
    const fromKit = async (imports: string) => {
      const dir = join(scratch, `size-${crypto.randomUUID()}`);
      mkdirSync(dir);
      writeFileSync(join(dir, "page.ts"), imports);
      const result = await build({
        entryPoints: [join(dir, "page.ts")],
        absWorkingDir: dir,
        bundle: true,
        write: false,
        format: "esm",
        minify: true,
        nodePaths: [join(kit, "node_modules")],
        external,
        define,
        logLevel: "silent",
      });
      return (result.outputFiles[0]?.contents.length ?? 0) / 1024;
    };
    const fromSource = async (imports: string) => {
      const result = await build({
        stdin: { contents: imports, resolveDir: APP, loader: "ts" },
        bundle: true,
        write: false,
        format: "esm",
        minify: true,
        tsconfig: join(APP, "tsconfig.json"),
        jsx: "automatic",
        external,
        define,
        logLevel: "silent",
      });
      return (result.outputFiles[0]?.contents.length ?? 0) / 1024;
    };
    const page = (names: string, from: string) =>
      `import { ${names} } from "${from}";\nconsole.log(${names});\n`;

    const button = await fromKit(page("Button", "@openbot/ui"));
    const dialog = await fromKit(page("Dialog, DialogContent", "@openbot/ui"));
    const everything = await fromKit(
      'import * as ui from "@openbot/ui";\nconsole.log(ui);\n',
    );

    // Budgets, with room above what each costs today.
    expect(button).toBeLessThan(45);
    expect(dialog).toBeLessThan(120);
    // Button is a small part of the whole, and Dialog stays in proportion.
    expect(button / everything).toBeLessThan(0.15);
    expect(dialog / everything).toBeLessThan(0.35);
    // And within 2 KB of the same primitive bundled from the app's own source.
    const buttonFromSource = await fromSource(
      page("Button", "@/components/ui/button"),
    );
    const dialogFromSource = await fromSource(
      page("Dialog, DialogContent", "@/components/ui/dialog"),
    );
    expect(button - buttonFromSource).toBeLessThan(2);
    expect(dialog - dialogFromSource).toBeLessThan(2);
  });
});

/*
 * A page built from the kit, drawn in a real Chromium beside the same primitives under the app's
 * own stylesheet. Same script, two stylesheets: the kit's (compiled from the kit alone) and the
 * app's (app/src/styles.css). The Button and Card must come out the same in both.
 */
describe.if(browserAsked)("a page built from the kit, in a browser", () => {
  let browser: Browser;
  let script: string;

  /** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
  async function appStylesheet(classes: string[]) {
    const entry = join(APP, "src", "styles.css");
    const compiler = await compile(readFileSync(entry, "utf8"), {
      base: dirname(entry),
      loadStylesheet: async (id, base) => {
        let path: string;
        if (id === "tailwindcss")
          path = join(APP, "node_modules/tailwindcss/index.css");
        else if (id.startsWith(".")) path = join(base, id);
        else {
          const [scope, name, ...rest] = id.split("/");
          const pkgName = scope?.startsWith("@") ? `${scope}/${name}` : scope;
          const sub = scope?.startsWith("@") ? rest : [name, ...rest];
          const dir = dirname(Bun.resolveSync(`${pkgName}/package.json`, APP));
          const pkg = JSON.parse(
            readFileSync(join(dir, "package.json"), "utf8"),
          );
          const key = sub.filter(Boolean).length ? `./${sub.join("/")}` : ".";
          const exported = pkg.exports?.[key];
          const file =
            typeof exported === "string"
              ? exported
              : (exported?.style ??
                exported?.default ??
                pkg.style ??
                pkg.main ??
                "index.css");
          path = join(dir, file);
        }
        return {
          path,
          base: dirname(path),
          content: readFileSync(path, "utf8"),
        };
      },
    });
    return compiler.build(classes);
  }

  /** The default artifact design's custom properties, light on `:root` and dark on `.dark`. */
  function defaultDesignOverTokens() {
    const block = (selector: string, mode: "light" | "dark") =>
      `${selector}{${Object.entries(resolveThemeVariables(DEFAULT_THEME, mode))
        .map(([name, value]) => `${name}:${value};`)
        .join("")}}`;
    return block(":root", "light") + block(".dark", "dark");
  }

  async function draw(css: string, theme: "light" | "dark"): Promise<Page> {
    const page = await browser.newPage({
      viewport: { width: 420, height: 320 },
    });
    page.on("pageerror", (error) => console.error(error));
    await page.setContent(
      `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: script });
    await page.getByRole("button", { name: "Approve" }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    return page;
  }

  function looks(page: Page) {
    return page.evaluate(() => {
      const pick = (element: Element | null) => {
        if (!element) return null;
        const style = getComputedStyle(element);
        return {
          background: style.backgroundColor,
          color: style.color,
          radius: style.borderRadius,
          height: style.height,
          padding: style.padding,
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          fontFamily: style.fontFamily,
          border: style.borderColor,
          shadow: style.boxShadow,
        };
      };
      return {
        button: pick(document.querySelector("button")),
        card: pick(document.querySelector('[data-slot="card"]')),
        title: pick(document.querySelector('[data-slot="card-title"]')),
        icon: pick(document.querySelector("svg")),
        faceLoaded: document.fonts.check('13px "Figtree Variable"'),
      };
    });
  }

  beforeAll(async () => {
    script = (await bundlePage(PAGE, { minify: true })).code;
    const { chromium } = await import("playwright-core");
    browser = await chromium.launch({ channel: "chromium" });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  }, BROWSER_TEARDOWN_MS);

  test.each(["light", "dark"] as const)(
    "%s: the Button and Card look as they do in the app",
    async (theme) => {
      // A first pass with no stylesheet, to know which classes the page uses.
      const bare = await draw("", theme);
      const classes = await bare.evaluate(() => [
        ...new Set(
          [...document.querySelectorAll("[class]")].flatMap((element) => [
            ...element.classList,
          ]),
        ),
      ]);
      await bare.close();

      const fromKit = await draw(await kitStylesheet(classes), theme);
      // A page is drawn in the default artifact design ("Ink and blue"), as an unthemed deck or
      // document is in the app: the app's primitives, with the default's colours over the tokens.
      const fromApp = await draw(
        (await appStylesheet(classes)) + defaultDesignOverTokens(),
        theme,
      );
      try {
        const { faceLoaded, ...kitLooks } = await looks(fromKit);
        // The app's page here loads Figtree from files a bare page can't reach, so only the kit's
        // (inlined) face is checked for loading; the faces named are compared below.
        const { faceLoaded: _, ...appLooks } = await looks(fromApp);
        expect(faceLoaded).toBe(true);
        expect(kitLooks.button?.fontFamily).toContain("Figtree Variable");
        expect(kitLooks).toEqual(appLooks);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await fromKit.screenshot({
            path: join(shots, `kit-page-${theme}.png`),
          });
          await fromApp.screenshot({
            path: join(shots, `app-page-${theme}.png`),
          });
        }
      } finally {
        await fromKit.close();
        await fromApp.close();
      }
    },
    60_000,
  );

  // A Bot that names the font writes "Figtree", not the app's "Figtree Variable". The text must
  // draw in Figtree either way, never in a fallback system face.
  test("a page that names Figtree draws in Figtree", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 300 },
    });
    try {
      const sample = "Quarterly plan, ready for review: 1,234 items";
      await page.setContent(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${await kitStylesheet([])}</style></head><body>` +
          `<span id="named" style="font: 400 32px Figtree, monospace">${sample}</span><br>` +
          `<span id="app" style="font: 400 32px 'Figtree Variable', monospace">${sample}</span><br>` +
          `<span id="fallback" style="font: 400 32px monospace">${sample}</span>` +
          "</body></html>",
      );
      const result = await page.evaluate(async () => {
        const named = await document.fonts.load("400 32px Figtree");
        await document.fonts.ready;
        const width = (id: string) =>
          document.getElementById(id)?.getBoundingClientRect().width ?? 0;
        return {
          facesNamedFigtree: named.length,
          named: width("named"),
          app: width("app"),
          fallback: width("fallback"),
        };
      });
      expect(result.facesNamedFigtree).toBeGreaterThan(0);
      expect(result.named).toBeCloseTo(result.app, 1);
      expect(Math.abs(result.named - result.fallback)).toBeGreaterThan(20);
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: join(shots, "kit-page-figtree.png") });
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  // Dialog runs on Base UI's store, which reads use-sync-external-store: the kit's ES module of it.
  test("a Dialog from the kit opens and closes", async () => {
    const dialogScript = (
      await bundlePage(
        `
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@openbot/ui";
import { createRoot } from "react-dom/client";

createRoot(document.getElementById("root")!).render(
  <Dialog>
    <DialogTrigger render={<Button variant="outline" />}>Details</DialogTrigger>
    <DialogContent>
      <DialogTitle>Plan details</DialogTitle>
      <DialogDescription>Three steps, due Friday.</DialogDescription>
    </DialogContent>
  </Dialog>,
);
`,
        { minify: true },
      )
    ).code;
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.setContent(
        '<!doctype html><html lang="en"><body><div id="root"></div></body></html>',
      );
      await page.addScriptTag({ content: dialogScript });
      await page.getByRole("button", { name: "Details" }).click();
      const dialog = page.getByRole("dialog", { name: "Plan details" });
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});
