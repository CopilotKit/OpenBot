import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  chartData,
  filteredRows,
  initialFilterState,
} from "@openbot/shared/artifacts/dashboard-data";
import { act } from "@testing-library/react";
import type { Root } from "react-dom/client";
import { mountPrint } from "@/artifact-print/app";
import type { PrintJob } from "@/artifact-print/contract";
import viteConfig, { buildPages } from "../vite.config";
import { DASHBOARD, DECK, JOBS } from "./artifact-print.fixture";
import { settleReactWork } from "./settle-react-work";

/**
 * The print page's contract with the export worker (src/artifact-print/contract.ts), checked on
 * realistic content of every kind: the root is marked, a deck has one section per slide, the page
 * says it is ready (or why it can't be), and it never asks the network for anything.
 *
 * Mermaid needs a browser's layout to draw; app/tests/artifact-print-browser.test.ts draws it, and
 * every kind again, in Chromium from the built page.
 */
beforeAll(() =>
  GlobalRegistrator.register({ url: "http://print.openbot.invalid/" }),
);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

let roots: Root[] = [];
let requests: string[] = [];
let realFetch: typeof fetch;
let RealXhr: typeof XMLHttpRequest;

beforeEach(() => {
  requests = [];
  realFetch = globalThis.fetch;
  RealXhr = globalThis.XMLHttpRequest;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    requests.push(String(input));
    return Promise.reject(new Error("the print page must not fetch"));
  }) as typeof fetch;
  globalThis.XMLHttpRequest = class {
    constructor() {
      requests.push("XMLHttpRequest");
      throw new Error("the print page must not use XHR");
    }
  } as unknown as typeof XMLHttpRequest;
});

afterEach(async () => {
  for (const root of roots) act(() => root.unmount());
  roots = [];
  document.body.innerHTML = "";
  globalThis.fetch = realFetch;
  globalThis.XMLHttpRequest = RealXhr;
});

/** Mount the job as main.tsx does and wait for the page to say how it went. */
async function print(job: PrintJob | undefined) {
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () => {
    roots.push(mountPrint(container, job));
  });
  const html = document.documentElement;
  for (let tick = 0; tick < 400 && !html.dataset.printReady; tick += 1) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  }
  return {
    ready: html.dataset.printReady,
    error: html.dataset.printError,
    root: container.querySelector("[data-print-root]"),
    container,
  };
}

