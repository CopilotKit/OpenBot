import { z } from "zod";
import {
  type BridgeHost,
  createBridgeHost,
  createCapabilityRegistry,
} from "@/lib/artifacts/bridge";

/**
 * OpenBot's side of the bridge on a page of its own, for artifact-bridge-browser.test.ts to load in
 * Chromium: the real host, with a registry of test capabilities, recording everything the host
 * tells its viewer in `window.__events`.
 *
 *   __mount(name, src)    a sandboxed frame named `name` at `src`, with a bridge to it
 *   __mountAsViewer(name, src)   the same, opening its links as the viewer does (window.open)
 *   __plain(name, src)    a sandboxed frame with no bridge: another frame on the same page
 *   __destroy(name)       end that frame's bridge
 */
type Event =
  | { frame: string; type: "ready" }
  | { frame: string; type: "resize"; height: number }
  | {
      frame: string;
      type: "error";
      kind: string;
      message: string;
      stack?: string;
    }
  | { frame: string; type: "openLink"; url: string };

type Page = Window & {
  __events: Event[];
  __aborted: number;
  __hosts: Record<string, BridgeHost>;
  __mount: (name: string, src: string) => void;
  __mountAsViewer: (name: string, src: string) => void;
  __plain: (name: string, src: string) => void;
  __destroy: (name: string) => void;
};
const page = window as unknown as Page;
page.__events = [];
page.__aborted = 0;
page.__hosts = {};

const registry = createCapabilityRegistry();
registry.register({
  name: "echo",
  methods: {
    say: {
      args: z.object({ text: z.string() }),
      run: async ({ text }: { text: string }, context) => ({
        heard: text,
        artifactId: context.artifactId,
        version: context.version,
      }),
    },
    boom: {
      args: z.null(),
      run: async () => {
        throw new Error("It broke.");
      },
    },
    hold: {
      args: z.null(),
      run: (_args: null, context) =>
        new Promise((_resolve, reject) => {
          context.signal.addEventListener("abort", () => {
            page.__aborted += 1;
            reject(new Error("Stopped."));
          });
        }),
    },
  },
});

function frame(name: string, src: string): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  iframe.name = name;
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.title = name;
  iframe.style.width = "480px";
  iframe.style.height = "200px";
  iframe.style.border = "0";
  iframe.src = src;
  return iframe;
}

page.__mount = (name, src) => {
  const iframe = frame(name, "about:blank");
  // The address is set after the bridge, as a viewer renders it: the bridge waits for its load.
  iframe.removeAttribute("src");
  page.__hosts[name] = createBridgeHost({
    iframe,
    artifactId: "artifact-1",
    version: 2,
    registry,
    onReady: () => page.__events.push({ frame: name, type: "ready" }),
    onResize: (height) =>
      page.__events.push({ frame: name, type: "resize", height }),
    onError: (error) =>
      page.__events.push({ frame: name, type: "error", ...error }),
    onOpenLink: (url) =>
      page.__events.push({ frame: name, type: "openLink", url }),
  });
  iframe.src = src;
  document.body.append(iframe);
};

/**
 * A frame whose links the host opens as the viewer does (`openLinkInNewTab`, `window.open`), for a
 * page that puts OpenBot Desktop's shim above it: there every window.open is handed to the browser.
 */
page.__mountAsViewer = (name, src) => {
  const iframe = frame(name, "about:blank");
  iframe.removeAttribute("src");
  page.__hosts[name] = createBridgeHost({
    iframe,
    artifactId: "artifact-1",
    version: 2,
    registry,
    onReady: () => page.__events.push({ frame: name, type: "ready" }),
    onResize: (height) =>
      page.__events.push({ frame: name, type: "resize", height }),
    onError: (error) =>
      page.__events.push({ frame: name, type: "error", ...error }),
  });
  iframe.src = src;
  document.body.append(iframe);
};

page.__plain = (name, src) => {
  document.body.append(frame(name, src));
};

page.__destroy = (name) => {
  page.__hosts[name]?.destroy();
};
