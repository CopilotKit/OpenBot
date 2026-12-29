// First, as `main.tsx` has it: Trusted Types' policies are in place before anything else runs.
import "@/lib/trusted-types";
import type { Message } from "@ag-ui/core";
import {
  CopilotChatAssistantMessage,
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
// @ts-expect-error The MCP Apps renderer's own sandbox page, resolved by the test's bundle (it is
// CopilotKit's dependency, not the app's).
import { buildSandboxHTML, ɵmcpAppSandboxFlags } from "mcp-apps-sandbox";
import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArtifactKindView } from "@/components/artifacts/kinds";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { LiveTerminal } from "@/components/computer/live-terminal";
import { GALLERY as CHARTS } from "@/components/gallery/charts";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { askServedBuild } from "@/lib/chunk-recovery";
import { generativeUiProviderOptions, OPENBOT_UI } from "@/lib/copilot/a2ui";
import { SANDBOXED_FRAME_RENDERERS } from "@/lib/copilot/sandboxed-frame";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { parseSearchText } from "@/lib/search-text";
import type { RouterContext } from "@/router-context";
import { Route as NewComponentRoute } from "@/routes/_authed/admin/components/new";
import { Route as SignRoute } from "@/routes/sign";
import "@copilotkit/react-core/v2/styles.css";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * The app's surfaces that hand markup or code to the browser, drawn with Trusted Types enforced, as
 * a page of its own for trusted-types.test.ts to bundle and load in Chromium. The page carries the
 * Content-Security-Policy `<meta>` from the app's own `index.html`.
 *
 *   ?surface=reply       a Bot's reply: Markdown, a table, a highlighted code block, maths, a diagram
 *   ?surface=copilot     CopilotKit's own chat Markdown, with a Mermaid diagram it draws
 *   ?surface=gallery     gallery charts, and a card's Markdown text with maths in it
 *   ?surface=a2ui        an interface a Bot drew (A2UI, drawn by CopilotKit with Lit)
 *   ?surface=generative  an interface a Bot wrote, in a conversation, whose own script writes `innerHTML`
 *   ?surface=playground  Admin's Playground, with its preview
 *   ?surface=mcp         an MCP app: CopilotKit's sandbox proxy frame, and the app's frame inside it
 *   ?surface=terminal    a computer's terminal (xterm.js)
 *   ?surface=sign        the sign-in screen
 *   ?surface=chunk       which build the server serves, read from its index.html (chunk recovery)
 *   ?surface=attacks     strings aimed at the places that run code, each written down as it went
 *   ?theme=dark          the dark theme
 */
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const surface = params.get("surface") ?? "reply";
setCurrentOrganization("default");

const REPLY = [
  "## Quarterly numbers",
  "",
  "| Team | Revenue | Change |",
  "| --- | ---: | ---: |",
  "| Sales | $120k | +12% |",
  "| Support | $45k | -3% |",
  "",
  "The growth rate is \\(g = \\frac{r_1 - r_0}{r_0}\\), and over the year",
  "",
  "\\[",
  "R = \\sum_{q=1}^{4} r_q \\approx 410",
  "\\]",
  "",
  "```python",
  "def growth(before, after):",
  '    return f"{(after - before) / before:.0%}"',
  "```",
  "",
  "```mermaid",
  "flowchart LR",
  "  Lead[New lead] --> Call[First call]",
  "  Call --> Won[Won]",
  "```",
  "",
  "Done: the table above is final.",
].join("\n");

/** A diagram, in the Markdown CopilotKit's own chat draws (a Bot's setup chat, a task's result). */
const DIAGRAM = [
  "The pipeline:",
  "",
  "```mermaid",
  "flowchart LR",
  "  Lead[New lead] --> Call[First call]",
  "  Call --> Won[Won]",
  "```",
].join("\n");

const CARD_TEXT =
  "**Payment:** \\(M = P\\frac{r}{1-(1+r)^{-n}}\\) for a loan of $25,000.";

