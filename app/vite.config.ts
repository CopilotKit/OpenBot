import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { listenPort } from "@openbot/shared/listen-port";
import { appListenHosts, isLoopbackHost } from "@openbot/shared/this-machine";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

/*
 * Announce the server's port to the two runtimes that serve the app through Vite, and to no other.
 *
 * The dev server and the desktop's `vite preview` serve the app on APP_PORT and proxy `/api` to the
 * server. Under the bun this was written on that proxy could not carry a WebSocket
 * (oven-sh/bun#24127), so the app's own sockets address the server directly on this port, and
 * still do. `socketUrl` reads it off `window`. The proxy does carry one on the bun this repository
 * now pins, which the Intelligence gateway's socket relies on (`serving.proxy` below, and
 * tests/dev-proxy-socket.test.ts).
 *
 * It is deliberately kept OUT of the built HTML. In production the server serves that same HTML on
 * its own origin and answers the upgrade there, so the socket is same-origin; a baked port would
 * point it at a container port an ingress terminating TLS on 443 does not expose, which is how a
 * build-time constant broke the fleet. The dev injection is gated on `ctx.server` so it never runs
 * during `vite build`; `vite preview` serves the static build unchanged and so is handled by its
 * own middleware below.
 */
function announceServerPort(port: number): Plugin {
  const tag = `<script>window.__OPENBOT_WS_PORT__=${JSON.stringify(String(port))};</script>`;
  const inject = (html: string) =>
    html.includes("__OPENBOT_WS_PORT__")
      ? html
      : html.replace("</head>", `    ${tag}\n  </head>`);
  return {
    name: "openbot-announce-server-port",
    transformIndexHtml(html, ctx) {
      return ctx.server ? inject(html) : html;
    },
    configurePreviewServer(server) {
      const indexPath = path.resolve(__dirname, "dist", "index.html");
      server.middlewares.use((request, response, next) => {
        const requestPath = (request.url ?? "/").split("?")[0];
        // Only the SPA entry, and this middleware runs before Vite's own — so everything Vite must
        // still handle has to fall through: a non-GET, an `/api` call the proxy carries to the
        // server (extension-less GETs like `/api/bots` included), and an asset with a file
        // extension. What is left is a navigation, which gets the app shell with the port announced.
        if (
          request.method !== "GET" ||
          requestPath.startsWith("/api") ||
          /\.[^/]+$/.test(requestPath)
        ) {
          return next();
        }
        let html: string;
        try {
          html = readFileSync(indexPath, "utf8");
        } catch {
          return next();
        }
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.end(inject(html));
      });
    },
  };
}

/*
 * The same address and the same proxy whether this is the dev server or the preview of a build.
 *
 * `preview` is a separate config key with its own defaults, so a deployment that serves the built
 * app rather than the dev server gets no `/api` proxy unless it is repeated here. A desktop install
 * serves the build, and without this every call it makes returns the app's own HTML.
 */
const appPort = listenPort(process.env.APP_PORT, 3010);
if (!appPort.ok) {
  throw new Error(appPort.reason.replace(/^PORT /, "APP_PORT "));
}
const apiPort = listenPort(process.env.SERVER_PORT, 3001);
if (!apiPort.ok) {
  throw new Error(apiPort.reason.replace(/^PORT /, "SERVER_PORT "));
}

/**
 * Only this machine, unless the deployment names an address beyond it (`appListenHosts`).
 *
 * The dev server passes `/api` to the server from this machine, and a single-user server admits a
 * caller from this machine as its administrator, so a dev server anybody on the network could open
 * handed them that. Refused here rather than by listening on one loopback, because Vite takes one
 * address and both loopbacks have to answer (see `serving`). Read from the root `.env` as well as the
 * environment, as the server reads it.
 */
export function thisMachineOnly(
  environment: Record<string, string | undefined>,
): Plugin {
  const beyond = appListenHosts(environment)[0] === "::";
  const refuseOthers = (
    request: IncomingMessage,
    response: ServerResponse,
    next: () => void,
  ) => {
    if (beyond || isLoopbackHost(request.socket.remoteAddress ?? "")) {
      next();
      return;
    }
    response.statusCode = 403;
    response.setHeader("content-type", "text/plain; charset=utf-8");
    response.end(
      "This OpenBot only answers on the computer it runs on. Open it there.",
    );
  };
  return {
    name: "openbot-this-machine-only",
    configureServer(server) {
      server.middlewares.use(refuseOthers);
    },
    configurePreviewServer(server) {
      server.middlewares.use(refuseOthers);
    },
  };
}

