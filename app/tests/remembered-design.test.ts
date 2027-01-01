import { beforeEach, describe, expect, test } from "bun:test";
import { localStore } from "@openbot/shared/browser-storage";
import {
  designKey,
  designMemoryFor,
  forgetRememberedDesigns,
  rememberDesign,
  rememberedAnswer,
  rememberedDesign,
} from "@/lib/deployment/remembered-design";

/**
 * WHICH KEPT DESIGN ANSWER APPLIES (lib/deployment/remembered-design.ts): the one kept for this
 * person in this organization, never anybody else's. Written and read through the app's own helpers,
 * with ids shaped as the server makes them (Better Auth's 32-character ids, and one with a colon as a
 * company sign-in's subject can have). The whole-app proof, reloads in Chromium and WebKit, is in
 * nav-errors-browser.test.tsx.
 */
const DANA = "Yp2mZ0tQ8vNw3rLk9sHd4eFa6cJb1gXu";
const LEE = "oidc:acme|lee@acme.example";
const ACME = "Qm7hR2kW9pX4sT6vB1nC8dF3gJ5lZ0yA";
const BETA = "org_beta";

beforeEach(() => {
  forgetRememberedDesigns();
});

describe("the design answer this browser kept", () => {
  test("is the person's own, in the organization it was read in", () => {
    designMemoryFor(DANA);
    rememberDesign(ACME, true);
    rememberDesign(BETA, false);
    expect(rememberedDesign(ACME)).toBe(true);
    expect(rememberedDesign(BETA)).toBe(false);
    // Nobody else's: another person signed in here finds none, in either organization.
    designMemoryFor(LEE);
    expect(rememberedDesign(ACME)).toBeUndefined();
    expect(rememberedDesign(BETA)).toBeUndefined();
    rememberDesign(ACME, false);
    expect(rememberedDesign(ACME)).toBe(false);
    designMemoryFor(DANA);
    expect(rememberedDesign(ACME)).toBe(true);
  });

  test("before anybody is known, is the last one kept, and only that", () => {
    designMemoryFor(DANA);
    rememberDesign(BETA, false);
    rememberDesign(ACME, true);
    const read = (key: string) => localStore().getItem(key);
    // The signed-in check hasn't said who this is: the last answer kept (Dana's, in Acme).
    expect(rememberedAnswer(read, {})).toBe(true);
    // Known to be in Beta, or known to be Lee: the last one is not theirs.
    expect(rememberedAnswer(read, { organization: BETA })).toBeUndefined();
    expect(rememberedAnswer(read, { person: LEE })).toBeUndefined();
    expect(rememberedAnswer(read, { person: DANA })).toBe(true);
    expect(rememberedAnswer(read, { organization: BETA, person: DANA })).toBe(
      false,
    );
  });

  test("a value that is neither answer, or a broken pointer, is none", () => {
    const kept = new Map<string, string>([
      [designKey(ACME, DANA), "true"],
      ["openbot:design-last", "%E0%A4%A:x"],
    ]);
    const read = (key: string) => kept.get(key) ?? null;
    expect(rememberedAnswer(read, { organization: ACME, person: DANA })).toBe(
      undefined,
    );
    expect(rememberedAnswer(read, {})).toBeUndefined();
  });

  test("is never written before the signed-in check knows who this is", () => {
    rememberDesign(ACME, true);
    expect(localStore().length).toBe(0);
    expect(rememberedDesign(ACME)).toBeUndefined();
  });

  test("is forgotten whole, whoever's, and nothing is written for the person after", () => {
    localStore().setItem("openbot-sidebar:x:names", "true");
    designMemoryFor(DANA);
    rememberDesign(ACME, true);
    designMemoryFor(LEE);
    rememberDesign(BETA, true);
    forgetRememberedDesigns();
    expect(rememberedDesign(ACME)).toBeUndefined();
    expect(rememberedAnswer((key) => localStore().getItem(key), {})).toBe(
      undefined,
    );
    rememberDesign(ACME, true);
    const left = Array.from({ length: localStore().length }, (_, index) =>
      localStore().key(index),
    );
    // Only the rest of this browser's things stay.
    expect(left).toEqual(["openbot-sidebar:x:names"]);
  });
});