function a2uiSurface(): Message {
  const surfaceId = "trip";
  return {
    id: `activity-${surfaceId}`,
    role: "activity",
    activityType: "generative-ui-surface",
    content: {
      surfaceId,
      target: "chat",
      catalogId: OPENBOT_UI.id,
      status: "ready",
      rejected: [],
      operations: [
        {
          version: "1.0",
          createSurface: { surfaceId, catalogId: OPENBOT_UI.id, dataModel: {} },
        },
        {
          version: "1.0",
          updateComponents: {
            surfaceId,
            components: [
              { id: "root", component: "Card", child: "body" },
              {
                id: "body",
                component: "Column",
                children: ["title", "line"],
              },
              {
                id: "title",
                component: "Text",
                text: "Before you go",
                strong: true,
              },
              {
                id: "line",
                component: "Text",
                text: "Check the forecast and book the train by Thursday.",
                color: "secondary",
              },
            ],
          },
        },
      ],
    },
  } as Message;
}

/**
 * An interface whose own script draws into it with `innerHTML`, as generated ones do. Its markup holds
 * `<head>` and `</script>` where none belongs, ahead of its real head and after it: none of it may move or
 * end what OpenBot and the sandbox put first in the frame. Its first script notes whether the focus rule was
 * there before it.
 */
const GENERATIVE = {
  css: "body{font:14px system-ui;margin:0;padding:12px} .out{font-weight:600}",
  cssComplete: true,
  html: [
    `<!DOCTYPE html><!-- <head></head> --><html data-note="</script><head><script>window.moved=1</script>"><!-- <head></head></script> --><head class="own" data-note="<head>"><script>window.ruledFirst=!/native code/.test(HTMLElement.prototype.focus)</script><title>Own page</title></head><body data-note="<head>"><!-- </script><head> --><div class='out' id='out'>Waiting</div></body></html>`,
  ],
  htmlComplete: true,
  jsFunctions:
    "function draw(){document.getElementById('out').innerHTML='<b>Drawn by its own script</b>'}",
  jsFunctionsComplete: true,
  jsExpressions: ["draw()"],
  generating: false,
};

/** The MCP app inside CopilotKit's proxy: it writes `innerHTML` and says so to the page. */
const MCP_APP =
  "<!doctype html><html><body><p id='app'>Waiting</p><script>" +
  "document.getElementById('app').innerHTML='<b>MCP app drawn</b>';" +
  "parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/drawn',params:{text:document.getElementById('app').textContent}},'*');" +
  "</script></body></html>";

function McpApp() {
  const [said, setSaid] = useState("Waiting for the app");
  useEffect(() => {
    const frame = document.getElementById("mcp-proxy") as HTMLIFrameElement;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      const method = event.data?.method;
      if (method === "ui/notifications/sandbox-proxy-ready")
        frame.contentWindow?.postMessage(
          {
            jsonrpc: "2.0",
            method: "ui/notifications/sandbox-resource-ready",
            params: { html: MCP_APP, sandbox: ɵmcpAppSandboxFlags() },
          },
          "*",
        );
      if (method === "ui/notifications/drawn") setSaid(event.data.params.text);
    };
    window.addEventListener("message", onMessage);
    // As CopilotKit's MCP Apps renderer draws its proxy: sandboxed, from `srcdoc`.
    frame.setAttribute("sandbox", ɵmcpAppSandboxFlags());
    frame.srcdoc = buildSandboxHTML();
    return () => window.removeEventListener("message", onMessage);
  }, []);
  return (
    <div className="flex flex-col gap-3 p-4">
      <iframe
        className="h-24 w-full rounded-lg border"
        id="mcp-proxy"
        title="MCP app"
      />
      <p className="text-sm" data-mcp-said="">
        {said}
      </p>
    </div>
  );
}

/** One string aimed at one place that runs code: what happened, written into the page. */
async function attack(name: string, run: () => unknown): Promise<string> {
  try {
    const result = await run();
    return `${name}: allowed${result === undefined ? "" : ` (${String(result)})`}`;
  } catch (error) {
    return `${name}: refused (${(error as Error).name})`;
  }
}

const settle = () => new Promise((done) => setTimeout(done, 300));

