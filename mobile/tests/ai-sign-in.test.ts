/**
 * Signing in to an AI provider from the phone (src/ai-sign-in.ts): which providers it offers, what starting one
 * sends, the connection an approved one makes, and that a sign-in with a code opens its page only once the person
 * has copied the code (the browser sheet covers the code otherwise).
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  beginSignIn,
  canSignIn,
  copyAndContinue,
  readMayPass,
  signedInConnection,
  signInLabel,
  signInStart,
} from "../src/ai-sign-in";

test("a sign-in is offered only where the server lists it and the phone knows how", () => {
  const listed = ["openai", "anthropic", "xai"];
  expect(canSignIn("openai", listed)).toBe(true);
  expect(canSignIn("anthropic", listed)).toBe(true);
  expect(canSignIn("xai", listed)).toBe(true);
  // Gemini connects with a key only, and the server may list fewer.
  expect(canSignIn("google", [...listed, "google"])).toBe(false);
  expect(canSignIn("anthropic", ["openai"])).toBe(false);
  expect(canSignIn("openai", undefined)).toBe(false);
});

test("each says what people know the plan by", () => {
  expect(signInLabel("openai")).toBe("Sign in with ChatGPT");
  expect(signInLabel("anthropic")).toBe("Sign in with Claude");
  expect(signInLabel("xai")).toBe("Sign in with Grok");
});

test("ChatGPT signs in with a code, which a phone can show, and the others their one way", () => {
  expect(signInStart("openai")).toEqual({
    provider: "openai",
    method: "device",
  });
  expect(signInStart("anthropic")).toEqual({ provider: "anthropic" });
  expect(signInStart("xai")).toEqual({ provider: "xai" });
});

test("an approved sign-in connects as a plan, or as an xAI sign-in on its model", () => {
  expect(signedInConnection("openai", undefined)).toEqual({
    provider: "openai",
    login: "plan",
  });
  expect(signedInConnection("anthropic", "ignored")).toEqual({
    provider: "anthropic",
    login: "plan",
  });
  expect(signedInConnection("xai", "grok-4.7")).toEqual({
    provider: "xai",
    login: "oauth",
    model: "grok-4.7",
  });
});

// What the server answers starting each sign-in: ChatGPT's and xAI's carry a code, Claude's gives one back later.
const CHATGPT = {
  url: "https://auth.openai.com/codex/device",
  userCode: "ABCD-1234",
};
const GROK = {
  url: "https://accounts.x.ai/device?user_code=WXYZ-9876",
  userCode: "WXYZ-9876",
};
const CLAUDE = { url: "https://claude.ai/oauth/authorize?x=1", userCode: null };

/** The phone's two steps, written down in the order they happen. */
function phone(options: { copyRefused?: boolean } = {}) {
  const done: string[] = [];
  return {
    done,
    copy: async (code: string) => {
      done.push(`copy ${code}`);
      if (options.copyRefused) throw new Error("no clipboard");
      return true;
    },
    open: (url: string) => {
      done.push(`open ${url}`);
    },
  };
}

for (const [name, signIn] of [
  ["ChatGPT", CHATGPT],
  ["Grok", GROK],
] as const)
  test(`${name}'s sign-in opens only after its code is copied, never at once`, async () => {
    const steps = phone();
    expect(beginSignIn(signIn, steps.open)).toBe(false);
    expect(steps.done).toEqual([]);
    await copyAndContinue(signIn, steps);
    expect(steps.done).toEqual([
      `copy ${signIn.userCode}`,
      `open ${signIn.url}`,
    ]);
  });

test("a copy the phone refuses still opens the page, the code having been on screen", async () => {
  const steps = phone({ copyRefused: true });
  await copyAndContinue(CHATGPT, steps);
  expect(steps.done).toEqual([`copy ABCD-1234`, `open ${CHATGPT.url}`]);
});

test("Claude's sign-in, with no code to take there, opens at once", () => {
  const steps = phone();
  expect(beginSignIn(CLAUDE, steps.open)).toBe(true);
  expect(steps.done).toEqual([`open ${CLAUDE.url}`]);
});

test("the phone's sign-in screen opens a provider's page only through these", () => {
  const panel = readFileSync(
    join(import.meta.dir, "..", "src", "ai-sign-in-panel.tsx"),
    "utf8",
  );
  expect(panel).toContain("beginSignIn(signIn, open)");
  expect(panel).toContain("copyAndContinue(signIn, {");
  // The started sign-in's page is never opened by hand.
  expect(panel).not.toMatch(/open\(signIn\.url\)/);
});

test("a waiting sign-in outlasts a lost connection and a server restarting, and ends on the server's refusal", () => {
  // As the phone's ApiError (src/api/request.ts): the server's answer, by its status.
  const refused = (status: number) =>
    Object.assign(new Error("That request failed."), { status });
  for (const passes of [
    new TypeError("Network request failed"),
    refused(429),
    refused(502),
    refused(503),
  ])
    expect(readMayPass(passes)).toBe(true);
  for (const ends of [refused(400), refused(401), refused(404)])
    expect(readMayPass(ends)).toBe(false);
});