/**
 * An idle connection is closed by the client, never by this server.
 *
 * Node's http.Agent with keepAlive (Playwright's request context, most Node clients) keeps an idle
 * connection until the server closes it: without a timeout of its own it ignores the server's
 * `Keep-Alive: timeout=` hint. Vite's server, under bun, closed a connection 6 s after its last
 * answer (keepAliveTimeout 5 s and bun's 1 s buffer), so a request sent on it about 6 s after the
 * one before raced the close and died with `socket hang up` or `read ECONNRESET`, never reaching the
 * server. Whatever timeout the server picks, a client that waits that long meets the same race; only
 * none is safe, and a browser closes its own idle connections. 0 is "never", under Node and under bun.
 * tests/dev-server-keep-alive.test.ts holds it on a real connection.
 */
export function clientClosesIdleConnections(): Plugin {
  const keepOpen = (httpServer: object | null) => {
    if (httpServer && "keepAliveTimeout" in httpServer) {
      httpServer.keepAliveTimeout = 0;
    }
  };
  return {
    name: "openbot-client-closes-idle-connections",
    configureServer(server) {
      keepOpen(server.httpServer);
    },
    configurePreviewServer(server) {
      keepOpen(server.httpServer);
    },
  };
}

const serving = {
  // Both loopbacks, which is what `::` gets you: Node opens a dual-stack socket, so 127.0.0.1 and
  // ::1 both answer. Left to itself Vite binds whichever one this runtime resolves `localhost`
  // to, which is ::1 under Node and 127.0.0.1 under bun, and the other address is then refused.
  // Whoever is told the URL has no way to know which they were given.
  // Empty APP_PORT=/SERVER_PORT= is unset (compose / leftover .env), not NaN — same trap as Bot PORT.
  host: "::",
  port: appPort.port,
  strictPort: true,
  proxy: {
    "/api": {
      target: `http://localhost:${apiPort.port}`,
      /*
       * Sockets too. The server hands a client the CopilotKit Intelligence gateway's socket as a
       * path on OpenBot's own address (`/api/intelligence/client`), and the page resolves a path
       * against itself, which here is this dev server. Without the upgrade carried on, that socket
       * is answered with the app's HTML and every conversation waits on it. The app's own sockets
       * still name the server's port (`announceServerPort` above), so nothing else changes route.
       */
      ws: true,
    },
  },
};

type RouteSplitGroupings = Array<
  Array<
    "component" | "pendingComponent" | "errorComponent" | "notFoundComponent"
  >
>;

const componentRouteSplit: RouteSplitGroupings = [["component"]];

export function selectedRouteSplitBehavior({
  routeId,
}: {
  routeId: string;
}): RouteSplitGroupings | undefined {
  if (routeId === "/" || routeId.startsWith("/__root")) {
    return undefined;
  }
  return componentRouteSplit;
}

export const routeCodeSplittingOptions = {
  defaultBehavior: [],
  splitBehavior: selectedRouteSplitBehavior,
};

function normalizedModuleId(id: string): string {
  return id.replaceAll("\\", "/");
}

function routeComponentSplitPath(id: string): string | undefined {
  const normalized = normalizedModuleId(id);
  const [filePath, query = ""] = normalized.split("?");
  if (new URLSearchParams(query).get("tsr-split") !== "component") {
    return undefined;
  }
  const routesMarker = "/src/routes/";
  const routesIndex = filePath.lastIndexOf(routesMarker);
  if (routesIndex === -1) {
    return undefined;
  }
  return filePath.slice(routesIndex + routesMarker.length);
}

/** The module that makes the Trusted Types policies (src/lib/trusted-types.ts). */
function isTrustedTypesModule(id: string): boolean {
  return normalizedModuleId(id)
    .split("?")[0]
    .endsWith("/src/lib/trusted-types.ts");
}

