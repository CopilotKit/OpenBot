import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { listenPort } from "@openbot/shared/listen-port";
import { appListenHosts, isLoopbackHost } from "@openbot/shared/this-machine";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, normalizePath, type Plugin } from "vite";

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
      const indexPath = path.resolve(import.meta.dirname, "dist", "index.html");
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
    path.resolve(import.meta.dirname, "src/lib/markdown-email-links.ts"),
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
 * two helpers. The chunk imports nothing; the entry imports it first, after only Rolldown's runtime
 * (a chunk of its own, of helpers that run nothing); and every chunk that loads another imports it
 * for the helper, so it has run before any of them. The print page loads it for
 * the helper too, which only makes policies a page without Trusted Types never asks for.
 * app/tests/trusted-types-build.test.ts holds the built app to it.
 */
const TRUSTED_TYPES_CHUNK = "trusted-types";

/** Home's route, under src/routes: the first screen of a signed-in person. */
const HOME_ROUTE = "_authed/_app/index.tsx";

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
  /*
   * Home, the page a signed-in person lands on, goes with the first screen (`signedInFrameChunk`). In
   * the secondary pages' chunk it loaded every one of them with it (Artifacts, Inbox, Bot admin, the
   * Chief of Staff's settings...), 394 scripts and 3.4 MB before its first screen, where it draws none.
   */
  if (routePath === HOME_ROUTE) {
    return undefined;
  }
  if (
    routePath.startsWith("_authed/_app/") ||
    routePath === "_authed/onboarding.tsx"
  ) {
    return "route-app-secondary";
  }
  return undefined;
}

/** The module graph as the bundler shows it while it splits the build into chunks. */
type ModuleGraph = {
  getModuleInfo: (moduleId: string) => {
    importedIds: readonly string[];
    dynamicallyImportedIds?: readonly string[];
  } | null;
};

/**
 * Every module `page` imports: statically only, what the page loads as it starts; with `later`, also
 * everything it can load afterwards through an `import()`.
 */
function modulesOf(graph: ModuleGraph, page: string, later = false) {
  const seen = new Set<string>();
  const stack = [normalizePath(page)];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const info = graph.getModuleInfo(id);
    stack.push(...(info?.importedIds ?? []));
    if (later) stack.push(...(info?.dynamicallyImportedIds ?? []));
  }
  return seen;
}

/** Each page's modules, worked out once for each split: the graph's objects are new for each one. */
const pagesOf = new WeakMap<
  object,
  { app: Set<string>; otherStart: Set<string>; otherEver: Set<string> }
>();

/**
 * A module the app page loads as it starts goes in one of three chunks:
 * - `shared`, when another page (the print page) loads it as it starts too;
 * - `shared-later`, when another page can load it later, through an `import()`;
 * - `app`, the app page's own, only when no other page can ever load it.
 *
 * THE `app` CHUNK IS THE APP PAGE'S ENTRY. It holds app/src/main.tsx, which mounts the whole app on
 * `#root` as it runs, and loading a chunk runs every module in it ("manual code splitting can change
 * the behavior of the application if side effects are triggered before the corresponding modules are
 * actually used": https://rolldown.rs/reference/OutputOptions.codeSplitting). When a module the print
 * page loads later (Mermaid's, a document's) sat in it, the print page loaded the app's entry, which
 * mounted the app over the drawing: a document printed on Letter with no A4 page rule, and a figure
 * or a diagram never drew. So a module any other page can ever load stays out of it.
 */
export function startChunk(id: string, graph: ModuleGraph): string | null {
  const appPage = graph.getModuleInfo(normalizePath(buildPages.main));
  if (!appPage) return null;
  let pages = pagesOf.get(appPage);
  if (!pages) {
    const others = Object.entries(buildPages)
      .filter(([name]) => name !== "main")
      .map(([, page]) => page);
    pages = {
      app: modulesOf(graph, buildPages.main),
      otherStart: new Set(
        others.flatMap((page) => [...modulesOf(graph, page)]),
      ),
      otherEver: new Set(
        others.flatMap((page) => [...modulesOf(graph, page, true)]),
      ),
    };
    pagesOf.set(appPage, pages);
  }
  if (!pages.app.has(id)) return null;
  if (pages.otherStart.has(id)) return "shared";
  return pages.otherEver.has(id) ? "shared-later" : "app";
}

