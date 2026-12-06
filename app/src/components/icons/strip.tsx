import { forwardRef, type ReactNode, useId } from "react";
import type { Icon, IconProps } from "@/components/icons";
import { cn } from "@/lib/utils";

/*
 * The sidebar strip's five section icons, the design's own drawings rather than the icon set's
 * (docs/design-system.md, "One typeface and one icon set"): Conversations, Bots, Routines, Skills
 * and Apps, each an outline, and filled for the open section. Drawn on the design's 18-unit grid
 * at a 1-unit line, in `currentColor`. Where a filled face draws a mark inside it (a bubble's
 * lines, a clock's hands, a plug's slot), the mark is cut out of the fill, so it shows whatever
 * the icon sits on. These are the only glyphs drawn outside the set: tests/icon-set.test.ts holds
 * the list.
 */

/** An 18-unit glyph. `draw` gets an id unique to this icon, for a mask that cuts a mark out. */
function stripGlyph(name: string, draw: (cut: string) => ReactNode): Icon {
  const Component = forwardRef<SVGSVGElement, IconProps>(
    ({ className, size = 24, stroke: _stroke, ...props }, ref) => {
      const cut = `strip-cut-${useId().replace(/[^\w-]/g, "")}`;
      return (
        <svg
          aria-hidden="true"
          className={cn("icon", `icon-${name}`, className)}
          fill="none"
          height={size}
          ref={ref}
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1}
          viewBox="0 0 18 18"
          width={size}
          xmlns="http://www.w3.org/2000/svg"
          {...props}
        >
          {draw(cut)}
        </svg>
      );
    },
  );
  Component.displayName = `Icon(${name})`;
  return Component;
}

/**
 * A filled face with marks cut out of it. The mask is laid out on the icon's whole grid and the face
 * moves inside it, so the face keeps its edge: a mask on a moved group is laid out in that group's
 * own units, which started it exactly where the face starts, shaving the face's top and left, and
 * moved the marks twice.
 */
function CutFace({
  id,
  at,
  marks,
  children,
}: {
  id: string;
  at: string;
  marks: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <mask
        height="18"
        id={id}
        maskUnits="userSpaceOnUse"
        width="18"
        x="0"
        y="0"
      >
        <rect fill="white" height="18" stroke="none" width="18" />
        <g stroke="black" transform={at}>
          {marks}
        </g>
      </mask>
      <g mask={`url(#${id})`}>
        <g transform={at}>{children}</g>
      </g>
    </>
  );
}

const BUBBLE =
  "M9.62795 14.2929C12.7652 14.0844 15.2642 11.5499 15.4698 8.36816C15.5101 7.74551 15.5101 7.10069 15.4698 6.47804C15.2642 3.29628 12.7652 0.76185 9.62795 0.553306C8.55764 0.482159 7.44018 0.482304 6.37205 0.553306C3.23479 0.76185 0.735807 3.29628 0.53018 6.47804C0.48994 7.10069 0.48994 7.74551 0.53018 8.36816C0.605071 9.52699 1.11757 10.6 1.72093 11.506C2.07126 12.1402 1.84006 12.9319 1.47516 13.6234C1.21206 14.1219 1.08051 14.3712 1.18613 14.5513C1.29176 14.7314 1.52769 14.7372 1.99957 14.7486C2.93275 14.7714 3.56201 14.5068 4.06151 14.1385C4.3448 13.9296 4.48645 13.8251 4.58408 13.8131C4.6817 13.8011 4.87383 13.8802 5.25801 14.0385C5.6033 14.1807 6.00422 14.2684 6.37205 14.2929C7.44018 14.3639 8.55764 14.364 9.62795 14.2929Z";
const BUBBLE_LINES = "M5.375 9.5H10.625M5.375 5.75H8";
const BUBBLE_AT = "translate(1 1.375)";

export const IconStripConversations = stripGlyph("strip-conversations", () => (
  <g transform={BUBBLE_AT}>
    <path d={BUBBLE} />
    <path d={BUBBLE_LINES} />
  </g>
));
export const IconStripConversationsOpen = stripGlyph(
  "strip-conversations-open",
  (cut) => (
    <CutFace at={BUBBLE_AT} id={cut} marks={<path d={BUBBLE_LINES} />}>
      <path d={BUBBLE} fill="currentColor" />
    </CutFace>
  ),
);

const BOLT =
  "M2.50182 7.75519H2.84604C3.76901 7.75519 4.23049 7.75519 4.47125 8.0569C4.71201 8.35862 4.6119 8.81148 4.41168 9.7172L3.89663 12.0471C3.63368 13.2366 3.5022 13.8314 3.77598 13.974C4.04976 14.1167 4.45745 13.6659 5.27283 12.7643L9.42418 8.17378C9.94378 7.59922 10.2036 7.31195 10.2405 7.07239C10.2884 6.76114 10.1516 6.45034 9.89029 6.27663C9.68913 6.14293 9.30292 6.14293 8.53049 6.14293C7.91946 6.14293 7.61395 6.14293 7.42647 6.03278C7.18283 5.88965 7.03197 5.62831 7.02922 5.34465C7.0271 5.12637 7.17868 4.85971 7.48183 4.32641L8.28575 2.91217C8.89555 1.83941 9.20045 1.30303 8.96866 0.901515C8.73687 0.500003 8.12232 0.500003 6.89322 0.500003H5.32615C4.31438 0.500003 3.8085 0.500003 3.40991 0.760396C3.01132 1.02079 2.80586 1.4855 2.39494 2.41493L1.03621 5.48812C0.584259 6.51035 0.358283 7.02147 0.59545 7.38833C0.832616 7.75519 1.38902 7.75519 2.50182 7.75519Z";
