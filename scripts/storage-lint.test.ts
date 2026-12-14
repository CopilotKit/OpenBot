/**
 * Lint fails any read or write of `localStorage` or `sessionStorage` in the web app's and OpenBot
 * Desktop's sources that does not go through shared/browser-storage.ts
 * (biome-plugins/storage-through-browser-storage.grit).
 *
 * Why: a browser refuses a page its storage when the person blocks site data, and some in-app
 * browsers have none, so reading the property throws or gives null. 1.2.22's ThemeProvider read
 * `window.localStorage` while OpenBot Cloud's sign-in page was first drawn, and the whole page fell
 * to "This page couldn't be shown": PostHog has it from 1.2.8 to 1.2.22 in Chrome, Safari, Firefox and
 * OpenBot Desktop, always before sign-in. Through `localStore()` and `sessionStore()` a refused
 * storage is memory, and the app works.
 *
 * Each case lints a file at a path under app/src or desktop/src with the repository's own biome.json
 * and Biome, as CI does, in a copy of that set-up outside the repository (./lint-probe.ts), so no
 * test that reads the sources ever meets the probe.
 */
// ci-reads: biome.json, biome-plugins/**, package.json
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { biomeLint } from "./biome-lint";
import { lintProbes } from "./lint-probe";

setDefaultTimeout(15_000);

const probes = lintProbes();
afterAll(() => probes.remove());
let written = 0;

/** A file at a path in the sources the guard covers. */
function source(where: "app" | "desktop", text: string) {
  written += 1;
  return probes.write(
    where === "app"
      ? `app/src/lib/storage-probe-${written}.tsx`
      : `desktop/src/storage-probe-${written}.ts`,
    text,
  );
}

const lint = probes.lint;
const root = probes.root;

describe("storage is read through localStore() and sessionStore(), never straight", () => {
  test("the theme read 1.2.22 shipped fails lint, at the read that threw", () => {
    // ThemeProvider as v1.2.22 had it (app/src/components/theme-provider.tsx).
    const path = source(
      "app",
      [
        'import { useState } from "react";',
        "export function useStoredTheme() {",
        '  const [theme] = useState(() => window.localStorage.getItem("openbot-theme"));',
        "  return theme;",
        "}",
        "",
      ].join("\n"),
    );
    const { code, output } = lint(path);
    expect(code).toBe(1);
    expect(output).toContain("window.localStorage");
    expect(biomeLint([path], root).code).toBe(1);
  });

  test("every spelling is caught, in the app and in OpenBot Desktop", () => {
    const app = source(
      "app",
      [
        'export const a = () => localStorage.getItem("a");',
        'export const b = () => sessionStorage.setItem("b", "1");',
        'export const c = () => globalThis.sessionStorage.removeItem("c");',
        "export const d = () => Object.keys(self.localStorage);",
        "",
      ].join("\n"),
    );
    const { code, output } = lint(app);
    expect(code).toBe(1);
    for (const read of [
      "localStorage.getItem",
      "sessionStorage.setItem",
      "globalThis.sessionStorage",
      "self.localStorage",
    ])
      expect(output).toContain(read);
    const desktop = source(
      "desktop",
      'export const chosen = () => localStorage.getItem("openbot.setup.this-computer");\n',
    );
    expect(lint(desktop).code).toBe(1);
  });

  test("the safe readings pass: localStore(), sessionStore(), lastingSessionStore(), and the words in strings", () => {
    const path = source(
      "app",
      [
        'import { lastingSessionStore, localStore, sessionStore } from "@openbot/shared/browser-storage";',
        'export const a = () => localStore().getItem("a");',
        'export const b = () => sessionStore().setItem("b", "1");',
        'export const c = () => lastingSessionStore()?.getItem("c") ?? null;',
        "export const d = () => Object.keys(localStore());",
        'export const e = (name: "localStorage" | "sessionStorage") => name;',
        "",
      ].join("\n"),
    );
    expect(lint(path).code).toBe(0);
    expect(biomeLint([path], root)).toEqual({ code: 0, said: "" });
  });
});
