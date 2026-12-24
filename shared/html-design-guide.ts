import {
  PAGE_FONT_FILES,
  PAGE_FONT_STYLESHEETS,
  PAGE_LIBRARY_SOURCES,
  sourceName,
} from "./bot-page-sources";

/** The hosts a Bot's page may load scripts and stylesheets from, as the guide names them. */
const LIBRARY_HOSTS = PAGE_LIBRARY_SOURCES.map(sourceName).join(", ");
/** Google Fonts' two hosts, as the guide names them. */
const FONT_HOSTS = [...PAGE_FONT_STYLESHEETS, ...PAGE_FONT_FILES]
  .map(sourceName)
  .join(" and ");

/**
 * What a Bot is told about drawing an interface it wrote itself, as sandboxed HTML.
 *
 * The SDK ships a default set of guidelines, and they describe shadcn/ui: rounded cards, a violet
 * accent, its own spacing scale. OpenBot does not look like that. The app's palette is deliberately
 * without colour — every token in styles.css sits at chroma zero except the destructive red and the
 * success teal — so the default guidance produces something that reads as a foreign widget dropped
 * into the transcript rather than part of it.
 *
 * This is a prompt, so it is written for a model rather than for a person: concrete values it can
 * copy, and the few rules that are actually load-bearing.
 *
 * WHY THE COLOURS ARE LITERAL. The generated interface renders inside a sandboxed iframe with no
 * same-origin access to this app. It cannot reach the stylesheet, the theme class, or the CSS custom
 * properties the rest of the UI is built from, so anything it should match has to be written out
 * here in full. Referring it to `--muted-foreground` would produce an unstyled document.
 *
 * WHY prefers-color-scheme AND NOT THIS APP'S THEME. For the same reason: the iframe is a separate
 * document and cannot see which theme the person picked. `prefers-color-scheme` is the only signal
 * that crosses, so a generated interface follows the browser rather than the app's own switch. A
 * person who has overridden their OS theme in OpenBot will see a generated interface that disagrees
 * with the surface around it. That is a known limitation of the sandbox rather than something this
 * text can fix.
 *
 * WHY CHARTS, AND ONLY CHARTS, HAVE COLOUR (16 Dec 2026). This guide told a Bot to draw chart series
 * in steps of grey, after the app's own charts had moved to the design system's coloured series
 * (`chart-1` to `chart-5` in `tokens/src/scheme.ts`), so a Bot's charts came out grey beside the
 * app's coloured ones and people asked for colour. The series are written out as hex for the reason
 * above, in light and in dark, and `tokens/tests/html-guide-chart-colours.test.ts` holds them to the
 * scheme so they cannot drift again. Cards, buttons and headings stay neutral, by decision.
 *
 * WHY THE HOSTS ARE NAMED (16 Dec 2026). The frame a Bot's page runs in loads scripts and
 * stylesheets from a short list of CDNs and makes no network call, as Claude's artifacts do. This
 * guide had said any CDN loads, so a Bot could write a page that drew nothing. The hosts come from
 * the one list the frame's policy reads (`bot-page-sources.ts`), so the two can't drift.
 *
 * WHY IN SHARED. The browser hands it to the SDK as the design skill, and a run that is also offered
 * the native catalog reads it on request instead, as `read_guide('html')` (`bot-guides.ts`).
 */

/**
 * The one thing a Bot's page can't show however it is written: a picture, video or recording from
 * another website. The frame's policy refuses it (`img-src` and `media-src` are this OpenBot,
 * `data:` and `blob:`; `app/src/lib/copilot/sandboxed-frame.tsx`), so what the Bot meant as a photo
 * draws as an empty box with its description in a corner.
 *
 * WHY IT IS ITS OWN LINE (20 Dec 2026). A run offered the native catalog is not sent this guide, only
 * a line that says to read it (`HTML_GUIDE_POINTER`). A Bot that drew a page without reading it never
 * learned the frame refuses photos from the web, and drew a card of places whose every picture was an
 * empty grey box (OpenBot Cloud, 20 Dec, Claude Opus 5.5). Claude's artifacts run under the same
 * policy, and Claude is the one that knows it: it "embeds images as data URIs" because an image from
 * another server fails (code.claude.com/docs/en/artifacts, "Page constraints", read 20 Dec 2026).
 * So the limit travels in the pointer too, word for word, and both read it from here.
 *
 * THE LIMIT ALONE (20 Dec 2026). The pointer goes on every run, inside the prefix budget, so it
 * carries the one sentence a Bot can't draw around; how to draw around it (SVG, CSS, a data: URI)
 * stays in the guide, read when the Bot draws (`HTML_PICTURES_INSTEAD`).
 */
