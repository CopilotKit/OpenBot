/**
 * Every sign-in the phone opens on somebody else's site (an AI provider's, an app's, a company's) opens in the
 * system browser's sign-in session, which shares the person's browser sign-ins: src/sign-in-browser.ts. Never an
 * in-app Safari view (`openBrowserAsync`), which on iOS keeps cookies of its own, so a person signed in to ChatGPT in
 * Safari signed in again from scratch at every round; never a private session; never a web view (RFC 8252, 8.12).
 *
 * The screens need a phone, so every source file of the app is read: a new sign-in that opens the browser any other
 * way fails here.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BROWSER_OPTIONS } from "../src/link-company";

// It reads the app's source tree (scripts/test-timeouts.ts): well over 5x its slowest test (2 ms on a laptop).
setDefaultTimeout(15_000);

const MOBILE = join(import.meta.dir, "..");

/** Every source file the app is built from, with its text. Generated code and copied copy open no browser. */
function sources(): { file: string; text: string }[] {
  const found: { file: string; text: string }[] = [];
  for (const root of ["src", "app"])
    for (const file of new Bun.Glob(`${root}/**/*.{ts,tsx,js,jsx}`).scanSync(
      MOBILE,
    )) {
      if (file.startsWith("src/api/generated/")) continue;
      if (file.startsWith("src/shared-copy/")) continue;
      found.push({ file, text: readFileSync(join(MOBILE, file), "utf8") });
    }
  return found;
}

const files = sources();
const using = (pattern: RegExp) =>
  files.filter(({ text }) => pattern.test(text)).map(({ file }) => file);

test("the app's sources are found", () => {
  expect(files.map(({ file }) => file)).toContain("src/ai-sign-in-panel.tsx");
  expect(files.map(({ file }) => file)).toContain("app/connection.tsx");
});

test("nothing opens an in-app Safari view, which on iOS keeps none of Safari's sign-ins", () => {
  expect(using(/\bopenBrowserAsync\b/)).toEqual([]);
});

test("nothing opens a web view", () => {
  expect(using(/react-native-webview|["']use dom["']|<WebView\b/)).toEqual([]);
});

test("every browser sign-in opens through the one shared sign-in session", () => {
  // OpenBot's own sign-in and Android's sign-out (src/auth.ts) are the only ones that open it themselves.
  expect(using(/from "expo-web-browser"/).sort()).toEqual([
    "src/auth.ts",
    "src/sign-in-browser.ts",
  ]);
  const auth = files.find(({ file }) => file === "src/auth.ts")?.text ?? "";
  expect(auth.match(/WebBrowser\.openAuthSessionAsync\(/g)?.length).toBe(2);
});

test("the shared sign-in session is never private, so it shares the browser's sign-ins", () => {
  expect(BROWSER_OPTIONS).not.toHaveProperty("preferEphemeralSession");
  const shared =
    files.find(({ file }) => file === "src/sign-in-browser.ts")?.text ?? "";
  expect(shared).toContain(
    "options: typeof BROWSER_OPTIONS = BROWSER_OPTIONS,",
  );
  expect(shared).toContain(
    "WebBrowser.openAuthSessionAsync(url, returnTo, options)",
  );
  // Only OpenBot's own sign-in is private, so Sign out stays signed out (tests/onboarding-port.test.ts).
  expect(using(/preferEphemeralSession/)).toEqual(["src/auth.ts"]);
});