/*
 * THE APP PAGE STARTS WITH A FEW SCRIPTS, AS IT DID UNDER ROLLUP. Only the modules named above go in a
 * named chunk, and what they import is not pulled in after them (`includeDependenciesRecursively:
 * false`, what Rollup called `onlyExplicitManualChunks`): pulled in, the admin chunk took 6 MB of
 * shared libraries into the start.
 *
 * Once any group is named Rolldown no longer folds what a page starts with into a few chunks, and the
 * app page started with 210 scripts rather than Rollup's 8. So a second group puts the start back in
 * one chunk, one more for what the print page also starts with, and one for what the print page may
 * load later (startChunk). None can make a cycle: a page's start imports only its own start, what
 * the print page starts with imports only that, and what it may load later imports only that and
 * what it starts with. app/tests/print-page-build.test.ts holds the print page to never loading the
 * app's entry.
 *
 * What a route loads later is left to Rolldown, which splits it more finely than Rollup did: the chat
 * page then loads about 170 small scripts where it loaded 21. Grouping those the same way made chunks
 * that import each other, and a page then ran code before what it needs (an Admin page failed to
 * draw). app/tests/trusted-types-build.test.ts and app/tests/older-safari-build.test.ts hold the built
 * app to all of this.
 */
/**
 * The routes of a signed-in person's first screen: the signed-in check and the app's frame, which
 * every signed-in page draws inside, and the pages a person lands on, Home and a conversation.
 */
const SIGNED_IN_FRAME = [
  "_authed.tsx",
  "_authed/_app.tsx",
  HOME_ROUTE,
  "_authed/_app/channel/$channelId.tsx",
  "_authed/_app/channel/new.tsx",
].map(
  (route) =>
    `${normalizePath(path.resolve(import.meta.dirname, "src/routes", route))}?tsr-split=component`,
);

/** The first screen's modules, worked out once for each split. */
const frameOf = new WeakMap<
  object,
  { own: Set<string>; otherEver: Set<string> }
>();

/*
 * A SIGNED-IN PERSON'S FIRST SCREEN ARRIVES IN A FEW SCRIPTS, NOT HUNDREDS. Left to itself Rolldown
 * gives every set of routes that share a module a chunk of its own, however small, and a page loads
 * each as a request before it draws: on the 1.5 branch Home loaded 412 scripts before its first screen
 * (321 of what its route added under 10 KB) and a conversation 279, where production loads about ten
 * (staging: 1 to 1.4 s to first paint, production 0.2 to 0.3 s). Rolldown's documented way to say
 * which modules share a chunk is a group whose `name` function names it
 * (https://rolldown.rs/reference/OutputOptions.codeSplitting, read 1 Jan 2027), the way `startChunk`
 * does for the app's start. So what the first screen's routes import (SIGNED_IN_FRAME) is one chunk,
 * `signed-in-frame`, and what of it the print page may also load later is one more,
 * `signed-in-frame-shared`. Every signed-in page draws inside the frame, so every one of them loads
 * the first chunk anyway; a page other than Home and a conversation adds only its own part.
 *
 * Neither can make a cycle. What the first screen imports is in the first chunk or the app's start;
 * what the print page may load later imports only what the print page may load, so the second chunk
 * never imports the first, and no chunk the first imports imports it back. Rolldown's `inlineChunks`
 * (https://rolldown.rs/in-depth/inline-chunks) saves requests too, but it turns on
 * `strictExecutionOrder`, which made the Trusted Types chunk import Rolldown's runtime and run after
 * the app's: the one chunk that must run first and import nothing (app/src/lib/trusted-types.ts).
 * app/tests/first-screen-requests.test.ts holds the count.
 */
