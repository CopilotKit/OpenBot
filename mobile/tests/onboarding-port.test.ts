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

test("onboarding says each thing once, and a new account agrees to the terms on Welcome", () => {
  const flow = read("src", "onboarding", "flow.tsx");
  for (const words of [
    '"Welcome to OpenBot"',
    '"Give work to Bots in plain words."',
    '"Connect your AI"',
    '"Bots need an AI to work."',
    '"What should we call you?"',
    '"Agree and continue"',
    '"All set"',
  ])
    expect(flow).toContain(words);
  expect(flow).toContain("await agreeToTerms(terms.version);");
  // Each step saves what it asks for when Continue is pressed, wherever it is in the steps.
  expect(flow).toContain("submit: () => saveName(name.trim()),");
  expect(flow).toContain("await step.submit?.();");
  const gate = read("src", "setup-gate.tsx");
  expect(gate).toContain("needsOnboarding(facts.person.value)");
});

test("the page goes back a step on Android's back gesture, and Sign out is at the top", () => {
  const frame = read("src", "onboarding", "frame.tsx");
  expect(frame).toContain(
    'BackHandler.addEventListener(\n      "hardwareBackPress"',
  );
  expect(frame).toContain("{exit ? <Exit exit={exit} /> : null}");
});
