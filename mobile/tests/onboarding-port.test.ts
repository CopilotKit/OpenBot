/**
 * Signing in always asks who is signing in on iOS (src/auth.ts), and onboarding says what the web app's says
 * (src/setup-gate.tsx, app/src/routes/_authed/onboarding.tsx). The screens need a phone, so their source is read.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (...parts: string[]) =>
  readFileSync(join(import.meta.dir, "..", ...parts), "utf8");

test("sign-in opens a private browser session, so a sign-out is not undone by the browser remembering", () => {
  const auth = read("src", "auth.ts");
  expect(auth).toContain("preferEphemeralSession: true");
  expect(auth).toContain("SIGN_IN_BROWSER,");
});

test("onboarding's steps say what the web app's say", () => {
  const gate = ["flow.tsx", "terms.tsx"]
    .map((file) => read("src", "onboarding", file))
    .join("\n");
  for (const words of [
    '"Welcome to OpenBot"',
    "Give work to Bots in plain words. They tell you when it's done.",
    "Bots ask before they delete, send, share, post, or pay in your apps or on websites.",
    '"Extra vigilant"',
    '"Connect your AI"',
    '"What should we call you?"',
    "You can change your name later in Settings.",
    '"All set"',
    '"Agree to the terms"',
    "Choose when Bots ask",
    "You can change this anytime in Settings.",
  ])
    expect(gate).toContain(words);
  // The web app's own words, where it keeps them.
  const web = (...parts: string[]) =>
    readFileSync(
      join(import.meta.dir, "..", "..", "app", "src", ...parts),
      "utf8",
    );
  expect(web("components", "approvals", "ask-first-copy.ts")).toContain(
    "Bots ask before they delete, send, share, post, or pay in your apps or on websites.",
  );
  expect(web("routes", "_authed", "onboarding.tsx")).toContain(
    "Give work to Bots in plain words. They tell you when it's done.",
  );
});