const BOLT_AT = "translate(3.625 1.75)";

export const IconStripBots = stripGlyph("strip-bots", () => (
  <g transform={BOLT_AT}>
    <path d={BOLT} />
  </g>
));
export const IconStripBotsOpen = stripGlyph("strip-bots-open", () => (
  <g transform={BOLT_AT}>
    <path d={BOLT} fill="currentColor" />
  </g>
));

const HANDS = "M8 5V8L9.5 9.5";
const CLOCK_AT = "translate(1 1)";

export const IconStripRoutines = stripGlyph("strip-routines", () => (
  <g transform={CLOCK_AT}>
    <circle cx="8" cy="8" r="7.5" />
    <path d={HANDS} />
  </g>
));
export const IconStripRoutinesOpen = stripGlyph(
  "strip-routines-open",
  (cut) => (
    <CutFace at={CLOCK_AT} id={cut} marks={<path d={HANDS} />}>
      <circle cx="8" cy="8" fill="currentColor" r="7.5" />
    </CutFace>
  ),
);

const PAGE_LEFT =
  "M8 2.375C6.62639 1.16532 4.84535 0.497429 3 0.500007C2.86144 0.500007 2.72376 0.503686 2.58704 0.510952C1.74442 0.555739 1.32311 0.578132 0.911559 1.01214C0.500003 1.44616 0.500003 1.98157 0.500003 3.05241V9.99715C0.500003 10.9206 0.500003 11.3823 0.665647 11.6411C0.765097 11.7964 0.828579 11.8599 0.983951 11.9594C1.24274 12.125 1.8285 12.125 3 12.125C4.84535 12.1224 6.62639 12.7903 8 14V2.375Z";
const PAGE_RIGHT =
  "M8 2.375C9.37362 1.16532 11.1547 0.497429 13 0.500007C13.1386 0.500007 13.2763 0.503686 13.413 0.510952C14.2556 0.555739 14.6769 0.578132 15.0884 1.01214C15.5 1.44616 15.5 1.98157 15.5 3.05241V9.99715C15.5 10.9206 15.5 11.3823 15.3344 11.6411C15.2349 11.7964 15.1714 11.8599 15.0161 11.9594C14.7573 12.125 14.1715 12.125 13 12.125C11.1547 12.1224 9.37362 12.7903 8 14V2.375Z";
const BOOK_AT = "translate(1 1.75)";

export const IconStripSkills = stripGlyph("strip-skills", () => (
  <g transform={BOOK_AT}>
    <path d={PAGE_LEFT} />
    <path d={PAGE_RIGHT} />
  </g>
));
export const IconStripSkillsOpen = stripGlyph("strip-skills-open", () => (
  <g fill="currentColor" transform={BOOK_AT}>
    <path d={PAGE_LEFT} />
    <path d={PAGE_RIGHT} />
  </g>
));

const PRONGS =
  "M8.52471 3.5V3.125C8.52471 2.07165 8.52471 1.54498 8.27191 1.16665C8.16248 1.00286 8.02185 0.862234 7.85807 0.752796C7.47973 0.500001 6.95306 0.500001 5.89971 0.500001C4.84636 0.500001 4.31969 0.500001 3.94135 0.752796C3.77757 0.862234 3.63694 1.00286 3.52751 1.16665C3.27471 1.54498 3.27471 2.07165 3.27471 3.125V3.5H8.52471Z";
const BODY =
  "M0.504289 4.81995C0.443742 4.10766 1.07589 3.49997 1.8774 3.49997H9.92315C10.7247 3.49997 11.3568 4.10766 11.2963 4.81995C11.0614 7.58287 10.4385 12.5 6.78565 12.5H5.0149C1.58382 12.5 0.720273 7.36086 0.504289 4.81995Z";
const CORD = "M5.89971 12.5L5.89971 16.1";
const SLOT = "M5.14971 6.27496H6.64971";
const PLUG_AT = "translate(3.1 1)";

export const IconStripApps = stripGlyph("strip-apps", () => (
  <g transform={PLUG_AT}>
    <path d={PRONGS} />
    <path d={BODY} />
    <path d={CORD} />
    <path d={SLOT} />
  </g>
));
export const IconStripAppsOpen = stripGlyph("strip-apps-open", (cut) => (
  <CutFace at={PLUG_AT} id={cut} marks={<path d={SLOT} />}>
    <path d={PRONGS} fill="currentColor" />
    <path d={BODY} fill="currentColor" />
    <path d={CORD} />
  </CutFace>
));