describe("the print page", () => {
  test("draws a 12-slide deck, one section per slide, and says it is ready", async () => {
    const page = await print(JOBS.slides);
    expect(page.error).toBeUndefined();
    expect(page.ready).toBe("true");
    expect(page.root).not.toBeNull();
    const slides = page.container.querySelectorAll("section[data-print-slide]");
    expect(slides.length).toBe(DECK.slides.length);
    expect(
      [...slides].map((slide) => slide.getAttribute("data-print-slide")),
    ).toEqual(DECK.slides.map((_, index) => String(index)));
    // Every layout is drawn.
    expect(
      new Set([...slides].map((slide) => slide.getAttribute("data-layout"))),
    ).toEqual(
      new Set([
        "title",
        "section",
        "title-body",
        "two-column",
        "image",
        "chart",
        "table",
        "quote",
        "big-number",
        "blank",
      ]),
    );
    // Numbered from the second slide, with the footer.
    expect(slides[0]?.querySelector("footer")).toBeNull();
    expect(slides[1]?.querySelector("footer")?.textContent).toBe(
      "Q3 business review · Internal2",
    );
    // Drawn by the app's own slide: every slide is the in-app renderer's, in a printed page.
    for (const slide of slides)
      expect(slide.querySelector('[data-slot="slide"]')).not.toBeNull();
    // Every chart type, the stored image and the web image's placeholder.
    expect(
      new Set(
        [
          ...page.container.querySelectorAll('[data-slot="artifact-chart"]'),
        ].map((chart) => chart.getAttribute("data-chart")),
      ),
    ).toEqual(new Set(["bar", "line", "area", "pie", "progress"]));
    expect(
      page.container.querySelector('img[src^="data:image/svg+xml"]'),
    ).not.toBeNull();
    expect(
      page.container.querySelector('[data-slot="artifact-image-placeholder"]')
        ?.textContent,
    ).toBe("Map of partner offices across Europe");
    // Nothing on a printed slide can be pressed.
    expect(page.container.querySelectorAll("button").length).toBe(0);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(requests).toEqual([]);
  });

  test("draws one chart fence on its own as a figure, at the width asked for", async () => {
    const page = await print({
      target: "figure",
      fence: "chart",
      width: 642,
      body: JSON.stringify({
        chart: "bar",
        title: "Bookings by region",
        labels: ["EMEA", "APAC"],
        series: [{ name: "Q3", values: [1.6, 0.7] }],
      }),
    });
    expect(page.error).toBeUndefined();
    expect(page.ready).toBe("true");
    const figure = page.container.querySelector<HTMLElement>(
      "[data-print-figure]",
    );
    expect(figure?.style.width).toBe("642px");
    expect(
      figure?.querySelector('[data-slot="artifact-chart"][data-chart="bar"]'),
    ).not.toBeNull();
    expect(figure?.textContent).toContain("Bookings by region");
    expect(requests).toEqual([]);
    const refused = await print({
      target: "figure",
      fence: "table" as "chart",
      width: 642,
      body: "{}",
    });
    expect(refused).toMatchObject({
      ready: "error",
      error: "A figure is a chart or a Mermaid diagram.",
    });
  });

  test("draws a document with every component fence", async () => {
    const page = await print(JOBS.document);
    expect(page.ready).toBe("true");
    const article = page.container.querySelector(
      "[data-print-page='document']",
    );
    expect(article?.querySelector("h1")?.textContent).toBe("Q3 review: EMEA");
    // The app's own document, with its chart, figures and notes.
    expect(article?.querySelector('[data-kind="document"]')).not.toBeNull();
    expect(
      page.container.querySelectorAll('[data-slot="artifact-chart"]').length,
    ).toBe(1);
    for (const figure of ["$1,620,000", "New logos", "Churn"])
      expect(page.container.textContent).toContain(figure);
    for (const note of [
      "APAC pipeline",
      "Renewal at risk",
      "EMEA finishes the year 16% ahead",
    ])
      expect(page.container.textContent).toContain(note);
    expect(page.container.textContent).toContain("Northwind Traders");
    expect(page.container.textContent).toContain(
      "We had our first workflow live",
    );
    // The stored picture is drawn from the job; the one on the web is never fetched.
    expect(
      page.container
        .querySelector('img[alt^="The EMEA team"]')
        ?.getAttribute("src"),
    ).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(
      page.container.querySelector('[aria-label="Office floor plan"]'),
    ).not.toBeNull();
    expect(requests).toEqual([]);
  });

  test("draws a dashboard with every widget type, its filters applied and said", async () => {
    const page = await print(JOBS.dashboard);
    expect(page.ready).toBe("true");
    // The app's own dashboard: its widgets, and no filter controls on paper.
    const widgets = [...page.container.querySelectorAll("[data-widget]")].map(
      (widget) => widget.getAttribute("data-widget"),
    );
    expect(page.container.querySelector('[role="combobox"]')).toBeNull();
    expect(new Set(widgets)).toEqual(
      new Set([
        "metric",
        "bar",
        "line",
        "area",
        "pie",
        "progress",
        "table",
        "text",
      ]),
    );
    expect(
      page.container.querySelector("[data-print-filters]")?.textContent,
    ).toBe("Region: EMEA · Owner: All");
    // Revenue for EMEA only (the Region filter), against EMEA's target: 2,915,000 vs 2,655,000.
    expect(page.container.textContent).toContain("$2,915,000");
    expect(page.container.textContent).toContain("+9.8%");
    // The table is cut to its limit, every row of it on paper.
    expect(
      page.container.querySelectorAll('[data-widget-id="top-deals"] tbody tr')
        .length,
    ).toBe(6);
    expect(requests).toEqual([]);
  });

  /*
   * What a sanitised SVG and HTML block keep is checked in the real browser only: DOMPurify does not
   * run correctly under happy-dom (it drops an <svg> and a styled <div> there that Chromium keeps),
   * so a check of its output here would test happy-dom, not the page.
   */
  test("draws an HTML block at exactly its size", async () => {
    const page = await print(JOBS.htmlBlock);
    expect(page.ready).toBe("true");
    const block =
      page.container.querySelector<HTMLElement>("[data-print-block]");
    expect(block?.style.width).toBe("720px");
    expect(block?.style.height).toBe("200px");
    expect(block?.shadowRoot).not.toBeNull();
    expect(document.documentElement.dataset.printKind).toBe("html-block");
    expect(requests).toEqual([]);
  });

  test("content that isn't valid fails with a sentence, and is never marked ready", async () => {
    const page = await print({
      ...JOBS.slides,
      content: { slides: [{ layout: "spotlight", blocks: [] }] },
    } as unknown as PrintJob);
    expect(page.ready).toBe("error");
    expect(page.error).toMatch(
      /^This deck's content isn't valid: slides\[0\]\.layout /,
    );
    expect(requests).toEqual([]);
  });

  test("a kind this page doesn't draw fails with a sentence", async () => {
    const page = await print({
      target: "artifact",
      kind: "sheet",
      title: "Budget",
      content: {},
      assets: {},
    } as unknown as PrintJob);
    expect(page.ready).toBe("error");
    expect(page.error).toBe("A sheet isn't drawn on this page.");
  });

  test("opened without a job, it shows one quiet line and fails", async () => {
    const page = await print(undefined);
    expect(page.ready).toBe("error");
    expect(page.error).toBe("No artifact was given to print.");
    expect(page.container.textContent).toBe("Nothing to print.");
  });
});