export function signedInFrameChunk(
  id: string,
  graph: ModuleGraph,
): string | null {
  const appPage = graph.getModuleInfo(normalizePath(buildPages.main));
  if (!appPage) return null;
  let frame = frameOf.get(appPage);
  if (!frame) {
    const others = Object.entries(buildPages)
      .filter(([name]) => name !== "main")
      .map(([, page]) => page);
    // What the app's start holds is its start's chunks' (`startChunk` comes first); a module the start
    // reaches only through a library's index that re-exports it, and never uses, is not, and comes here.
    frame = {
      own: new Set(
        SIGNED_IN_FRAME.flatMap((route) => [...modulesOf(graph, route)]),
      ),
      otherEver: new Set(
        others.flatMap((page) => [...modulesOf(graph, page, true)]),
      ),
    };
    frameOf.set(appPage, frame);
  }
  if (!frame.own.has(id)) return null;
  return frame.otherEver.has(id) ? "signed-in-frame-shared" : "signed-in-frame";
}

export const routeBuildOutputOptions = {
  codeSplitting: {
    includeDependenciesRecursively: false,
    groups: [
      {
        debugName: "named chunks",
        name: selectOpenBotManualChunk,
        priority: 2,
      },
      {
        debugName: "start of each page",
        name: startChunk,
        tags: ["$initial" as const],
        priority: 1,
      },
      {
        debugName: "the signed-in frame",
        name: signedInFrameChunk,
        priority: 0,
      },
    ],
  },
};

/*
 * A PACKAGE LOADED WHOLE, LATER, GETS A COPY OF ITS OWN. CopilotKit's generative UI loads all of
 * lucide-react with `import("lucide-react")`, to draw any icon by name, while its own components
 * import a few icons by name. Rolldown puts a module and everything it re-exports in the same place,
 * so the whole icon set (440 KB) joined the start of the app page, where Rollup left it for the moment
 * an icon was asked for. That `import()` now loads a copy of the package of its own, and the start
 * keeps only the icons it uses.
 *
 * Recharts is the same: CopilotKit's chart and the app's A2UI chart load it whole when a chart is
 * drawn, and the usage report imports a few charts by name, so every chart Recharts has (Sankey,
 * Treemap, Funnel...) joined what the chat page loads. Recharts keeps state in React contexts, so a
 * copy works only where everything one chart is built from comes from the same copy: both whole loads
 * build their chart from the module they loaded, and nothing passes a part of one copy into the other.
 * Before adding a package here, check that of each of its `import()`s.
 */
const PACKAGES_LOADED_WHOLE = ["lucide-react", "recharts"];
const OWN_COPY = "?loaded-whole";

export function ownCopyForWholeLoads(packages: readonly string[]): Plugin {
  return {
    name: "openbot-own-copy-for-whole-loads",
    apply: "build",
    enforce: "pre",
    async resolveId(source, importer, options) {
      const fromCopy = importer?.endsWith(OWN_COPY) ?? false;
      const loadedWhole =
        (options as { kind?: string }).kind === "dynamic-import" &&
        packages.includes(source);
      if (!fromCopy && !loadedWhole) return null;
      const resolved = await this.resolve(
        source,
        importer?.slice(0, fromCopy ? -OWN_COPY.length : undefined),
        { ...options, skipSelf: true },
      );
      if (
        !resolved ||
        resolved.external ||
        resolved.id.includes("?") ||
        !packages.some((name) =>
          normalizedModuleId(resolved.id).includes(`/node_modules/${name}/`),
        )
      )
        return resolved;
      return { ...resolved, id: `${resolved.id}${OWN_COPY}` };
    },
  };
}

/*
 * The pages the build writes. `index.html` is the app. `artifact-print.html` is the page the export
 * worker draws one artifact with, for a PDF, PNG or SVG (src/artifact-print/contract.ts): it loads
 * from the built files alone and makes no request. It imports no route, so the route chunks chosen
 * above stay as they were; modules both pages use (the gallery, the Markdown renderer) go in chunks
 * the bundler shares between them.
 */
export const buildPages = {
  main: path.resolve(import.meta.dirname, "index.html"),
  "artifact-print": path.resolve(import.meta.dirname, "artifact-print.html"),
};

export default defineConfig({
  plugins: [
    thisMachineOnly(loadEnv("", path.resolve(import.meta.dirname, ".."), "")),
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
    ownCopyForWholeLoads(PACKAGES_LOADED_WHOLE),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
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
  // No release version is built in: one build serves as any release, and the page reads the
  // release from the server that serves it (appVersion in lib/error-details.ts).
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
    rolldownOptions: {
      input: buildPages,
      output: routeBuildOutputOptions,
    },
  },
});
