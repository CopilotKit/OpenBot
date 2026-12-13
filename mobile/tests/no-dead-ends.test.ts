/**
 * No screen is a dead end: whatever a link opens has the tabs under it, so its back button always goes somewhere
 * (app/_layout.tsx `unstable_settings`), and the screens that draw their own header have a way back of their own.
 * The screens need a phone, so their source is read.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = (...parts: string[]) =>
  readFileSync(join(import.meta.dir, "..", ...parts), "utf8");

test("the tabs are under every screen a link opens", () => {
  expect(source("app", "_layout.tsx")).toContain(
    'export const unstable_settings = { anchor: "(tabs)" };',
  );
});

test("an address the app has no screen for goes home", () => {
  expect(source("app", "+not-found.tsx")).toContain('<Redirect href="/" />');
});

test("a header the app draws itself goes back, or home when there is nothing to go back to", () => {
  expect(source("src", "hiding-header.tsx")).toContain(
    'router.canGoBack() ? router.back() : router.replace("/")',
  );
});
