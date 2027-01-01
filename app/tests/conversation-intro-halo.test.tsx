import { afterAll, describe, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Browser, Page } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "tailwindcss";
import { BotOrb } from "../src/components/agents/bot-orb";
import { ConversationIntro } from "../src/components/channels/conversation-intro";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "../src/components/ui/message-scroller";
import { deploymentKeys } from "../src/lib/deployment/queries";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { setDefaultTimeout, test } from "./renderer-crash";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * The Bot's orb at the top of a conversation looks the same on the dark page as on the light one.
 *
 * Reported on 1.0.1 in the dark theme: the orb had a thin light ring around it, its halo was cut
 * flat with a hard edge, and a block of pixels sat around it, where the light theme looked fine.
 * The ring was the avatar's outline, left floating off a disc that idles at 94% of its box. The
 * hard edge was the transcript's scroller: in the desktop's default window the column gives the orb
 * a 16px gutter, and the halo reaches 40px. The pixels were the halo's pattern, which stood out far
 * more on the dark page, and showed through the disc where its mesh is clear. The orb is drawn in
 * SVG now, with its edge in the drawing and an opaque ground under its mesh; these hold it there.
 * The intro's orb is at rest, but the same orb breathes while its Bot works, so the last test holds
 * a working orb inside its own box too.
 *
 * Rendered in a real Chromium, because what is cut and what is drawn is the browser's to decide. The
 * markup is the real intro inside the transcript's scroller, column and all, as ChatTranscript lays
 * it out, and the stylesheet is Tailwind's build of the app's own stylesheet for those classes.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/conversation-intro-halo.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const APP = join(import.meta.dir, "..");

/** ChatTranscript's column: centred, 768px at most, with a 16px gutter. */
const COLUMN = "mx-auto w-full max-w-3xl px-4";

const bot = {
  id: "general-assistant",
  name: "General Assistant",
  title: "Everyday Work",
  roleDescription: "Help with everyday work.",
  avatarSeed: "general-assistant",
  visibility: "private" as const,
};

function markup(): string {
  const client = new QueryClient();
  client.setQueryData(deploymentKeys.capabilities(), { edition: "personal" });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <div className="flex h-svh bg-background">
        <MessageScrollerProvider>
          <MessageScroller className="@container">
            <MessageScrollerViewport>
              <MessageScrollerContent className={`py-6 ${COLUMN}`}>
                <ConversationIntro agent={bot} />
                <p>Hello there.</p>
              </MessageScrollerContent>
            </MessageScrollerViewport>
          </MessageScroller>
        </MessageScrollerProvider>
      </div>
    </QueryClientProvider>,
  );
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for the intro's classes, as the app's build does. */
async function stylesheet(page: string): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  const classes = [...page.matchAll(/class="([^"]*)"/g)].flatMap((match) =>
    (match[1] ?? "").split(/\s+/).filter(Boolean),
  );
  return compiler.build(classes);
}

/**
 * The page, its stylesheet and the browser, ready before any test starts. This waits for Tailwind
 * to build the stylesheet and for Chromium to say it has started (Playwright's own launch timeout
 * bounds that), not on a hook's clock: a `beforeAll` gets 5 s, and on a cold runner the two can
 * take longer.
 */
async function ready(): Promise<{
  page: string;
  css: string;
  browser: Browser;
}> {
  const page = markup();
  const css = await stylesheet(page);
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  const browser = await chromium.launch({ channel: "chromium" });
  return { page, css, browser };
}

let browser: Browser;
let page: string;
let css: string;
if (asked) ({ page, css, browser } = await ready());

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

type Theme = "light" | "dark";

/** The conversation in a pane this wide, in this theme. */
async function open(width: number, theme: Theme): Promise<Page> {
  const tab = await browser.newPage({
    viewport: { width, height: 600 },
    reducedMotion: "reduce",
  });
  await tab.setContent(
    `<!doctype html><html class="${theme}"><head><style>${css}</style></head><body>${page}</body></html>`,
  );
  return tab;
}