const OWN_ZOD_SETTINGS = "export const globalConfig = {};";

/*
 * ONE ZOD SETTING FOR EVERY COPY OF ZOD. Zod 4.4 and later keep their settings in one object on
 * `globalThis` (`__zod_globalConfig`), so the `jitless` src/lib/trusted-types.ts sets holds for each
 * of them. An older copy keeps settings of its own: the `zod/v4` inside Zod 3.25, which AG-UI's core
 * (under CopilotKit) uses, could not be told, and asked to compile code the first time it made a
 * schema, a Trusted Types violation on every page load. In the build its settings are made the
 * shared object, as Zod itself later made them (colinhacks/zod#5889). A copy that already shares
 * them is left as it is.
 */
export function shareZodSettings(code: string, id: string): string | null {
  const file = normalizedModuleId(id).split("?")[0];
  if (
    !file.endsWith("/zod/v4/core/core.js") ||
    !code.includes(OWN_ZOD_SETTINGS)
  )
    return null;
  return code.replace(
    OWN_ZOD_SETTINGS,
    "export const globalConfig = (globalThis.__zod_globalConfig ??= {});",
  );
}

function sharedZodSettings(): Plugin {
  return {
    name: "openbot-shared-zod-settings",
    transform(code, id) {
      const shared = shareZodSettings(code, id);
      return shared === null ? null : { code: shared, map: null };
    },
  };
}

/** mdast-util-gfm-autolink-literal's email finder, a lookbehind Safari reads only from 16.4. */
const LOOKBEHIND_EMAIL =
  "/(?<=^|\\s|\\p{P}|\\p{S})([-.\\w+]+)@([-\\w]+(?:\\.[-\\w]+)+)/gu";

/*
 * NO LOOKBEHIND IN THE EMAIL LINKS OF A BOT'S WORDS. GitHub-flavoured Markdown finds an email
 * address with a lookbehind, on every reply and document, and Safari 16.0 to 16.3 refuse it: none of
 * them drew. In the build it finds them with src/lib/markdown-email-links.ts, the same matches
 * without one. A release of the package without this finder is left as it is, and
 * app/tests/older-safari-build.test.ts fails on any lookbehind it brings.
 */
export function lookbehindFreeEmailLinks(
  code: string,
  id: string,
): string | null {
  const file = normalizedModuleId(id).split("?")[0];
  if (
    !file.endsWith("/mdast-util-gfm-autolink-literal/lib/index.js") ||
    !code.includes(LOOKBEHIND_EMAIL)
  )
    return null;
  const finder = normalizedModuleId(
    path.resolve(__dirname, "src/lib/markdown-email-links.ts"),
  );
  return `import { emailAfterBoundary } from ${JSON.stringify(finder)};\n${code.replace(
    LOOKBEHIND_EMAIL,
    "emailAfterBoundary()",
  )}`;
}

function lookbehindFreeMarkdown(): Plugin {
  return {
    name: "openbot-lookbehind-free-markdown",
    transform(code, id) {
      const changed = lookbehindFreeEmailLinks(code, id);
      return changed === null ? null : { code: changed, map: null };
    },
  };
}

/** Vite's own modules, which it puts ahead of everything in a module that loads another. */
function isViteHelper(id: string): boolean {
  return (
    id.includes("vite/preload-helper") ||
    id.includes("vite/modulepreload-polyfill")
  );
}

/*
 * TRUSTED TYPES' POLICIES RUN BEFORE ANY OTHER CODE. A chunk an entry imports runs before the entry's
 * own code, so `main.tsx` importing src/lib/trusted-types.ts first is not enough by itself. Left in the
 * entry chunk, it ran after the chunk both pages share, whose Zod schemas asked to compile code before
 * the policies or Zod's `jitless` existed: a Trusted Types violation on every page load. Vite also
 * puts its preload helper and modulepreload polyfill ahead of the entry's own first import, and they
 * sat in that shared chunk too, which made it the entry's first import.
 *
 * So src/lib/trusted-types.ts goes in a chunk of its own with what it imports (DOMPurify) and Vite's
 * two helpers. The chunk imports nothing; the entry imports it first; and every chunk that loads
 * another imports it for the helper, so it has run before any of them. The print page loads it for
 * the helper too, which only makes policies a page without Trusted Types never asks for.
 * app/tests/trusted-types-build.test.ts holds the built app to it.
 */
