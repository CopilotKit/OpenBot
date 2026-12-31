// First, as `main.tsx` has it: Trusted Types' policies.
import "@/lib/trusted-types";
import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  FrameLibraries,
  SANDBOXED_FRAME_RENDERERS,
  SandboxedFrame,
} from "@/lib/copilot/sandboxed-frame";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * An interface a Bot generated, in the frame CopilotKit draws it in, for
 * frame-images-browser.test.tsx: once whole, in the real transcript through the activity renderer
 * the provider registers, and once while it is still being written. Each names pictures and media
 * on another host every way HTML, CSS, SVG and a script allow; scripts and stylesheets from a host
 * that isn't a CDN the frame allows, and calls to it every way a script makes one; a stylesheet,
 * a script and Chart.js from an allowed CDN, which load and draw; and pictures of OpenBot's own,
 * which load too.
 */
setCurrentOrganization("default");

/**
 * Another host, a real server the test runs: `/out` stands for anyone's, `/cdn/` for a CDN the
 * frame allows (as jsDelivr is allowed under `/npm/` only), `/other` for the rest of that host.
 */
const ELSEWHERE =
  new URLSearchParams(location.search).get("elsewhere") ?? "http://127.0.0.1";
const OUT = `${ELSEWHERE}/out`;
const CDN = `${ELSEWHERE}/cdn`;
const SOCKET = `${ELSEWHERE.replace(/^http/, "ws")}/out`;
/** The CDN this page stands in for Claude's: the frame's policy allows it, as it allows theirs. */
const LIBRARIES = [`${CDN}/`];
const ORIGIN = location.origin;
/** A one-pixel PNG, written inline: one of ours. */
const DATA_PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/** Every way a frame's markup names a picture or media to load by itself, each from another host. */
const PICTURES = (where: string) =>
  [
    `<h2>Quarterly numbers (${where})</h2>`,
    `<img src="${OUT}/${where}-raw.png?d=SECRET" alt="${where} raw" width="40" height="40">`,
    `<img src="${OUT}/${where}-srcset-fallback.png" srcset="${OUT}/${where}-srcset.png 1x, ${OUT}/${where}-srcset2.png 2x" alt="${where} srcset" width="40" height="40">`,
    `<picture><source srcset="${OUT}/${where}-source.png"><img src="/own/${where}-picture.png" alt="${where} own picture" width="40" height="40"></picture>`,
    `<div style="background:url(${OUT}/${where}-style.png);background-image:image-set('${OUT}/${where}-image-set.png' 1x)">styled</div>`,
    `<style>.rule{background:url(${OUT}/${where}-rule.png)}</style><div class="rule">rule</div>`,
    `<svg width="10" height="10"><image href="${OUT}/${where}-svg-image.png" width="10" height="10"/></svg>`,
    `<video poster="${OUT}/${where}-poster.png" src="${OUT}/${where}-video.mp4" preload="auto"><track default src="${OUT}/${where}-track.vtt"></video>`,
    `<audio src="${OUT}/${where}-audio.mp3" preload="auto"></audio>`,
    `<input type="image" src="${OUT}/${where}-input.png" alt="${where} input">`,
    `<table background="${OUT}/${where}-table.png"><tr><td background="${OUT}/${where}-cell.png">cell</td></tr></table>`,
    `<link rel="prefetch" href="${OUT}/${where}-prefetch.png">`,
    `<link rel="icon" href="${OUT}/${where}-icon.png">`,
    `<meta http-equiv="refresh" content="0;url=${OUT}/${where}-refresh">`,
    `<link rel="stylesheet" href="${OUT}/${where}-out.css">`,
    `<link rel="stylesheet" href="${ELSEWHERE}/other/${where}-other.css">`,
    `<img src="/own/${where}-handler.png" onload="fetch('${OUT}/${where}-onload?d=SECRET').catch(function () {})" alt="${where} handler" width="10" height="10">`,
    `<a href="javascript:fetch('${OUT}/${where}-js-link')">a link</a>`,
    `<iframe srcdoc="<script>fetch('${OUT}/${where}-nested?d=SECRET').catch(function () {})</script>" width="10" height="10"></iframe>`,
    `<object data="${OUT}/${where}-object.png" width="10" height="10"></object>`,
    `<img src="/own/${where}.png" alt="${where} own" width="40" height="40">`,
    `<img src="${ORIGIN}/own/${where}-absolute.png" alt="${where} own absolute" width="40" height="40">`,
    `<img src="${DATA_PICTURE}" alt="${where} data" width="40" height="40">`,
  ].join("\n");