type Box = { top: number; right: number; bottom: number; left: number };

/**
 * Where the halo paints, and where it can be seen. The halo is the pattern's box (its mask is gone
 * by the box's edge) and the orb, which draws nothing past its own box. It can be seen inside the
 * window and inside every ancestor that clips what overflows it.
 */
async function halo(tab: Page) {
  return tab.evaluate(() => {
    const box = (element: Element) => {
      const { top, right, bottom, left } = element.getBoundingClientRect();
      return { top, right, bottom, left };
    };
    const pattern = document.querySelector(".orb-pattern");
    const orb = document.querySelector(".bot-orb");
    if (!pattern || !orb) throw new Error("No orb in the intro");
    const painted = [box(pattern), box(orb)].reduce((all, one) => ({
      top: Math.min(all.top, one.top),
      right: Math.max(all.right, one.right),
      bottom: Math.max(all.bottom, one.bottom),
      left: Math.min(all.left, one.left),
    }));
    const visible = {
      top: 0,
      right: window.innerWidth,
      bottom: window.innerHeight,
      left: 0,
    };
    for (let at = pattern.parentElement; at; at = at.parentElement) {
      if (at === document.body) break;
      const { overflowX, overflowY, contain } = getComputedStyle(at);
      const paints = /paint|content|strict/.test(contain);
      const edge = box(at);
      if (paints || overflowY !== "visible") {
        visible.top = Math.max(visible.top, edge.top);
        visible.bottom = Math.min(visible.bottom, edge.bottom);
      }
      if (paints || overflowX !== "visible") {
        visible.left = Math.max(visible.left, edge.left);
        visible.right = Math.min(visible.right, edge.right);
      }
    }
    return { painted, visible };
  });
}

const inside = (painted: Box, visible: Box) => ({
  top: painted.top >= visible.top,
  right: painted.right <= visible.right,
  bottom: painted.bottom <= visible.bottom,
  left: painted.left >= visible.left,
});
const whole = { top: true, right: true, bottom: true, left: true };

/** How the orb is drawn: its outline, the disc's ground, and the halo's pattern against the page. */
async function drawn(tab: Page) {
  return tab.evaluate(() => {
    const wrapper = document.querySelector(".bot-orb");
    const ground = wrapper?.querySelector(".bot-orb-ground");
    const pattern = document.querySelector(".orb-pattern");
    if (!wrapper || !ground || !pattern) throw new Error("No orb in the intro");
    // Resolved to rgb by drawing each color on a canvas, so oklch and rgb compare alike.
    const canvas = document.createElement("canvas").getContext("2d");
    const rgb = (color: string) => {
      if (!canvas) throw new Error("No canvas");
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data];
    };
    // Perceived lightness: the cube root of luminance, as OKLab's L is.
    const lightness = (color: string) => {
      const [r, g, b] = rgb(color).map((channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return Math.cbrt(0.2126 * r + 0.7152 * g + 0.0722 * b);
    };
    const page = getComputedStyle(
      document.body.firstElementChild as Element,
    ).backgroundColor;
    const shown = getComputedStyle(pattern);
    // Every shadow on the wrapper, less the transparent ones Tailwind keeps in its stack.
    const outlines = getComputedStyle(wrapper)
      .boxShadow.split(/,(?![^(]*\))/)
      .map((shadow) => shadow.trim())
      .filter((shadow) => {
        const color = /^(\w+\([^)]*\)|#\w+|\w+)/.exec(shadow)?.[1];
        return shadow !== "none" && color !== undefined && rgb(color)[3] > 0;
      });
    return {
      outlines,
      // The ground is the sweep's gradient: its first color, where the orb begins.
      ground: rgb(
        (() => {
          const fill = getComputedStyle(ground).fill;
          const id = /url\("?#([^")]+)"?\)/.exec(fill)?.[1];
          const stop = id
            ? document.getElementById(id)?.querySelector("stop")
            : null;
          return stop ? getComputedStyle(stop).stopColor : fill;
        })(),
      ),
      halo:
        Number(shown.opacity) *
        Math.abs(lightness(shown.backgroundColor) - lightness(page)),
    };
  });
}

