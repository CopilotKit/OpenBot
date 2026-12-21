import { createRoot } from "react-dom/client";
import { ArtifactKindView } from "@/components/artifacts/kinds";
import { sanitizeMermaidSvg } from "@/components/artifacts/kinds/sanitize";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * SVG diagrams whose own styles try to reach past the diagram, for diagram-styles-browser.test.tsx:
 * a quote in an unquoted `url()` (or a line break in a string) that hides the next declaration from
 * a filter, page-wide at-rules
 * nested in `@media` and `@supports`, and an `<svg>` styled to cover the whole window. Beside them,
 * text that a font or an animation from a diagram would change. Every address on another host is
 * on `outside.test`.
 */

const OUT = "https://outside.test";

const svg = (style: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="40" height="40"><style>${style}</style><rect width="10" height="10"/></svg>`;

const DIAGRAMS: Record<string, string> = {
  "Bad url": svg(
    `svg{fill:url(#a'b);background-image:url(${OUT}/badurl-style.png);--x:'c)'}`,
  ),
  // A string can't hold a line break: the browser ends it there, and reads on.
  "Bad string": svg(
    `svg{fill:url("#a
);background-image:url(${OUT}/badstring-style.png);--y:"}`,
  ),
  "Nested at-rules": svg(
    `@media all { @font-face { font-family: ReachFace; src: local("Courier New"); } @keyframes reachfade { from { opacity: 0 } to { opacity: 1 } } }
@supports (display: block) { @font-face { font-family: ReachFaceTwo; src: local("Courier New"); } @media all { @keyframes reachfadetwo { from { opacity: 0 } to { opacity: 1 } } } }
svg { @media all { @layer reachlayer { rect { fill: rgb(0, 128, 0) } } } }`,
  ),
  Cover: svg(
    "svg { position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 2147483647; background: rgb(255, 0, 0) }",
  ),
};

/** Mermaid's inline `style` attributes stay, so the same quote trick in one. */
const MERMAID_STYLE = sanitizeMermaidSvg(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="40" height="40" style="fill:url(#a'b);background-image:url(${OUT}/badurl-attr.png);--x:'c)'"><rect width="10" height="10"/></svg>`,
);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <TooltipProvider>
      <main>
        <h1>Diagram reach</h1>
        <p>
          <span
            id="font"
            style={{ fontFamily: "ReachFace, ReachFaceTwo, serif" }}
          >
            Allow once
          </span>
        </p>
        <p id="fade" style={{ animation: "reachfade 1000s linear paused" }}>
          Approve the change?
        </p>
        <p
          id="fade-two"
          style={{ animation: "reachfadetwo 1000s linear paused" }}
        >
          Deny
        </p>
        {Object.entries(DIAGRAMS).map(([name, source]) => (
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
