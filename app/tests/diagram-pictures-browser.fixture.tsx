import { createRoot } from "react-dom/client";
import { ArtifactKindView } from "@/components/artifacts/kinds";
import {
  sanitizeMermaidSvg,
  sanitizeSvg,
} from "@/components/artifacts/kinds/sanitize";
import { TooltipProvider } from "@/components/ui/tooltip";
import { previewMarkup } from "@/lib/copilot/sandboxed-frame";
import { cssWithoutOutsideLoads } from "@/lib/web-resources";
import { leftToRemove } from "./css-filter-before";
import {
  DIAGRAMS,
  FORMS,
  JOINS,
  MALFORMED,
  NAMES,
  OUT,
  RECT,
  svg,
} from "./css-outside-forms";

/**
 * SVG diagrams that name a picture from another host in a way only the browser puts together, for
 * diagram-styles-browser.test.tsx: a custom property inside `image-set()` and the like, in a
 * stylesheet, a presentation attribute and a Mermaid `style` attribute, and an address in a `url()`
 * written so that it doesn't read as one. Each asks `outside.test` for its own name. "Ours" is a
 * diagram with this OpenBot's own pictures and custom properties, which draws as written. Beside them,
 * a half-written interface, whose CSS the same filter reads and no browser reads again.
 */

const PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

const OURS = svg(
  `svg{--ink:rgb(0, 128, 0);--wide:3px;--face:monospace;background-image:image-set("/own-set.png" 1x, "/own-set-2.png" 2x)}
.ink{fill:var(--ink);stroke:color-mix(in srgb, var(--ink), var(--ink));stroke-width:calc(var(--wide) * 2);font-family:var(--face, serif)}
.url{background-image:image-set(url("/own-url.png") type("image/png") 1x)}
.fade{background-image:-webkit-cross-fade(url(/own-fade.png), linear-gradient(rgb(1 2 3), #fff), 50%)}
.data{background-image:image-set("${PIXEL}" 1x)}`,
  '<rect class="ink" width="10" height="10"/><svg class="url" width="5" height="5"/><svg class="fade" width="5" height="5"/><svg class="data" width="5" height="5"/>',
);

/** Mermaid's inline `style` attributes stay, so the same custom property in one. */
const MERMAID_STYLE = sanitizeMermaidSvg(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="40" height="40" style="--u:'${OUT}/mermaid-style.png';background-image:image-set(var(--u) 1x)">${RECT}</svg>`,
);

const HALF_WRITTEN = previewMarkup(
  `<p>Half written</p>${Object.values({ ...NAMES, ...JOINS })
    .map(
      (style) => `<div style='${style.replaceAll("\r", "&#13;")}'>part</div>`,
    )
    .join("")}<div style="background-image:url(/own-frame.png)">ours</div>`,
);

/** The joins again, in a diagram's stylesheet, where the browser writes them out once more. */
const JOINED = Object.fromEntries(
  Object.entries(JOINS).map(([name, style]) => [
    name,
    svg(`svg{${style.replaceAll("<", "&lt;").replaceAll("\r", "&#13;")}}`),
  ]),
);

/** The CSS in an SVG as it is drawn: its stylesheets and its attributes. */
function cssIn(markup: string): string[] {
  const host = document.createElement("template");
  host.innerHTML = markup;
  return [...host.content.querySelectorAll("*")].flatMap((element) => [
    ...(element.localName === "style" ? [element.textContent ?? ""] : []),
    ...[...element.attributes].map((attribute) => attribute.value),
  ]);
}

/** Every form's CSS, on each way it is written out: by the filter, and by the sanitiser after it. */
const written: [string, string][] = [
  ...Object.entries(FORMS).flatMap(([name, css]) => {
    const style = css.replaceAll("<", "&lt;").replaceAll("\r", "&#13;");
    return [
      [name, cssWithoutOutsideLoads(css)],
      ...cssIn(sanitizeSvg(svg(`svg{${style}}`))).map((out) => [name, out]),
      ...cssIn(
        sanitizeMermaidSvg(
          svg("", RECT, `style="${style.replaceAll('"', "&quot;")}"`),
        ),
      ).map((out) => [name, out]),
    ] as [string, string][];
  }),
  ...Object.entries({ ...DIAGRAMS, ...MALFORMED }).flatMap(([name, source]) =>
    cssIn(sanitizeSvg(source)).map((out): [string, string] => [name, out]),
  ),
];
Object.assign(window, {
  written: written.length,
  left: [
    ...new Set(
      written.filter(([, css]) => leftToRemove(css)).map(([name]) => name),
    ),
  ],
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <TooltipProvider>
      <main>
        <h1>Diagram pictures</h1>
        {/* Same origin, so Playwright sees what it asks for in Chromium too. No script runs. */}
        <iframe
          sandbox="allow-same-origin"
          srcDoc={HALF_WRITTEN}
          title="Half written"
        />
        {Object.entries({ ...DIAGRAMS, ...JOINED, Ours: OURS }).map(
          ([name, source]) => (
            <section aria-label={name} key={name}>
              <ArtifactKindView
                content={{ format: "svg", source }}
                kind="diagram"
                mode="view"
              />
            </section>
          ),
        )}
        <section aria-label="Mermaid style">
          <div
            // biome-ignore lint/security/noDangerouslySetInnerHtml: the sanitiser's own output is what is under test.
            dangerouslySetInnerHTML={{ __html: MERMAID_STYLE }}
          />
        </section>
      </main>
    </TooltipProvider>,
  );