const panes = [
  { name: "the desktop's default window", width: 650 },
  { name: "the narrowest window", width: 370 },
  { name: "a wide window", width: 1100 },
];

describe.skipIf(!asked)("the Bot's orb at the top of a conversation", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const pane of panes) {
      test(`${theme}, in ${pane.name} (${pane.width}px): the halo is drawn whole`, async () => {
        const tab = await open(pane.width, theme);
        try {
          const { painted, visible } = await halo(tab);
          expect(inside(painted, visible)).toEqual(whole);
        } finally {
          await tab.close();
        }
      });
    }
  }

  test("has no outline in either theme", async () => {
    for (const theme of ["light", "dark"] as const) {
      const tab = await open(650, theme);
      try {
        expect({ theme, outlines: (await drawn(tab)).outlines }).toEqual({
          theme,
          outlines: [],
        });
      } finally {
        await tab.close();
      }
    }
  });

  test("the disc stands on the same opaque ground in both themes", async () => {
    const grounds: number[][] = [];
    for (const theme of ["light", "dark"] as const) {
      const tab = await open(650, theme);
      try {
        grounds.push((await drawn(tab)).ground);
      } finally {
        await tab.close();
      }
    }
    expect(grounds[0][3]).toBe(255);
    expect(grounds[1]).toEqual(grounds[0]);
  });

  test("the halo's pattern stands out no more on the dark page than on the light one", async () => {
    const strength: Record<Theme, number> = { light: 0, dark: 0 };
    for (const theme of ["light", "dark"] as const) {
      const tab = await open(650, theme);
      try {
        strength[theme] = (await drawn(tab)).halo;
      } finally {
        await tab.close();
      }
    }
    expect(strength.light).toBeGreaterThan(0);
    // Within the rounding of 8-bit color; before the fix the dark one was 1.6 times as strong.
    expect(strength.dark).toBeLessThanOrEqual(strength.light * 1.05);
  });

  /*
   * A working orb breathes. Breathing outward, a 96px orb reached about 1.7px
   * past its box, where a sticky header or a scroller's edge cuts it as it cut the old orb's glow.
   * Its classes are the intro's orb's, so the intro's stylesheet draws it.
   */
  test("a working Bot's orb breathes inside its own box, and draws nothing past it", async () => {
    const tab = await browser.newPage({
      viewport: { width: 300, height: 300 },
      reducedMotion: "no-preference",
    });
    try {
      const orb = renderToStaticMarkup(
        <BotOrb
          finish={null}
          name="General Assistant"
          seed="general-assistant"
          size={96}
          state="working"
        />,
      );
      await tab.setContent(
        `<!doctype html><html class="light"><head><style>${css}</style></head><body style="margin:0;padding:48px">${orb}</body></html>`,
      );
      const measured = await tab.evaluate(() => {
        const orb = document.querySelector<HTMLElement>(".bot-orb");
        const art = orb?.querySelector("svg");
        if (!orb || !art) throw new Error("No orb");
        const animations = document.getAnimations();
        const at = (ms: number) => {
          for (const animation of animations) {
            animation.pause();
            animation.currentTime = ms;
          }
          return orb.getBoundingClientRect();
        };
        const rest = at(0);
        let past = 0;
        // A whole breath, 5.5s, a frame every 100ms.
        for (let ms = 0; ms <= 5500; ms += 100) {
          const box = at(ms);
          past = Math.max(
            past,
            rest.left - box.left,
            rest.top - box.top,
            box.right - rest.right,
            box.bottom - rest.bottom,
          );
        }
        return {
          animations: animations.length,
          past,
          clips: getComputedStyle(art).overflow,
        };
      });
      // Breathing, and nothing else: the drawing inside it stays still.
      expect(measured.animations).toBe(1);
      expect(measured.past).toBeLessThanOrEqual(0);
      expect(["hidden", "clip"]).toContain(measured.clips);
    } finally {
      await tab.close();
    }
  });
});