const TRUSTED_TYPES_CHUNK = "trusted-types";

export function selectOpenBotManualChunk(
  id: string,
  meta?: {
    getModuleInfo: (
      moduleId: string,
    ) => { importers: readonly string[] } | null;
  },
): string | undefined {
  if (isTrustedTypesModule(id) || isViteHelper(id)) return TRUSTED_TYPES_CHUNK;
  if (meta?.getModuleInfo(id)?.importers.some(isTrustedTypesModule))
    return TRUSTED_TYPES_CHUNK;
  const routePath = routeComponentSplitPath(id);
  if (!routePath) {
    return undefined;
  }
  if (routePath === "sign.tsx") {
    return "route-sign";
  }
  if (
    routePath === "_authed.tsx" ||
    routePath === "_authed/_app.tsx" ||
    routePath.startsWith("_authed/_app/channel/")
  ) {
    return "route-chat-core";
  }
  if (routePath.startsWith("_authed/admin/")) {
    return "route-admin";
  }
  if (routePath.startsWith("_authed/settings/")) {
    return "route-settings";
  }
  if (
    routePath.startsWith("_authed/_app/") ||
    routePath === "_authed/onboarding.tsx"
  ) {
    return "route-app-secondary";
  }
  return undefined;
}

export const routeBuildRollupOutputOptions = {
  onlyExplicitManualChunks: true,
  manualChunks: selectOpenBotManualChunk,
};

/*
 * The pages the build writes. `index.html` is the app. `artifact-print.html` is the page the export
 * worker draws one artifact with, for a PDF, PNG or SVG (src/artifact-print/contract.ts): it loads
 * from the built files alone and makes no request. It imports no route, so the route chunks chosen
 * above stay as they were; modules both pages use (the gallery, the Markdown renderer) go in chunks
 * the bundler shares between them.
 */
export const buildPages = {
  main: path.resolve(__dirname, "index.html"),
  "artifact-print": path.resolve(__dirname, "artifact-print.html"),
};

export default defineConfig({
  plugins: [
    thisMachineOnly(loadEnv("", path.resolve(__dirname, ".."), "")),
    clientClosesIdleConnections(),
    announceServerPort(apiPort.port),
    tanstackRouter({
      autoCodeSplitting: true,
      codeSplittingOptions: routeCodeSplittingOptions,
    }),
    react(),
    tailwindcss(),
    sharedZodSettings(),
    lookbehindFreeMarkdown(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    /*
     * ONE AG-UI IN THE PAGE. Since 1.0.3 @ag-ui/client takes zod as a peer, and @copilotkit/core
     * depends on zod 3 where the app is on zod 4, so the install holds a copy of AG-UI for each and
     * the page would carry both, one for CopilotKit's core and one for the rest of react-core. Every
     * import of AG-UI is the app's own (`@ag-ui/client` in package.json, the version react-core
     * ships), as tsconfig.json types it.
     */
    dedupe: ["@ag-ui/client", "@ag-ui/core"],
  },
  /*
   * The release this build is made for, which an error report from the app carries
   * (lib/error-reporting.tsx). An image built for a release sets OPENBOT_BUILD_VERSION; any other
   * build leaves it empty, and the report then says no version.
   */
  define: {
    __OPENBOT_APP_VERSION__: JSON.stringify(
      process.env.OPENBOT_BUILD_VERSION ?? "",
    ),
  },
  server: serving,
  preview: serving,
  build: {
    /*
     * The oldest browsers OpenBot works in: Safari 16.0 (and OpenBot Desktop's window, which draws
     * with the Mac's own Safari), Chrome and Edge 107, Firefox 104. Vite's own default, written out
     * so the promise is ours: code
     * that needs a newer browser fails app/tests/older-safari-build.test.ts rather than a person.
     */
    target: ["chrome107", "edge107", "firefox104", "safari16"],
    rollupOptions: {
      input: buildPages,
      output: routeBuildRollupOutputOptions,
    },
  },
});
