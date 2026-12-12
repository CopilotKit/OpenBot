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
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "bun";
import type { Browser } from "playwright-core";
import {
  getGetArtifactResponseMock,
  getGetArtifactVersionResponseMock,
} from "@/lib/api/generated/artifacts/artifacts.msw";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * THE BUILT APP LOADS WITH NO TRUSTED TYPES VIOLATION, AND DRAWS MERMAID UNDER THEM.
 *
 * app/tests/trusted-types.test.ts holds every surface to Trusted Types in a bundle of its own. This
 * holds the app as `vite build` ships it, because how the build splits and orders its chunks is what
 * decides what runs first. It once ran the chunk both pages share before src/lib/trusted-types.ts:
 * the shared chunk's Zod schemas asked to compile code before Zod's `jitless` or the policies existed,
 * and AG-UI's own copy of Zod asked too, so every page load put Trusted Types refusals in the console,
 * under a chunk the build happened to name after Mermaid. Here:
 *
 *   - the built entry imports the Trusted Types chunk first, and that chunk imports nothing;
 *   - the sign-in page loads with no violation and no refusal;
 *   - the artifacts host's page draws a Mermaid flowchart and a sequence diagram as SVG, light and
 *     dark, with no violation and nothing of their markup taken out.
 *
 * In a real Chromium with the built `index.html` and its Trusted Types `<meta>`, served over HTTP:
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/trusted-types-build.test.ts
 *
 * It runs `vite build` first (about a minute); OPENBOT_APP_DIST=<dir> uses a build already made.
 * With OPENBOT_APP_SHOTS=<dir> each diagram is saved as tt-build-<diagram>-<theme>.png.
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;
const APP = join(import.meta.dir, "..");
const ORGANIZATION = "/api/v2/organizations/default";

const DIAGRAMS = {
  flowchart: {
    id: "TtFlowchart0000000001",
    title: "Lead routing",
    source:
      "flowchart LR\n  A[New lead] --> B{Qualified?}\n  B -->|Yes| C[First call]\n  B -->|No| D[Nurture]",
    shows: "First call",
  },
  sequence: {
    id: "TtSequence00000000002",
    title: "Drafting the plan",
    source:
      "sequenceDiagram\n  participant Dana\n  participant Bot\n  Dana->>Bot: Draft the launch plan\n  Bot-->>Dana: Here is version 1",
    shows: "Draft the launch plan",
  },
} as const;
type Diagram = keyof typeof DIAGRAMS;

let dist: string;
let made: string | undefined;
let browser: Browser;
let server: Server<undefined>;

beforeAll(async () => {
  if (!asked) return;
  dist = process.env.OPENBOT_APP_DIST ?? "";
  if (!dist) {
    made = mkdtempSync(join(tmpdir(), "openbot-tt-build-"));
    dist = made;
    const build = Bun.spawn(
      [
        "bun",
        "--bun",
        "node_modules/vite/bin/vite.js",
        "build",
        "--outDir",
        dist,
        "--emptyOutDir",
        "--logLevel",
        "error",
      ],
      { cwd: APP, stdout: "inherit", stderr: "inherit" },
    );
    if ((await build.exited) !== 0) throw new Error("vite build failed");
  }
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
  const playwright = await import("playwright-core");
  browser = await playwright.chromium.launch({ channel: "chromium" });
}, 600_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  if (made) rmSync(made, { recursive: true, force: true });
}, BROWSER_TEARDOWN_MS);

const UNAUTHENTICATED = {
  type: "https://open.bot/errors/auth-unauthenticated",
  title: "Authentication is required.",
  status: 401,
  detail: "Authentication required.",
  code: "AUTH_UNAUTHENTICATED",
};

