import { type CSSProperties, useLayoutEffect, useMemo, useRef } from "react";
import { cn } from "@/lib/utils";
import { sanitizedHtmlFragment } from "../sanitize";

/** What every block starts from inside its shadow root: OpenBot's type and colours come through. */
const BASE = `:host { display: block; }
*, *::before, *::after { box-sizing: border-box; }
svg, img { max-width: 100%; }`;

/**
 * A slide's `html` block: static HTML or inline SVG a Bot wrote, sanitised (no scripts, no event
 * handlers, no forms, nothing that loads) and drawn in the slide's type and colours.
 *
 * IN A SHADOW ROOT, so a `<style>` in one block styles that block and nothing else on the slide or
 * in the deck. The theme still reaches it: custom properties, the font and the text colour are
 * inherited through the shadow boundary.
 */
export function HtmlBlock({
  html,
  className,
  style,
  marker = false,
}: {
  html: string;
  className?: string;
  style?: CSSProperties;
  /** Mark it as the block the worker pictures (`[data-print-block]`). */
  marker?: boolean;
}) {
  const clean = useMemo(() => sanitizedHtmlFragment(html), [html]);
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const root = element.shadowRoot ?? element.attachShadow({ mode: "open" });
    // Nodes DOMPurify built (../sanitize.ts), never a string handed to innerHTML.
    const base = element.ownerDocument.createElement("style");
    base.textContent = BASE;
    root.replaceChildren(base, clean.cloneNode(true));
  }, [clean]);
  return (
    <div
      className={cn("print-html min-w-0 overflow-hidden", className)}
      data-print-block={marker ? "" : undefined}
      ref={host}
      style={style}
    />
  );
}
