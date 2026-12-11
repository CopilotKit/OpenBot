import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { router } from "../src/router";
import {
  routeBuildOutputOptions,
  routeCodeSplittingOptions,
  selectedRouteSplitBehavior,
  selectOpenBotManualChunk,
  shareZodSettings,
} from "../vite.config";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

test("provides the generated index route", () => {
  expect(router.routesByPath["/"]?.fullPath).toBe("/");
});

test("provides the generated sign-in and chat routes", () => {
  expect(router.routesByPath["/sign"]?.fullPath).toBe("/sign");
  expect(router.routesByPath["/channel/$channelId"]?.fullPath).toBe(
    "/channel/$channelId",
  );
});

test("provides the protected credential administration route", () => {
  expect(router.routesByPath["/admin/credentials"]?.fullPath).toBe(
    "/admin/credentials",
  );
});

test("splits route components without splitting loaders or providers", () => {
  expect(routeCodeSplittingOptions.defaultBehavior).toEqual([]);
  expect(selectedRouteSplitBehavior({ routeId: "/sign" })).toEqual([
    ["component"],
  ]);
  expect(
    selectedRouteSplitBehavior({ routeId: "/_authed/_app/channel/$channelId" }),
  ).toEqual([["component"]]);
  expect(selectedRouteSplitBehavior({ routeId: "/admin/credentials" })).toEqual(
    [["component"]],
  );
  expect(
    selectedRouteSplitBehavior({ routeId: "/settings/connected-accounts/" }),
  ).toEqual([["component"]]);
  expect(selectedRouteSplitBehavior({ routeId: "/" })).toBeUndefined();
});

test("uses explicit manual chunks for route components", () => {
  expect(
    routeBuildOutputOptions.codeSplitting.includeDependenciesRecursively,
  ).toBe(false);
  expect(routeBuildOutputOptions.codeSplitting.groups[0]?.name).toBe(
    selectOpenBotManualChunk,
  );
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/sign.tsx?tsr-split=component",
    ),
  ).toBe("route-sign");
  expect(
    selectOpenBotManualChunk(
      "C:\\repo\\app\\src\\routes\\_authed\\_app\\channel\\$channelId.tsx?tsr-split=component",
    ),
  ).toBe("route-chat-core");
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/_authed/admin/credentials.tsx?tsr-split=component",
    ),
  ).toBe("route-admin");
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/_authed/settings/connected-accounts/index.tsx?tsr-split=component",
    ),
  ).toBe("route-settings");
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/_authed/_app/agents/index.tsx?tsr-split=component",
    ),
  ).toBe("route-app-secondary");
});

test("does not manually chunk lazy content or dependencies", () => {
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/routes/_authed/_app/channel/$channelId.tsx?tsr-split=loader",
    ),
  ).toBeUndefined();
  expect(
    selectOpenBotManualChunk(
      "/repo/app/src/components/markdown/lazy-mermaid.tsx",
    ),
  ).toBeUndefined();
  expect(
    selectOpenBotManualChunk(
      "/repo/node_modules/.bun/mermaid@11.12.1/node_modules/mermaid/dist/mermaid.core.mjs",
    ),
  ).toBeUndefined();
  expect(
    selectOpenBotManualChunk(
      "/repo/node_modules/.bun/@copilotkit+react-core@1.70.1/node_modules/@copilotkit/react-core/dist/index.js",
    ),
  ).toBeUndefined();
  expect(
    selectOpenBotManualChunk(
      "/repo/node_modules/.bun/react-dom@19.2.0/node_modules/react-dom/client.js",
    ),
  ).toBeUndefined();
});

test("puts Trusted Types' policies, what they import and Vite's helpers in a chunk of their own", () => {
  const trustedTypes = "/repo/app/src/lib/trusted-types.ts";
  const importedBy = (...importers: string[]) => ({
    getModuleInfo: () => ({ importers }),
  });
  expect(selectOpenBotManualChunk(trustedTypes)).toBe("trusted-types");
  expect(
    selectOpenBotManualChunk(
      "/repo/node_modules/.bun/dompurify@3.5.0/node_modules/dompurify/dist/purify.es.mjs",
      importedBy(
        trustedTypes,
        "/repo/app/src/components/artifacts/kinds/sanitize.ts",
      ),
    ),
  ).toBe("trusted-types");
  expect(selectOpenBotManualChunk("\0vite/preload-helper.js")).toBe(
    "trusted-types",
  );
  expect(selectOpenBotManualChunk("\0vite/modulepreload-polyfill.js")).toBe(
    "trusted-types",
  );
  // Another copy of DOMPurify, which the policies don't import, stays where the bundler puts it.
  expect(
    selectOpenBotManualChunk(
      "/repo/node_modules/.bun/dompurify@3.4.14/node_modules/dompurify/dist/purify.es.mjs",
      importedBy(
        "/repo/node_modules/.bun/mermaid@11.17.1/node_modules/mermaid/dist/mermaid.core.mjs",
      ),
    ),
  ).toBeUndefined();
});

test("makes a Zod copy with settings of its own read the shared ones, and leaves the rest", () => {
  // Every copy of Zod installed, as the build finds them.
  const store = join(import.meta.dir, "..", "..", "node_modules", ".bun");
  const copies = [
    ...new Bun.Glob("zod@*/node_modules/zod/v4/core/core.js").scanSync(store),
  ].map((file) => join(store, file));
  const major = (file: string) =>
    Number(/zod@(\d+)\./.exec(file)?.[1] ?? Number.NaN);
  const older = copies.filter((file) => major(file) === 3);
  const newer = copies.filter((file) => major(file) >= 4);
  expect(older.length).toBeGreaterThan(0);
  expect(newer.length).toBeGreaterThan(0);
  for (const file of older) {
    const shared = shareZodSettings(readFileSync(file, "utf8"), file);
    expect(shared).toContain(
      "export const globalConfig = (globalThis.__zod_globalConfig ??= {});",
    );
    expect(shared).not.toContain("export const globalConfig = {};");
  }
  // Zod 4.4 and later share them already.
  for (const file of newer)
    expect(shareZodSettings(readFileSync(file, "utf8"), file)).toBeNull();
  // Only Zod's own file.
  expect(
    shareZodSettings("export const globalConfig = {};", "/repo/app/src/x.ts"),
  ).toBeNull();
});

test("preloads on intent and leaves freshness to the query cache", () => {
  expect(router.options.defaultPreload).toBe("intent");
  expect(router.options.defaultPreloadStaleTime).toBe(0);
});
