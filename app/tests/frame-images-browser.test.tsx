import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Frame, Page } from "playwright-core";
import { waitUntil } from "../../tests/support/wait-until";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { engines, style, THEMES } from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * An interface a Bot generates loads no picture from another host in its frame.
 *
 * web-images-browser.test.tsx holds every picture in a reply, an artifact and the interface
 * components a Bot draws until Show image. An interface a Bot writes as HTML (`generateSandboxedUi`,
 * or a component published in the Playground) is drawn by CopilotKit in a sandboxed frame, and a
 * picture in it loaded with no click. Claude's artifacts load no picture from another host at all
 * (code.claude.com/docs/en/artifacts, "Page constraints"); now neither does this frame
 * (lib/copilot/sandboxed-frame.tsx).
 *
 * Here, in Chromium and WebKit, light and dark: a whole interface in the real transcript, drawn by
 * the activity renderer the provider registers, and one still being written, each naming pictures
 * and media on another host every way its markup, its CSS and its script allow
 * (frame-images-browser.fixture.tsx). That host is a real server this test runs, and it records
 * every request that reaches it: not one asks for a picture or media; the stylesheet and script it
 * serves as a CDN are asked for, and run, since the policy is on pictures and media only; and
 * OpenBot's own pictures load.
 *
 * A real server, not a route: Chromium runs a sandboxed frame in a process of its own, whose
 * requests a Playwright route didn't see, and a request the frame's policy refuses is still
 * reported as a "request" (DevTools lists it as blocked), though it never leaves the browser. What
 * reaches the server is what left.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/frame-images-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir>, both frames are saved in each engine and theme.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const PICTURE = readFileSync(
  join(import.meta.dir, "..", "public", "apple-touch-icon.png"),
);

/** OpenBot's own pictures in the frames, each of which loads with no click. */
const OWN = [
  "/own/frame.png",
  "/own/frame-absolute.png",
  "/own/preview.png",
  "/own/preview-absolute.png",
];

const browsers: [string, Browser][] = [];
let script: string;

/*
 * One real server, under two names: OpenBot at 127.0.0.1, and another host at localhost (another
 * origin, though the same machine, so the browser's rules for reaching a local network apply to
 * neither). It records every path each is asked for.
 */
/** Every path asked of OpenBot, in the order asked. */
const ours: string[] = [];
/** Every path asked of the other host, in the order asked. */
const reached: string[] = [];
let theme: (typeof THEMES)[number] = "light";
const server = asked
  ? Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        const path = url.pathname;
        if (url.hostname === "127.0.0.1") {
          ours.push(path);
          if (path === "/screens.js")
            return new Response(script, {
              headers: { "content-type": "text/javascript" },
            });
          if (path.startsWith("/own/"))
            return new Response(PICTURE, {
              headers: { "content-type": "image/png" },
            });
          if (path === "/")
            return new Response(
              `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"></head><body class="bg-background"><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
              { headers: { "content-type": "text/html" } },
            );
          return new Response(null, { status: 404 });
        }
        reached.push(path);
        const open = { "access-control-allow-origin": "*" };
        if (path === "/cdn/lib.js")
          return new Response("window.cdnLoaded = true;", {
            headers: { ...open, "content-type": "text/javascript" },
          });
        if (path === "/cdn/frame.css")
          return new Response("h2 { letter-spacing: 0.01em; }", {
            headers: { ...open, "content-type": "text/css" },
          });
        if (path.endsWith(".png"))
          return new Response(PICTURE, {
            headers: { ...open, "content-type": "image/png" },
          });
        return new Response(null, { status: 204, headers: open });
      },
    })
  : undefined;
const ORIGIN = `http://127.0.0.1:${server?.port}`;
const ELSEWHERE = `http://localhost:${server?.port}`;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("frame-images-browser.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

type Opened = { page: Page; errors: string[] };

/** The frame whose body holds `text`, once it has drawn. */
async function frameWith(page: Page, text: string): Promise<Frame> {
  let found: Frame | undefined;
  await waitUntil(
    async () => {
      for (const frame of page.frames()) {
        if (frame === page.mainFrame()) continue;
        const has = await frame
          .evaluate(
            (wanted) => document.body?.textContent?.includes(wanted) ?? false,
            text,
          )
          .catch(() => false);
        if (has) {
          found = frame;
          return true;
        }
      }
      return false;
    },
    () => `a frame showing "${text}"`,
  );
  return found as Frame;
}

async function open(
  engine: string,
  scheme: (typeof THEMES)[number],
): Promise<Opened> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  theme = scheme;
  ours.length = 0;
  reached.length = 0;
  const page = await browser.newPage({
    viewport: { width: 900, height: 3000 },
    colorScheme: scheme,
    reducedMotion: "reduce",
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${ORIGIN}/?elsewhere=${encodeURIComponent(ELSEWHERE)}`);
  await page.getByRole("heading", { name: "Frame pictures" }).waitFor();
  await style(page);
  return { page, errors };
}

async function shoot(page: Page, section: string, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await still(page);
  await page
    .getByRole("region", { name: section, exact: true })
    .screenshot({ path: join(shots, `${name}.png`) });
}

describe.skipIf(!asked)(
  "an interface a Bot generates loads no picture from another host",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        test(`the whole interface and the one being written ask nothing of another host, ours and the CDN's load, in ${engine}, ${theme}`, async () => {
          const { page, errors } = await open(engine, theme);
          try {
            const whole = await frameWith(page, "Quarterly numbers (frame)");
            await frameWith(page, "Being written");
            // The interface's own script ran, and the CDN's.
            let ran = "";
            await waitUntil(
              async () => {
                ran = await whole.evaluate(
                  () =>
                    `${document.documentElement.getAttribute("data-ran")} ${(window as { cdnLoaded?: boolean }).cdnLoaded}`,
                );
                return ran === "true true";
              },
              () =>
                `the interface's script and the CDN's to run (script, CDN: ${ran}; asked: ${reached.join(", ")})`,
            );
            await waitUntil(
              () => OWN.every((path) => ours.includes(path)),
              () => `OpenBot's own pictures to load (${ours.join(", ")})`,
            );
            await still(page);
            await shoot(
              page,
              "Generated interface",
              `frame-images-whole-${engine}-${theme}`,
            );
            await shoot(
              page,
              "Interface being written",
              `frame-images-written-${engine}-${theme}`,
            );

            expect(reached.filter((path) => !path.startsWith("/cdn/"))).toEqual(
              [],
            );
            expect(reached).toContain("/cdn/lib.js");
            expect(reached).toContain("/cdn/frame.css");
            const drawn = await whole.evaluate(() =>
              ["frame own", "frame own absolute", "frame data"].map(
                (alt) =>
                  (document.querySelector<HTMLImageElement>(`img[alt="${alt}"]`)
                    ?.naturalWidth ?? 0) > 0,
              ),
            );
            expect(drawn).toEqual([true, true, true]);
            expect(errors).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);
  },
);
