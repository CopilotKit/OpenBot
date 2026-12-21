import { createRoot } from "react-dom/client";
import { ArtifactKindView } from "@/components/artifacts/kinds";
import { sanitizeMermaidSvg } from "@/components/artifacts/kinds/sanitize";
import { TooltipProvider } from "@/components/ui/tooltip";
import { previewMarkup } from "@/lib/copilot/sandboxed-frame";

/**
 * SVG diagrams that name a picture from another host in a way only the browser puts together, for
 * diagram-styles-browser.test.tsx: a custom property inside `image-set()` and the like, in a
 * stylesheet, a presentation attribute and a Mermaid `style` attribute, and an address in a `url()`
 * written so that it doesn't read as one. Each asks `outside.test` for its own name. "Ours" is a
 * diagram with this OpenBot's own pictures and custom properties, which draws as written. Beside them,
 * a half-written interface, whose CSS the same filter reads and no browser reads again.
 */

const OUT = "https://outside.test";
const RECT = '<rect width="10" height="10"/>';

const svg = (style: string, body = RECT, attributes = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="40" height="40" ${attributes}><style>${style}</style>${body}</svg>`;

/** A diagram whose `--u` is a string naming the picture `name` on another host. */
const held = (name: string, style: string) =>
  svg(`svg{--u:"${OUT}/${name}.png";${style}}`);

/** A diagram whose rectangle carries `mask` as an attribute. */
const masked = (mask: string, style = "") =>
  svg(style, `<rect width="10" height="10" mask='${mask}'/>`);

const DIAGRAMS: Record<string, string> = {
  set: held("set", "background-image:image-set(var(--u) 1x)"),
  "webkit-set": held(
    "webkit-set",
    "background-image:-webkit-image-set(var(--u) 1x)",
  ),
  fade: held(
    "fade",
    "background-image:-webkit-cross-fade(image-set(var(--u) 1x), linear-gradient(red,red), 50%)",
  ),
  cursor: held("cursor", "cursor:image-set(var(--u) 1x), auto"),
  "other-rule": svg(
    `rect{--u:"${OUT}/other-rule.png"} svg rect{mask:image-set(var(--u) 1x)}`,
  ),
  attribute: masked(
    "image-set(var(--u) 1x)",
    `svg{--u:"${OUT}/attribute.png"}`,
  ),
  typed: held("typed", 'background:image-set(var(--u) type("image/png") 1x)'),
  "escaped-var": held(
    "escaped-var",
    "background-image:image-set(v\\61r(--u) 1x)",
  ),
  "escaped-set": held(
    "escaped-set",
    "background-image:im\\61ge-set(var(--u) 1x)",
  ),
  comments: held(
    "comments",
    "background-image:image-set(/*a*/var(/*b*/--u/*c*/)/*d*/1x)",
  ),
  fallback: held(
    "fallback",
    "background-image:image-set(var(--none, var(--u)) 1x)",
  ),
  env: held("env", "background-image:image-set(env(none, var(--u)) 1x)"),
  conditional: held(
    "conditional",
    "background-image:image-set(if(else: var(--u)) 1x)",
  ),
  // The other way round: the function, or all it is given, in the custom property.
  "whole-literal": svg(
    `svg{--w:image-set("${OUT}/whole-literal.png" 1x);background-image:var(--w)}`,
  ),
  "whole-var": held(
    "whole-var",
    "--w:image-set(var(--u) 1x);background-image:var(--w)",
  ),
  arguments: svg(
    `svg{--a:"${OUT}/arguments.png" 1x;background-image:image-set(var(--a))}`,
  ),
  registered: svg(
    `@property --p{syntax:"*";inherits:true;initial-value:"${OUT}/registered.png"} svg{background-image:image-set(var(--p) 1x)}`,
  ),
  "data-attribute": svg(
    "svg{background-image:image-set(attr(data-u) 1x)}",
    RECT,
    `data-u="${OUT}/data-attribute.png"`,
  ),
  // An address that doesn't read as one: a comment after it, a line break escaped inside it, and a
  // string the end of the attribute closes.
  "url-comment": masked(`url("${OUT}/url-comment.png"/**/)`),
  "url-continued": masked('url("ht\\\ntps://outside.test/url-continued.png")'),
  "set-continued": masked(
    'image-set("ht\\\ntps://outside.test/set-continued.png" 1x)',
  ),
  "url-unclosed": masked(`url("${OUT}/url-unclosed.png`),
  "set-unclosed": masked(
    "image-set(var(--u) 1x",
    `svg{--u:"${OUT}/set-unclosed.png"}`,
  ),
};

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

/** A word after `#` or `@` is part of that name, not a function, so what is in it is plain CSS. */
const NAMES: Record<string, string> = {
  "name-hash": `fill:#url(a/*b) " */ );background-image:url(${OUT}/name-hash.png);--y:" "`,
  "name-string": `fill:#url(a/*b) url("*/ );background-image:url(${OUT}/name-string.png);--y:(")`,
  "name-at": `fill:@url(a/*b) " */ );background-image:url(${OUT}/name-at.png);--y:" "`,
};
const HALF_WRITTEN = previewMarkup(
  `<p>Half written</p>${Object.values(NAMES)
    .map((style) => `<div style='${style}'>part</div>`)
    .join("")}<div style="background-image:url(/own-frame.png)">ours</div>`,
);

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
        {Object.entries({ ...DIAGRAMS, Ours: OURS }).map(([name, source]) => (
          <section aria-label={name} key={name}>
            <ArtifactKindView
              content={{ format: "svg", source }}
              kind="diagram"
              mode="view"
            />
          </section>
        ))}
        <section aria-label="Mermaid style">
          <div
            // biome-ignore lint/security/noDangerouslySetInnerHtml: the sanitiser's own output is what is under test.
            dangerouslySetInnerHTML={{ __html: MERMAID_STYLE }}
          />
        </section>
      </main>
    </TooltipProvider>,
  );
