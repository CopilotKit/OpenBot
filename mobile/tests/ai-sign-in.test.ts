/**
 * Signing in to an AI provider from the phone (src/ai-sign-in.ts): which providers it offers, what starting one
 * sends, and the connection an approved one makes.
 */
import { expect, test } from "bun:test";
import {
  canSignIn,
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