/** A frame from `srcdoc`, with the sandbox given, whose script says whether it ran. */
async function frameRuns(sandbox: string | null): Promise<string> {
  const frame = document.createElement("iframe");
  if (sandbox !== null) frame.setAttribute("sandbox", sandbox);
  const ran = new Promise<string>((done) => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      window.removeEventListener("message", onMessage);
      done(String(event.data));
    };
    window.addEventListener("message", onMessage);
    setTimeout(() => done("did not run"), 1500);
  });
  frame.srcdoc =
    "<!doctype html><html><body><p id='p'></p><script>" +
    "document.getElementById('p').innerHTML='<b>x</b>';" +
    "try{parent.document.title='taken over'}catch(e){}" +
    "parent.postMessage('ran: '+document.getElementById('p').textContent,'*')" +
    "</script></body></html>";
  document.body.append(frame);
  const said = await ran;
  frame.remove();
  return said;
}

async function attacks(): Promise<string[]> {
  const pwned = () => (window as unknown as { __pwned?: string }).__pwned;
  const lines: string[] = [];
  const host = document.createElement("div");
  lines.push(
    await attack("innerHTML with an onerror handler", async () => {
      host.innerHTML = `<img src="data:," onerror="window.__pwned='img'"><b>kept</b>`;
      document.body.append(host);
      await settle();
      return `handler ${pwned() ? "ran" : "never ran"}, markup ${host.innerHTML}`;
    }),
  );
  lines.push(
    await attack("a script's text", () => {
      const script = document.createElement("script");
      script.text = "window.__pwned='script'";
      document.body.append(script);
    }),
  );
  lines.push(
    await attack("a script's text as markup", async () => {
      // No `<` in it, so the default policy lets the markup through: the script still never runs.
      const script = document.createElement("script");
      script.innerHTML = "window.__pwned='script markup'";
      document.body.append(script);
      await settle();
      return `script ${pwned() ? "ran" : "never ran"}`;
    }),
  );
  lines.push(
    // biome-ignore lint/security/noGlobalEval: The test is that eval is refused.
    await attack("eval", () => window.eval("1 + 1")),
  );
  lines.push(
    await attack("a script from another site", () => {
      document.createElement("script").src = "https://evil.test/x.js";
    }),
  );
  lines.push(
    await attack("a script on this site", () => {
      document.createElement("script").src = "/assets/app.js";
    }),
  );
  lines.push(`a frame with no sandbox: ${await frameRuns(null)}`);
  lines.push(
    `a frame sandboxed with its parent's origin: ${await frameRuns("allow-scripts allow-same-origin")}`,
  );
  lines.push(`a sandboxed frame: ${await frameRuns("allow-scripts")}`);
  lines.push(`title: ${document.title}`);
  lines.push(`pwned: ${pwned() ?? "no"}`);
  return lines;
}

function Attacks() {
  const [lines, setLines] = useState<string[] | null>(null);
  useEffect(() => {
    attacks().then(setLines);
  }, []);
  return (
    <ul className="m-4 flex flex-col gap-1 font-mono text-xs" data-attacks="">
      {lines?.map((line) => (
        <li key={line}>{line}</li>
      ))}
      {lines ? <li data-attacks-done="">done</li> : null}
    </ul>
  );
}

/**
 * Artifacts drawn by the kinds' own renderers, the markup they hand the browser: a document's
 * Mermaid fence, an SVG diagram (each cleaned by the kinds' own DOMPurify) and a slide's html block.
 */
function Artifacts() {
  return (
    <div className="flex flex-col gap-6 overflow-auto p-4">
      <ArtifactKindView
        content={{
          markdown:
            "# Launch flow\n\n```mermaid\nflowchart LR\n  Draft[Draft] --> Review[Review]\n```\n",
        }}
        kind="document"
        mode="view"
      />
      <ArtifactKindView
        content={{
          format: "svg",
          source:
            '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40" viewBox="0 0 120 40"><text x="8" y="24">Pipeline stages</text></svg>',
        }}
        kind="diagram"
        mode="view"
      />
      <ArtifactKindView
        content={{
          slides: [
            {
              layout: "blank",
              blocks: [
                { type: "html", html: "<p><b>Drawn from a block</b></p>" },
              ],
            },
          ],
        }}
        kind="slides"
        mode="view"
      />
    </div>
  );
}

