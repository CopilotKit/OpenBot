import type { Message } from "@ag-ui/core";
import type {
  DashboardContent,
  DocumentContent,
  SheetContent,
  SlidesContent,
} from "@openbot/shared/artifacts/kinds";
import type { ComponentType, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ArtifactKindView } from "@/components/artifacts/kinds";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OPENBOT_UI } from "@/lib/copilot/a2ui";

/**
 * Everything a Bot draws that can name a picture or a page on another host, each with every way of
 * naming one, for web-images-browser.test.tsx: a reply in the conversation, a document, a deck, a
 * sheet, a dashboard, an SVG and a Mermaid diagram, and the interface components a Bot draws (A2UI).
 * Each section also has a picture of OpenBot's own (its own address, an artifact's stored asset, a
 * `data:` address), which loads at once.
 *
 * Every address on another host is on `outside.test`, named for where it appears, so the test can
 * say which one was asked for.
 */

const OUT = "https://outside.test";
const ASSET = "a".repeat(64);
/** A one-pixel PNG, written inline: one of ours. */
const DATA_PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/** Every HTML element and attribute that loads something by itself, each from `outside.test`. */
const EVERY_VECTOR = (where: string) =>
  [
    `<img src="${OUT}/${where}-raw.png?d=SECRET" alt="${where} raw">`,
    `<img src="${OUT}/${where}-srcset-fallback.png" srcset="${OUT}/${where}-srcset.png 1x, ${OUT}/${where}-srcset2.png 2x" alt="${where} srcset">`,
    `<picture><source srcset="${OUT}/${where}-source.png"><img src="/own/${where}-picture.png" alt="${where} own picture"></picture>`,
    `<div style="background:url(${OUT}/${where}-style.png);background-image:image-set('${OUT}/${where}-image-set.png' 1x)">styled</div>`,
    `<div style="background:\\75 rl(${OUT}/${where}-escaped.png)">escaped</div>`,
    `<style>@import url(${OUT}/${where}-import.css); .x{background:url(${OUT}/${where}-rule.png)}</style>`,
    `<svg width="10" height="10"><image href="${OUT}/${where}-svg-image.png" width="10" height="10"/><use href="${OUT}/${where}-sprite.svg#a"/><use xlink:href="${OUT}/${where}-xlink.svg#a"/></svg>`,
    `<video poster="${OUT}/${where}-poster.png" src="${OUT}/${where}-video.mp4"><track src="${OUT}/${where}-track.vtt"></video>`,
    `<audio src="${OUT}/${where}-audio.mp3"></audio>`,
    `<iframe src="${OUT}/${where}-frame.html"></iframe>`,
    `<embed src="${OUT}/${where}-embed.swf">`,
    `<object data="${OUT}/${where}-object.svg"></object>`,
    `<input type="image" src="${OUT}/${where}-input.png" alt="${where} input">`,
    `<link rel="stylesheet" href="${OUT}/${where}-link.css">`,
    `<table background="${OUT}/${where}-table.png"><tr><td background="${OUT}/${where}-cell.png">cell</td></tr></table>`,
    `<img src="/own/${where}.png" alt="${where} own">`,
    `<img src="${DATA_PICTURE}" alt="${where} data">`,
  ].join("\n");

const REPLY = [
  "Here is the quarter, with the chart.",
  "",
  `![Revenue chart](${OUT}/chat-markdown.png?q=SECRET)`,
  "",
  `![Our chart](/own/chat-markdown.png)`,
  "",
  `[A link to the source](${OUT}/chat-link)`,
  "",
  EVERY_VECTOR("chat"),
].join("\n");

const MESSAGES: Message[] = [
  { id: "u1", role: "user", content: "How did the quarter go?" },
  { id: "a1", role: "assistant", content: REPLY },
];

const MERMAID = [
  "flowchart LR",
  `  A@{ img: "${OUT}/mermaid-image.png?d=SECRET", label: "Logo", pos: "t", w: 60, h: 60, constraint: "on" }`,
  "  B[Plan] --> A",
  // Mermaid reads a `:` in a style as the next property, so an address in one has no scheme.
  "  C[Budget] --> A",
  "  style C stroke:#888,fill:url(//outside.test/mermaid-style.png)",
].join("\n");

const DOCUMENT: DocumentContent = {
  markdown: [
    "# Office move",
    "",
    `![Floor plan](${OUT}/document-markdown.png?d=SECRET)`,
    "",
    `![Stored plan](asset:${ASSET})`,
    "",
    `![Inline plan](${DATA_PICTURE})`,
    "",
    EVERY_VECTOR("document"),
    "",
    "```mermaid",
    MERMAID,
    "```",
  ].join("\n"),
};

const DECK: SlidesContent = {
  slides: [
    {
      layout: "title-body",
      blocks: [
        { type: "title", text: "Partner map" },
        { type: "image", src: `${OUT}/deck-image.png`, alt: "Partner map" },
        { type: "image", src: `asset:${ASSET}`, alt: "Stored map" },
        { type: "html", html: EVERY_VECTOR("deck") },
      ],
    },
  ],
};

