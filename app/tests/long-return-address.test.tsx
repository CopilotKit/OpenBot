import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  finishRenewal,
  RENEWED_MARKER,
  renewalAddress,
} from "@/lib/auth/renewal";
import { resumeUrlFor, signInReturnPath } from "@/lib/auth/resume";
import {
  fittedReturnPath,
  PARKED_PARAM,
  RETURN_ADDRESS_MAX,
  restoreParkedReturn,
} from "@/lib/auth/return-address";

/**
 * A page too long to carry through sign-in comes back as its path, with its query (the words in
 * home's `?ask=`, the what-if page's action) kept in the tab and put back on the way in.
 *
 * Production-sized: home's `?ask=` at its 2,000-character limit in Chinese, which is 18,000
 * characters once percent-encoded, past the server's 16,384 cap on a hosted sign-in's `returnTo`
 * (and 2,048 on a sign-out's); and a what-if action whose command runs to 6,000 characters.
 */

const ORIGIN = "http://openbot.test";
const LONG_ASK = "帮我把这份季度报告翻译成英文并总结要点"
  .repeat(100)
  .slice(0, 2000);
const ASK_PAGE = `${ORIGIN}/?ask=${encodeURIComponent(LONG_ASK)}`;
const ACTION = {
  bot: "bot_research",
  person: "user_dana",
  group: "",
  initiator: "bot",
  surface: "computer",
  app: "",
  tool: "",
  intent: "run_command",
  host: "",
  label: "Run a command",
  command:
    `rsync -av ${"/srv/data/шаблоны/отчёт-за-квартал ".repeat(170)}`.slice(
      0,
      6000,
    ),
  file: "",
};
const WHAT_IF_PAGE = `${ORIGIN}/admin/what-if?action=${encodeURIComponent(JSON.stringify(ACTION))}#result`;

beforeAll(() => {
  GlobalRegistrator.register({ url: `${ORIGIN}/` });
});
afterEach(() => {
  window.sessionStorage.clear();
});
afterAll(() => {
  GlobalRegistrator.unregister();
});

/** The `returnTo` a renewal address carries, as the server reads it. */
const returnToIn = (address: string) =>
  new URL(address, ORIGIN).searchParams.get("returnTo") ?? "";

/** The browser coming back to `address`, and the app starting on it: the router reads what this leaves. */
function comeBackTo(address: string) {
  window.history.replaceState(null, "", address);
  restoreParkedReturn();
}

for (const [name, page] of [
  ["home with a 2,000-character Chinese ?ask=", ASK_PAGE],
  ["the what-if page with a 6,000-character action", WHAT_IF_PAGE],
] as const)
  test(`renewal from ${name} sends a return address that fits, and comes back to the page exactly`, () => {
    expect(page.length).toBeGreaterThan(16_384 / 2);
    const address = renewalAddress("/api/auth/hosted/sign-in", page);
    const returnTo = returnToIn(address);
    expect(returnTo.length).toBeLessThanOrEqual(RETURN_ADDRESS_MAX);
    // The whole sign-in address, encoded as it travels, fits any proxy's request line.
    expect(address.length).toBeLessThan(8192);
    const back = new URL(returnTo);
    expect(back.origin).toBe(ORIGIN);
    expect(back.pathname).toBe(new URL(page).pathname);
    expect(back.searchParams.get(PARKED_PARAM)).toMatch(/^[0-9a-f]{18}$/);
    expect(back.searchParams.get(RENEWED_MARKER)).toBe("1");

    comeBackTo(returnTo);
    expect(finishRenewal()).toBe("page");
    const here = new URL(window.location.href);
    const was = new URL(page);
    expect(`${here.pathname}${here.hash}`).toBe(`${was.pathname}${was.hash}`);
    expect([...here.searchParams]).toEqual([...was.searchParams]);
    if (page === ASK_PAGE) expect(here.searchParams.get("ask")).toBe(LONG_ASK);
    else
      expect(JSON.parse(here.searchParams.get("action") ?? "")).toEqual(ACTION);
  });

test("a short page still goes as it is, query and all", () => {
  const page = `${ORIGIN}/settings/organization?tab=members`;
  const back = new URL(returnToIn(renewalAddress(null, page)));
  expect(back.pathname).toBe("/settings/organization");
  expect(back.searchParams.get("tab")).toBe("members");
  expect(back.searchParams.has(PARKED_PARAM)).toBe(false);
});

test("a parked query is put back once, and only on the page it was parked for", () => {
  const returnTo = new URL(returnToIn(renewalAddress(null, ASK_PAGE)));
  const handle = returnTo.searchParams.get(PARKED_PARAM) ?? "";
  // Another page with the same handle: the handle comes off, nothing is put back.
  comeBackTo(`${ORIGIN}/settings?${PARKED_PARAM}=${handle}`);
  expect(window.location.href).toBe(`${ORIGIN}/settings`);
  // Taken already: the right page with it again gets nothing.
  comeBackTo(`${ORIGIN}/?${PARKED_PARAM}=${handle}`);
  expect(window.location.href).toBe(`${ORIGIN}/`);
});

test("sign-in from a long page carries its path, and sign-in brings back the page with its words", () => {
  const path = `/?ask=${encodeURIComponent(LONG_ASK)}`;
  // As it was: the gate's `next` was refused for its length, and the words were lost.
  const next = signInReturnPath(fittedReturnPath(path, ORIGIN));
  expect(next).toMatch(new RegExp(`^/\\?${PARKED_PARAM}=[0-9a-f]{18}$`));
  const resume = resumeUrlFor(ORIGIN, undefined, next);
  expect(resume.length).toBeLessThanOrEqual(RETURN_ADDRESS_MAX);
  comeBackTo(resume);
  expect(new URL(window.location.href).searchParams.get("ask")).toBe(LONG_ASK);
});

test("a long origin never pushes the sign-in return address past the cap", () => {
  const origin = `https://${"workspace-".repeat(20)}acme.example.com`;
  const path = `/channel/c_1?message=${"m".repeat(1950)}`;
  expect(signInReturnPath(path)).toBe(path);
  const resume = resumeUrlFor(origin, undefined, path);
  expect(resume.length).toBeLessThanOrEqual(RETURN_ADDRESS_MAX);
  expect(resume).toBe(`${origin}/channel/c_1`);
});