function problem(status: number, body: unknown) {
  return Response.json(body, {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

/** One diagram artifact's record and its one version, as the API answers them. */
function diagramAnswer(path: string): Response | null {
  for (const diagram of Object.values(DIAGRAMS)) {
    const base = `${ORGANIZATION}/artifacts/${diagram.id}`;
    if (path === base) {
      const { artifact } = getGetArtifactResponseMock();
      return Response.json({
        artifact: {
          ...artifact,
          id: diagram.id,
          title: diagram.title,
          kind: "diagram",
          visibility: "public",
          currentVersion: 1,
          canEdit: false,
          canDelete: false,
          canShare: false,
        },
      });
    }
    if (path === `${base}/versions/1` || path === `${base}/content`) {
      const content = getGetArtifactVersionResponseMock();
      return Response.json({
        ...content,
        artifactId: diagram.id,
        kind: "diagram",
        version: { ...content.version, number: 1 },
        content: { format: "mermaid", source: diagram.source },
      });
    }
  }
  return null;
}

/** The built app, its API answered as somebody signed out would be answered. */
function answer(request: Request): Response {
  const path = new URL(request.url).pathname;
  if (path.startsWith("/api/")) {
    const diagram = diagramAnswer(path);
    if (diagram) return diagram;
    return problem(401, UNAUTHENTICATED);
  }
  const file = join(dist, path);
  if (path !== "/" && !path.endsWith("/") && existsSync(file))
    return new Response(Bun.file(file));
  let html = readFileSync(join(dist, "index.html"), "utf8");
  // The artifacts host answers an artifact's address with this same page and its mark.
  const diagram = Object.values(DIAGRAMS).find((one) => path === `/${one.id}`);
  if (diagram)
    html = html.replace(
      "</head>",
      '<meta name="openbot:surface" content="artifact-viewer" data-organization="default"></head>',
    );
  return new Response(html, { headers: { "content-type": "text/html" } });
}

type Opened = {
  page: import("playwright-core").Page;
  problems: string[];
};

/** A page of the built app, with every Trusted Types violation and refusal it met. */
async function open(path: string, theme: "light" | "dark"): Promise<Opened> {
  const context = await browser.newContext({
    viewport: { width: 1100, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const problems: string[] = [];
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) =>
      console.error(
        `TT-VIOLATION ${event.violatedDirective} ${event.sourceFile} ${event.sample}`.slice(
          0,
          300,
        ),
      ),
    );
  });
  page.on("console", (message) => {
    const text = message.text();
    if (
      text.startsWith("TT-VIOLATION") ||
      text.includes("Trusted") ||
      text.includes("OpenBot's Trusted Types policy refused")
    )
      problems.push(text);
  });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  await page.goto(`http://127.0.0.1:${server.port}${path}`);
  return { page, problems };
}

describe.skipIf(!asked)("the built app under Trusted Types", () => {
  test("the entry imports the Trusted Types chunk first, and that chunk imports nothing", () => {
    const html = readFileSync(join(dist, "index.html"), "utf8");
    const entry = /<script type="module"[^>]*src="\/assets\/([^"]+)"/.exec(
      html,
    )?.[1];
    expect(entry).toBeDefined();
    const code = readFileSync(join(dist, "assets", entry ?? ""), "utf8");
    // Static imports only: `import ... from "./x.js"` and `import "./x.js"`.
    const imports = [
      ...code.matchAll(/(?:\bfrom|\bimport)\s*"\.\/([^"]+\.js)"/g),
    ].map((match) => match[1] ?? "");
    const importsOf = (file: string) => [
      ...readFileSync(join(dist, "assets", file), "utf8").matchAll(
        /(?:\bfrom|\bimport)\s*"\.\//g,
      ),
    ];
    // Rolldown's runtime may come first: a chunk of its own, of helpers that import nothing and
    // run none of the app's code.
    if (/^rolldown-runtime-[\w-]+\.js$/.test(imports[0] ?? "")) {
      expect(importsOf(imports[0] ?? "")).toEqual([]);
      imports.shift();
    }
    expect(imports[0]).toMatch(/^trusted-types-[\w-]+\.js$/);
    const policies = readFileSync(
      join(dist, "assets", imports[0] ?? ""),
      "utf8",
    );
    expect(policies).toMatch(/createPolicy\(["'`]openbot["'`]/);
    expect(importsOf(imports[0] ?? "")).toEqual([]);
  });

  test("the app and chat pages load without an icon set or charts loaded only later", () => {
    const assets = join(dist, "assets");
    const importsOf = (file: string) =>
      [
        ...readFileSync(join(assets, file), "utf8").matchAll(
          /(?:\bfrom|\bimport)\s*"\.\/([^"]+\.js)"/g,
        ),
      ].map((match) => match[1] ?? "");
    const loads = (file: string, into = new Set<string>()) => {
      if (into.has(file)) return into;
      into.add(file);
      for (const next of importsOf(file)) loads(next, into);
      return into;
    };
    const html = readFileSync(join(dist, "index.html"), "utf8");
    const entry =
      /<script type="module"[^>]*src="\/assets\/([^"]+)"/.exec(html)?.[1] ?? "";
    const start = loads(entry);
    // Rollup started the app with 8; Rolldown, left to itself with a chunk named, with 210.
    expect(start.size).toBeLessThanOrEqual(10);
    // Every one of them is a script the page asks for up front.
    expect(html.match(/rel="modulepreload"/g)?.length ?? 0).toBeLessThan(10);
    // CopilotKit loads all of lucide-react later, to draw an icon by name; none of the start needs
    // the first icon of the set.
    const holdingTheSet = [...start].filter((file) =>
      /[`"']a-arrow-down[`"']/.test(readFileSync(join(assets, file), "utf8")),
    );
    expect(holdingTheSet).toEqual([]);
    // CopilotKit and the A2UI chart load all of Recharts when a chart is drawn; the chat page, which
    // imports a few charts by name, loads none of the rest (Treemap is one only the whole set has).
    const chat = readdirSync(assets).find((file) =>
      /^route-chat-core-[\w-]+\.js$/.test(file),
    );
    expect(chat).toBeDefined();
    const withEveryChart = [...loads(chat ?? "", new Set(start))].filter(
      (file) =>
        /[`"']Treemap[`"']/.test(readFileSync(join(assets, file), "utf8")),
    );
    expect(withEveryChart).toEqual([]);
  });

  test("the sign-in page loads with no Trusted Types violation", async () => {
    const { page, problems } = await open("/", "light");
    try {
      // clock: a look for something that may not come, so it stops looking after this long.
      await page
        .getByRole("button", { name: /Continue with|Sign in/ })
        .first()
        .waitFor({ timeout: 10_000 })
        .catch(() => {});
      // Every chunk the page loads has run by now.
      await page.waitForLoadState("networkidle");
      expect(problems).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  for (const theme of ["light", "dark"] as const)
    for (const name of Object.keys(DIAGRAMS) as Diagram[])
      test(`a Mermaid ${name} is drawn as SVG on the artifacts host with no violation, ${theme}`, async () => {
        const diagram = DIAGRAMS[name];
        const { page, problems } = await open(`/${diagram.id}`, theme);
        try {
          await page
            .locator("[data-slot=artifact-diagram][data-state=drawn] svg")
            .filter({ hasText: diagram.shows })
            .first()
            .waitFor({ timeout: 30_000 });
          await page.waitForLoadState("networkidle");
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, `tt-build-${name}-${theme}.png`),
            });
          }
          expect(problems).toEqual([]);
        } finally {
          await page.context().close();
        }
      }, 90_000);
});
