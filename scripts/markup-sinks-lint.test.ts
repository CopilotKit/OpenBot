/**
 * Lint fails a string handed to a place that turns it into markup or code (`innerHTML`,
 * `outerHTML`, `srcdoc`, `insertAdjacentHTML`, `setHTMLUnsafe`, `document.write`, `eval`, `new
 * Function`, React's `srcDoc`) in the web app's and OpenBot Desktop's sources
 * (biome-plugins/no-markup-sinks.grit).
 *
 * Why: the web app enforces Trusted Types (`require-trusted-types-for 'script'` in app/index.html),
 * so the browser refuses such a string and nothing draws there. On 14 Dec 2026 every load of OpenBot
 * Cloud logged "This document requires 'TrustedHTML' assignment" in Chrome and Safari: a script
 * Cloudflare added to the page wrote `innerHTML` (the server now tells it not to add one, backend
 * html-as-sent.ts). The print renderer of a slide's HTML block still wrote `root.innerHTML` itself;
 * it puts DOMPurify's nodes on the page now. This keeps the next one out.
 *
 * Each case lints a real file under app/src or desktop/src with the repository's own biome.json and
 * Biome, as CI does. The plugin only runs on those sources, so the file has to be there; it is
 * removed after.
 */
// ci-reads: biome.json, biome-plugins/**, package.json
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { biomeLint } from "./biome-lint";

setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const written: string[] = [];
afterEach(() => {
  for (const path of written.splice(0)) rmSync(path, { force: true });
});

/** A file in the sources the guard covers. */
function source(where: "app" | "desktop", text: string) {
  const path =
    where === "app"
      ? join(
          root,
          "app",
          "src",
          "lib",
          `markup-probe-${process.pid}-${written.length}.tsx`,
        )
      : join(
          root,
          "desktop",
          "src",
          `markup-probe-${process.pid}-${written.length}.ts`,
        );
  writeFileSync(path, text);
  written.push(path);
  return path;
}

/** Lint `path` as `bun run lint` does, Biome's own output kept out of the test log. */
function lint(path: string) {
  const run = Bun.spawnSync(
    ["bunx", "biome", "lint", "--error-on-warnings", path],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  return {
    code: run.exitCode,
    output: run.stdout.toString() + run.stderr.toString(),
  };
}

describe("no string reaches a place that turns it into markup or code", () => {
  test("the print renderer's innerHTML, as it was, fails lint", () => {
    // HtmlBlock's effect as it was (app/src/artifact-print/renderers/html.tsx).
    const path = source(
      "app",
      [
        "export function draw(element: HTMLElement, clean: string) {",
        '  const root = element.shadowRoot ?? element.attachShadow({ mode: "open" });',
        '  root.innerHTML = "<style>:host{display:block}</style>" + clean;',
        "}",
        "",
      ].join("\n"),
    );
    const { code, output } = lint(path);
    expect(code).toBe(1);
    expect(output).toContain("root.innerHTML");
    expect(biomeLint([path], root).code).toBe(1);
  });

  test("every sink is caught, in the app and in OpenBot Desktop", () => {
    const app = source(
      "app",
      [
        "export function a(element: HTMLElement, text: string) {",
        "  element.outerHTML = text;",
        '  element.insertAdjacentHTML("beforeend", text);',
        "  (element as HTMLIFrameElement).srcdoc = text;",
        "  document.write(text);",
        "  eval(text);",
        "  return new Function(text);",
        "}",
        "export const b = (text: string) => <iframe srcDoc={text} title='x' />;",
        "",
      ].join("\n"),
    );
    const { code, output } = lint(app);
    expect(code).toBe(1);
    for (const sink of [
      "element.outerHTML",
      "insertAdjacentHTML",
      "srcdoc",
      "document.write",
      "eval(text)",
      "new Function(text)",
      "srcDoc={text}",
    ])
      expect(output).toContain(sink);
    const desktop = source(
      "desktop",
      "export const show = (element: HTMLElement, text: string) => {\n  element.innerHTML = text;\n};\n",
    );
    expect(lint(desktop).code).toBe(1);
  });

  test("drawing with nodes and text passes", () => {
    const path = source(
      "app",
      [
        "export function draw(element: HTMLElement, text: string) {",
        '  const line = document.createElement("p");',
        "  line.textContent = text;",
        "  element.replaceChildren(line);",
        "  return element.innerHTML.length;",
        "}",
        "",
      ].join("\n"),
    );
    expect(lint(path).code).toBe(0);
    expect(biomeLint([path], root)).toEqual({ code: 0, said: "" });
  });
});
