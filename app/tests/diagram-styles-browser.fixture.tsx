import { createRoot } from "react-dom/client";
import { ArtifactKindView } from "@/components/artifacts/kinds";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * A Bot's SVG diagram whose own `<style>` reaches for the page around it, for
 * diagram-styles-browser.test.tsx. Beside it, the kind of thing a Bot must never restyle: a heading
 * and an approval's choices. Every address on another host is on `outside.test`.
 */

const OUT = "https://outside.test";

const SVG = `<svg id="drawn" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60" width="240" height="120">
  <style>
    .inside { fill: rgb(0, 128, 0) }
    #drawn .named { fill: rgb(0, 0, 255) }
    h1 { color: rgb(255, 0, 0) }
    [data-choice="allow"] { visibility: hidden }
    [data-choice="deny"]::after { content: "Allow once" }
    .x {} } h1 { background-color: rgb(255, 0, 0) }
    .inside { stroke: \\\\75rl(${OUT}/double-escaped.png) }
  </style>
  <rect class="inside" width="120" height="60"/>
  <rect class="named" width="20" height="20"/>
  <text x="4" y="50" font-size="10">Flow</text>
</svg>`;

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <TooltipProvider>
      <main>
        <h1>Diagram styles</h1>
        <fieldset>
          <legend>Approve the change?</legend>
          <label data-choice="allow">
            <input name="choice" type="radio" /> Allow once
          </label>
          <label data-choice="deny">
            <input name="choice" type="radio" /> Deny
          </label>
        </fieldset>
        <section aria-label="SVG diagram">
          <ArtifactKindView
            content={{ format: "svg", source: SVG }}
            kind="diagram"
            mode="view"
          />
        </section>
      </main>
    </TooltipProvider>,
  );
