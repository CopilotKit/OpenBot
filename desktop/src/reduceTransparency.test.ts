import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

// What the Mac window tells OpenBot's page (`reduce_transparency::script`): the Mac's Reduce
// transparency, which WKWebView never gives the page as `prefers-reduced-transparency`. The page's
// glass is drawn opaque while its root carries `data-reduce-transparency`.
const PAGE = readFileSync(
  join(import.meta.dir, "../src-tauri/src/reduce-transparency.js"),
  "utf8",
);
const ATTRIBUTE = "data-reduce-transparency";

type Page = Window & { __openbotReduceTransparency?: boolean };

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});
beforeEach(() => {
  document.documentElement.removeAttribute(ATTRIBUTE);
});

// As the shell runs it: the setting first, then the script (`script` in the Rust module).
function tell(reduce: boolean) {
  (window as Page).__openbotReduceTransparency = reduce;
  // biome-ignore lint/security/noGlobalEval: the desktop window evaluates this script in the page's global scope; the test must run it the same way.
  globalThis.eval(PAGE);
}

test("the root carries the setting while Reduce transparency is on", () => {
  tell(true);
  expect(document.documentElement.hasAttribute(ATTRIBUTE)).toBe(true);
  // Told again on the next load, or by a second window's change: still on, once.
  tell(true);
  expect(document.documentElement.hasAttribute(ATTRIBUTE)).toBe(true);
});

test("turning Reduce transparency off takes the setting away, and on again puts it back", () => {
  tell(true);
  tell(false);
  expect(document.documentElement.hasAttribute(ATTRIBUTE)).toBe(false);
  tell(true);
  expect(document.documentElement.hasAttribute(ATTRIBUTE)).toBe(true);
});

test("a page told before it has a root gets the setting as it stands once it has one", () => {
  const root = document.documentElement;
  document.removeChild(root);
  // Told as the page starts loading, and the setting changed before the root arrived.
  tell(false);
  tell(true);
  expect(document.documentElement).toBeNull();
  document.appendChild(root);
  document.dispatchEvent(new Event("readystatechange"));
  expect(document.documentElement.hasAttribute(ATTRIBUTE)).toBe(true);
});

test("a page told it is off never carries the setting", () => {
  tell(false);
  expect(document.documentElement.hasAttribute(ATTRIBUTE)).toBe(false);
});