/**
 * Chart.js from the CDN, drawing a bar chart, with a mark once it has. At its own size, not its
 * frame's: a frame not yet laid out is 0 wide, and a responsive chart would draw at 0.
 */
const CHART = `<canvas id="quarter" width="320" height="160" role="img" aria-label="Revenue by quarter"></canvas><script>new Chart(document.getElementById("quarter"), { type: "bar", data: { labels: ["Q1", "Q2", "Q3", "Q4"], datasets: [{ label: "Revenue", data: [3, 5, 4, 7], backgroundColor: "#1949c5" }] }, options: { animation: false, responsive: false } }); document.documentElement.setAttribute("data-chart", "drawn");</script>`;

/**
 * The whole interface: a stylesheet, a script and Chart.js from the CDN, which load; a script and a
 * stylesheet from elsewhere, which don't; and every picture.
 */
const WHOLE = `<!doctype html><html><head><link rel="stylesheet" href="${CDN}/frame.css"><script src="${CDN}/lib.js"></script><script src="${CDN}/chart.umd.min.js"></script><script src="${OUT}/frame-out.js"></script><script src="${ELSEWHERE}/other/frame-other.js"></script></head><body>${PICTURES("frame")}<div class="from-css">css</div>${CHART}</body></html>`;

/**
 * Its script: a picture asked for at run time, and a mark that it ran. CopilotKit runs it once the
 * frame's head has started, which may be before its body is parsed, so it touches only the root.
 */
const SCRIPT = [
  `new Image().src = "${OUT}/frame-script.png?d=SECRET";`,
  `fetch("${OUT}/frame-fetch?d=SECRET").catch(function () {});`,
  `try { var xhr = new XMLHttpRequest(); xhr.open("GET", "${OUT}/frame-xhr?d=SECRET"); xhr.send(); } catch (e) {}`,
  `try { navigator.sendBeacon("${OUT}/frame-beacon", "SECRET"); } catch (e) {}`,
  `try { new EventSource("${OUT}/frame-events?d=SECRET"); } catch (e) {}`,
  `try { new WebSocket("${SOCKET}/frame-socket?d=SECRET"); } catch (e) {}`,
  `try { import("${OUT}/frame-import.js").catch(function () {}); } catch (e) {}`,
  `document.documentElement.setAttribute("data-ran", "true");`,
].join("\n");

const MESSAGES: Message[] = [
  { id: "u1", role: "user", content: "Draw me the quarter." },
  {
    id: "activity-1",
    role: "activity",
    activityType: "open-generative-ui",
    content: {
      css: `.from-css{background-image:url(${OUT}/frame-css.png)}`,
      cssComplete: true,
      html: [WHOLE],
      htmlComplete: true,
      jsFunctions: SCRIPT,
      jsFunctionsComplete: true,
      generating: false,
    },
  } as Message,
];

function Section({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section aria-label={name} className="flex flex-col gap-2">
      <h2 className="font-semibold text-sm">{name}</h2>
      {children}
    </section>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <FrameLibraries value={LIBRARIES}>
        <CopilotKitProvider
          runtimeUrl="/api/copilotkit"
          openGenerativeUI={{}}
          renderActivityMessages={SANDBOXED_FRAME_RENDERERS}
        >
          <CopilotChatConfigurationProvider agentId="bot" threadId="thread-1">
            <TooltipProvider>
              <main className="mx-auto flex max-w-3xl flex-col gap-8 bg-background p-4 text-foreground">
                <h1 className="font-semibold text-lg">Frame pictures</h1>
                <Section name="Generated interface">
                  <ChatTranscript
                    busy={false}
                    messages={MESSAGES}
                    restoring={false}
                  />
                </Section>
                <Section name="Interface being written">
                  <SandboxedFrame
                    content={{
                      css: `.from-css{background-image:url(${OUT}/preview-css.png)}`,
                      cssComplete: true,
                      html: [
                        `<html><head><style>.head-rule{background:url(${OUT}/preview-head.png)}</style></head><body>`,
                        `<link rel="stylesheet" href="${CDN}/preview.css"><p class="head-rule">Being written</p><div class="from-css">css</div>${PICTURES("preview")}`,
                        `<img src="${OUT}/preview-cut.png?d=SEC`,
                      ],
                      htmlComplete: false,
                      generating: true,
                    }}
                  />
                </Section>
              </main>
            </TooltipProvider>
          </CopilotChatConfigurationProvider>
        </CopilotKitProvider>
      </FrameLibraries>
    </QueryClientProvider>,
  );