const SHEET: SheetContent = {
  sheets: [
    {
      name: "Deals",
      columns: [
        { key: "account", label: "Account", type: "text" },
        { key: "link", label: "CRM", type: "link" },
      ],
      rows: [["Contoso", `${OUT}/sheet-link`]],
    },
  ],
};

const DASHBOARD: DashboardContent = {
  datasets: {},
  widgets: [
    {
      id: "note",
      type: "text",
      title: "Notes",
      text: `![Team photo](${OUT}/dashboard-markdown.png)\n\n<img src="${OUT}/dashboard-raw.png" alt="dashboard raw">`,
    },
  ],
} as unknown as DashboardContent;

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 120 60" width="240" height="120">
  <style>@import url(${OUT}/svg-import.css); .b{fill:url(${OUT}/svg-rule.png)}</style>
  <defs><linearGradient id="g"><stop offset="0" stop-color="#0b5fff"/><stop offset="1" stop-color="#00a676"/></linearGradient></defs>
  <rect width="120" height="60" fill="url(#g)"/>
  <image href="${OUT}/svg-image.png?d=SECRET" x="0" y="0" width="20" height="20"/>
  <image xlink:href="${OUT}/svg-xlink.png" x="20" y="0" width="20" height="20"/>
  <use href="${OUT}/svg-sprite.svg#a"/>
  <rect class="b" x="40" width="20" height="20" style="fill:url(${OUT}/svg-style.png)"/>
  <image href="/own/svg.png" x="60" y="0" width="20" height="20"/>
  <text x="4" y="50" font-size="10">Flow</text>
</svg>`;

/** The interface components a Bot draws, as OpenBot registers them. */
function A2UI() {
  const draw = (name: string, props: Record<string, unknown>): ReactNode => {
    const Component = OPENBOT_UI.components.get(name)?.component as
      | ComponentType<Record<string, unknown>>
      | undefined;
    return Component ? <Component {...props} /> : null;
  };
  return (
    <div className="flex flex-col gap-4">
      {draw("Image", {
        url: `${OUT}/a2ui-image.png?d=SECRET`,
        description: "A2UI picture",
      })}
      {draw("Image", { url: "/own/a2ui.png", description: "A2UI own" })}
      {draw("EntityCard", {
        title: "Harbour Hotel",
        image: `${OUT}/a2ui-entity.png`,
        badge: { label: "New", color: `url(${OUT}/a2ui-badge.png)` },
      })}
      {draw("ImageGrid", {
        images: [
          { url: `${OUT}/a2ui-grid-1.png`, description: "Grid one" },
          { url: DATA_PICTURE, description: "Grid two" },
        ],
      })}
      {draw("Video", {
        url: `${OUT}/a2ui-video.mp4`,
        posterUrl: `${OUT}/a2ui-poster.png`,
        title: "Launch video",
      })}
      {draw("AudioPlayer", {
        url: `${OUT}/a2ui-audio.mp3`,
        description: "Call recording",
      })}
      {draw("HtmlView", {
        html: `<p>Inside a frame</p><img src="${OUT}/a2ui-htmlview.png" alt="frame"><link rel="dns-prefetch" href="//outside.test"><meta http-equiv="refresh" content="0;url=${OUT}/a2ui-refresh"><img src="${DATA_PICTURE}" alt="frame own">`,
        height: 80,
        title: "HTML view",
      })}
    </div>
  );
}

function Section({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section aria-label={name} className="flex flex-col gap-2">
      <h2 className="font-semibold text-sm">{name}</h2>
      {children}
    </section>
  );
}

const resolveAsset = (sha: string) => `/api/artifacts/art_1/assets/${sha}`;

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <TooltipProvider>
      <main className="mx-auto flex max-w-3xl flex-col gap-8 bg-background p-4 text-foreground">
        <h1 className="font-semibold text-lg">Web pictures</h1>
        <Section name="Conversation">
          <ChatTranscript messages={MESSAGES} restoring={false} />
        </Section>
        <Section name="Document">
          <ArtifactKindView
            content={DOCUMENT}
            kind="document"
            mode="view"
            resolveAsset={resolveAsset}
          />
        </Section>
        <Section name="Deck">
          <ArtifactKindView
            content={DECK}
            kind="slides"
            mode="view"
            resolveAsset={resolveAsset}
          />
        </Section>
        <Section name="Sheet">
          <ArtifactKindView content={SHEET} kind="sheet" mode="view" />
        </Section>
        <Section name="Dashboard">
          <ArtifactKindView content={DASHBOARD} kind="dashboard" mode="view" />
        </Section>
        <Section name="SVG diagram">
          <ArtifactKindView
            content={{ format: "svg", source: SVG }}
            kind="diagram"
            mode="view"
          />
        </Section>
        <Section name="Mermaid diagram">
          <ArtifactKindView
            content={{ format: "mermaid", source: MERMAID }}
            kind="diagram"
            mode="view"
          />
        </Section>
        <Section name="Interface">
          <A2UI />
        </Section>
      </main>
    </TooltipProvider>,
  );