export const HTML_PICTURES_RULE =
  "Pictures, video and audio from other websites don't load.";

/** What a page does instead, said in the guide only, after the rule. */
const HTML_PICTURES_INSTEAD =
  "Draw with SVG or CSS, or embed a picture as a data: URI.";

export const HTML_DESIGN_GUIDE = `You are generating a self-contained interface that renders inside a sandboxed iframe in OpenBot's chat transcript. It must look like it belongs to OpenBot, not like a widget from somewhere else.

PALETTE. OpenBot is neutral by design. Use greys for structure and reserve colour for meaning.
- Light: background #fafafa, surface #ffffff, text #0a0a0a, muted text #636363, border #e5e5e5.
- Dark: background #0a0a0a, surface #171717, text #fafafa, muted text #a1a1a1, border rgba(255,255,255,0.10).
- Only two accents, and only when they carry meaning: #e7000b destructive and #009689 success in light, #ff6467 and #00bba7 in dark.
- Outside charts, never introduce a brand hue, gradient, or coloured header. A purple or blue accent on a card, button or heading is wrong here.

CHARTS. Charts are where colour goes. Colour bars, lines, wedges and points with OpenBot's chart series, in this order, one colour per series: light #1949c5, #cd7d04, #049d7b, #ba0135, #7b65ef; dark #3a70ee, #f79807, #03f4c0, #de3951, #aaa4ff. A chart with one series uses the first. Never colour a chart in steps of grey. Keep axes, gridlines and labels in the muted greys above, and still label series directly where you can.

TYPE. font-family: Inter, ui-sans-serif, system-ui, sans-serif. Body 14px/1.5. Headings 15-16px, weight 600, no letter-spacing tricks. Numerals in tables and metrics: font-variant-numeric: tabular-nums.

SHAPE AND SPACING. border-radius: 0.625rem on cards, 0.5rem on controls, 0.375rem on small chips. 1px solid borders, never a drop shadow for elevation. Pad containers 12-16px. Space stacked blocks 8-12px.

DARK MODE IS REQUIRED. Define the light palette first, then override inside @media (prefers-color-scheme: dark). Set an explicit background and colour on body — the iframe paints on nothing, so a transparent body shows through wrongly.

LAYOUT. Assume a narrow column: roughly 320-680px wide, inside a chat message. Design for the narrow case first and let it grow. Never set a fixed pixel width on the outermost element; use max-width: 100%, flexbox or grid, and box-sizing: border-box everywhere. Anything wide — a table, a chart, a code block — scrolls inside its own container with overflow-x: auto. The page itself must never scroll sideways.

HONESTY ABOUT DATA. You have no access to this deployment's data. Every number you render is one you were given or one you made up, so never present an invented figure as a reading from OpenBot. If you are illustrating rather than reporting, label it as an example on the interface itself.

MECHANICS.
- Keep it self-contained: inline the CSS and the JS. <script> and <link rel="stylesheet"> tags load only from these CDNs: ${LIBRARY_HOSTS}. Chart.js, D3 and similar are available from them when a chart genuinely needs one; prefer plain SVG or CSS for anything simple. Fonts load from Google Fonts (${FONT_HOSTS}). Anything from another host is refused.
- No network calls. fetch, XMLHttpRequest, WebSocket, EventSource and sendBeacon fail for every address, this deployment included, so put the data in the page.
- ${HTML_PICTURES_RULE} ${HTML_PICTURES_INSTEAD}
- Guard every read of browser storage in try/catch. It throws outright in some contexts.
- Interactive controls need a visible focus ring, real button elements, and hit targets of at least 32px.
- Prefer one clear interface over a dashboard of panels. A single legible chart beats four cramped ones.`;