describe("dashboard data", () => {
  test("seriesBy splits one value column into a series per value, labels in first-seen order", () => {
    const pipeline = DASHBOARD.datasets.pipeline;
    if (!pipeline) throw new Error("fixture has a pipeline dataset");
    const widget = DASHBOARD.widgets.find((each) => each.id === "by-owner");
    if (widget?.type !== "bar")
      throw new Error("fixture has a by-owner bar widget");
    const data = chartData(
      widget,
      pipeline,
      filteredRows(pipeline, DASHBOARD.filters, initialFilterState(DASHBOARD)),
    );
    expect(data.labels).toEqual(["Negotiation", "Proposal", "Qualified"]);
    expect(data.series.map((line) => line.name)).toEqual([
      "Priya",
      "Marcus",
      "Lena",
    ]);
    // Priya: Northwind 480,000 in Negotiation; Adventure Works 150,000 + Litware 96,000 in Proposal.
    expect(data.series[0]?.values).toEqual([480000, 246000, null]);
  });
});

describe("the build", () => {
  test("writes the print page beside the app, from its own entry", () => {
    expect(Object.keys(buildPages).sort()).toEqual(["artifact-print", "main"]);
    for (const page of Object.values(buildPages))
      expect(existsSync(page)).toBe(true);
    const html = readFileSync(buildPages["artifact-print"], "utf8");
    expect(html).toContain('src="/src/artifact-print/main.tsx"');
    // No request for an icon either: the worker refuses everything but the page's own files.
    expect(html).toContain('rel="icon" href="data:,"');
    const config = viteConfig as {
      build?: { rolldownOptions?: { input?: unknown } };
    };
    expect(config.build?.rolldownOptions?.input).toBe(buildPages);
    expect(join(buildPages.main)).toMatch(/app\/index\.html$/);
  });
});