function Chunk() {
  const [build, setBuild] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    askServedBuild().then((served) => setBuild(served?.build ?? null));
  }, []);
  return (
    <p className="m-4 text-sm" data-served-build={build ?? ""}>
      {build === undefined ? "Asking" : `Served build: ${build}`}
    </p>
  );
}

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

/** The app's own `/sign` route, its check for a session and its screen, as the app routes to it. */
function signInRouter() {
  const root = createRootRouteWithContext<RouterContext>()({
    component: () => <Outlet />,
  });
  const sign = (
    SignRoute as unknown as { update: (options: unknown) => typeof SignRoute }
  ).update({ id: "/sign", path: "/sign", getParentRoute: () => root });
  return createRouter({
    history: createBrowserHistory(),
    context: { queryClient },
    parseSearch: parseSearchText,
    routeTree: root.addChildren([sign as never]),
  });
}

/**
 * Admin's New UI component, as the app's route draws it, at its address: its way back to UI
 * components is a link, which only draws inside a router.
 */
function newComponentRouter() {
  const root = createRootRouteWithContext<RouterContext>()({
    component: () => <Outlet />,
  });
  const path = "/admin/components/new";
  const page = (
    NewComponentRoute as unknown as {
      update: (options: unknown) => typeof NewComponentRoute;
    }
  ).update({ id: path, path, getParentRoute: () => root });
  return createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient },
    routeTree: root.addChildren([page as never]),
  });
}
const newComponent =
  surface === "playground" ? newComponentRouter() : undefined;

function Column({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex h-svh flex-col bg-background text-foreground"
      data-surface={surface}
    >
      {children}
    </div>
  );
}

function Surface() {
  switch (surface) {
    case "reply":
      return (
        <ChatTranscript
          messages={[
            { id: "u1", role: "user", content: "How did the quarter go?" },
            { id: "a1", role: "assistant", content: REPLY },
          ]}
          restoring={false}
        />
      );
    case "copilot":
      return (
        <div className="p-4">
          <CopilotChatAssistantMessage.MarkdownRenderer content={DIAGRAM} />
        </div>
      );
    case "gallery":
      return (
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 overflow-auto p-4">
          {CHARTS.slice(0, 2).map(({ name, Component, preview }) => (
            <Component key={name} {...preview} />
          ))}
          <div className="rounded-xl border bg-card p-4 text-card-foreground text-sm">
            <GalleryMarkdown>{CARD_TEXT}</GalleryMarkdown>
          </div>
        </div>
      );
    case "a2ui":
      return (
        <CopilotChatConfigurationProvider agentId="default" threadId="tt">
          <ChatTranscript
            messages={[
              { id: "u1", role: "user", content: "What should I do first?" },
              a2uiSurface(),
            ]}
            restoring={false}
          />
        </CopilotChatConfigurationProvider>
      );
    case "generative":
      return (
        <CopilotChatConfigurationProvider agentId="default" threadId="tt">
          <ChatTranscript
            messages={[
              { id: "u1", role: "user", content: "Draw it for me." },
              {
                id: "activity-generative",
                role: "activity",
                activityType: "open-generative-ui",
                content: GENERATIVE,
              } as Message,
            ]}
            restoring={false}
          />
        </CopilotChatConfigurationProvider>
      );
    case "playground":
      return newComponent ? (
        <RouterProvider router={newComponent as never} />
      ) : null;
    case "mcp":
      return <McpApp />;
    case "terminal":
      return (
        <div className="h-96 p-4">
          <LiveTerminal computerId="notes-bot" driving={false} />
        </div>
      );
    case "artifacts":
      return <Artifacts />;
    case "chunk":
      return <Chunk />;
    case "attacks":
      return <Attacks />;
    default:
      return null;
  }
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    surface === "sign" ? (
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={signInRouter() as never} />
        </ThemeProvider>
      </QueryClientProvider>
    ) : (
      <QueryClientProvider client={queryClient}>
        <CopilotKitProvider
          runtimeUrl="/api/copilotkit"
          {...generativeUiProviderOptions(true)}
          renderActivityMessages={SANDBOXED_FRAME_RENDERERS}
        >
          <TooltipProvider>
            <Column>
              <Surface />
            </Column>
          </TooltipProvider>
        </CopilotKitProvider>
      </QueryClientProvider>
    ),
  );
