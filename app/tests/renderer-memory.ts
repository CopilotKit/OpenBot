import { requireBrowserGuest } from "../../scripts/local-browser/policy";
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import type { Browser, BrowserServer, Page } from "playwright-core";

/**
 * A PAGE'S RENDERER MEMORY, READ FROM THE OPERATING SYSTEM, IN A BROWSER OF ITS OWN.
 *
 * Every real-browser test that bounds what a page's renderer takes reads it here, and nowhere else
 * (renderer-memory-guard.test.ts fails CI on a test that reads it on its own).
 *
 * WHY A BROWSER OF ITS OWN: the operating system says what each process holds, not which page a
 * process draws. A browser shared by tests that run side by side (`describe.concurrent`) holds
 * one renderer for each of their pages, and its largest is whichever page is largest at that
 * moment, not the one under test. On 11 December long-turn-reopen.test.tsx's groups were made to
 * run side by side (#3587), and from then on each of its three measured pages was measured at the
 * largest of the three: on CI's WebKit all three reported the same 2,080 MiB, and the cold opening,
 * which peaks at 1.5 to 1.9 GiB measured alone, failed its 2 GiB bound. Chromium's own memory benchmarks
 * measure the same way this does, a dump per process, a renderer's found by its process id
 * (https://chromium.googlesource.com/chromium/src/+/main/docs/memory-infra/memory_benchmarks.md);
 * a page in a browser of its own is how a test outside Chromium knows which process is its page's.
 *
 * WHY THE LARGEST RENDERER UNDER IT, NOT THE SUM: the page's renderer is the one process a browser
 * ends when it has taken too much, and a reload can start the page in a new one while the one it
 * leaves lingers beside it, as does Chromium's spare renderer. Every one of them is this page's.
 *
 * WHY RESIDENT MEMORY, NOT THE JAVASCRIPT HEAP: what kills a tab is the whole process, its DOM,
 * layout and graphics as well as JavaScript, and it is read the same way in both engines. The heap
 * (`Runtime.getHeapUsage`) is Chromium's alone, and `performance.measureUserAgentSpecificMemory()`
 * is Chromium's alone and needs the page cross-origin isolated
 * (https://developer.mozilla.org/docs/Web/API/Performance/measureUserAgentSpecificMemory). A test
 * that bounds the heap as well reads it through the DevTools protocol beside this.
 *
 * On macOS WebKit's web content runs as an XPC service, started by launchd rather than by the
 * browser, so there it is found by the build it runs from: every WebKit the process launched
 * shares it, so on a Mac a WebKit measurement beside another WebKit page is not the page's alone.
 * On Linux, as on CI, it is the browser's own child, and each measured page's own.
 */

export type MemoryEngine = "chromium" | "webkit";

export type MeasuredPage = {
  /** The one page the browser holds. Reload or navigate it; never open a second. */
  page: Page;
  /** Its renderer's resident memory now, in bytes. */
  rendererBytes: () => number;
  /** Its renderer's memory, read every `everyMs` until stopped, and the peak. */
  watch: (everyMs?: number) => { peak: () => number; stop: () => number };
  /** The page, its browser and the browser's processes, closed. */
  close: () => Promise<void>;
};

/** A page in a browser launched for it alone, so its renderer is the one measured. */
export async function measuredPage(
  engine: MemoryEngine,
  options: { viewport: { width: number; height: number } },
): Promise<MeasuredPage> {
  const playwright = await import("playwright-core");
  const type = playwright[engine];
  // Launched as a server, so the browser's own processes can be found and their memory read.
  requireBrowserGuest();
  const server: BrowserServer = await type.launchServer({
    host: "127.0.0.1",
    // The CI job installs full Chromium without the headless shell.
    ...(engine === "chromium" ? { channel: "chromium" } : {}),
  });
  let browser: Browser | undefined;
  try {
    browser = await type.connect(server.wsEndpoint());
    const page = await browser.newPage(options);
    const build =
      engine === "webkit" && process.platform === "darwin"
        ? dirname(type.executablePath())
        : null;
    const rendererBytes = () => largestRenderer(server, build);
    const opened = browser;
    return {
      page,
      rendererBytes,
      watch: (everyMs = 250) => watch(rendererBytes, everyMs),
      close: async () => {
        await page.close().catch(() => {});
        await opened.close().catch(() => {});
        await server.close();
      },
    };
  } catch (error) {
    await browser?.close().catch(() => {});
    await server.close();
    throw error;
  }
}

/** `read`, every `everyMs` until stopped, and its peak. */
function watch(read: () => number, everyMs: number) {
  let peak = read();
  const timer = setInterval(() => {
    peak = Math.max(peak, read());
  }, everyMs);
  let stopped = false;
  return {
    peak: () => peak,
    stop: () => {
      if (!stopped) {
        stopped = true;
        clearInterval(timer);
        peak = Math.max(peak, read());
      }
      return peak;
    },
  };
}

/**
 * The resident memory of the largest renderer under `server`, in bytes: Chromium's renderers
 * (`--type=renderer`) and WebKit's web processes. `build` is where a macOS WebKit's XPC web
 * processes run from, or null.
 */
function largestRenderer(server: BrowserServer, build: string | null): number {
  const root = server.process().pid;
  if (!root) return 0;
  const ps = spawnSync("ps", ["-e", "-o", "pid=,ppid=,rss=,args="], {
    encoding: "utf8",
  });
  const rows = ps.stdout.split("\n").flatMap((line) => {
    const row = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
    return row
      ? [
          {
            pid: Number(row[1]),
            ppid: Number(row[2]),
            bytes: Number(row[3]) * 1024,
            args: row[4] ?? "",
          },
        ]
      : [];
  });
  const under = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows)
      if (!under.has(row.pid) && under.has(row.ppid)) {
        under.add(row.pid);
        grew = true;
      }
  }
  return rows
    .filter(
      (row) =>
        (under.has(row.pid) &&
          /--type=renderer|WebContent|WebProcess/.test(row.args)) ||
        (build !== null &&
          row.args.startsWith(build) &&
          row.args.includes("WebContent")),
    )
    .reduce((most, row) => Math.max(most, row.bytes), 0);
}
