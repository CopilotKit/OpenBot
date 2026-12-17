import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  invitationIn,
  rememberInvitationLink,
  takeInvitationLink,
} from "../src/lib/organizations/invitation-link";
import { refuseStorage } from "./refused-storage";

/**
 * An invitation's link is kept while its person signs in, and followed once.
 *
 * The rule that matters is what may be kept: an invitation's own address and nothing else, so a
 * link can never choose where a person lands after signing in.
 *
 * Kept in the tab's own `sessionStorage`, a real one (happy-dom's), which every test finds empty
 * (tests/support/each-test-starts-clean.ts).
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const KEY = "openbot.invitation-link";

describe("an invitation's link across sign-in", () => {
  test("is remembered when a signed-out person opens it, and followed once", () => {
    rememberInvitationLink("/invitations/5b0f6f0e-6f0b-4c0e-9d57-0d6f3a5f9a11");
    expect(window.sessionStorage.getItem(KEY)).toBe(
      "5b0f6f0e-6f0b-4c0e-9d57-0d6f3a5f9a11",
    );
    expect(takeInvitationLink()).toBe("5b0f6f0e-6f0b-4c0e-9d57-0d6f3a5f9a11");
    // Home after that is home.
    expect(takeInvitationLink()).toBeUndefined();
  });

  test("nothing but an invitation's own address is kept", () => {
    for (const address of [
      "/",
      "/invitations",
      "/invitations/",
      "/settings/organization",
      "/invitations/abc/accept",
      "/invitations/abc?next=https://elsewhere.example",
      "/invitations/../admin",
      "//elsewhere.example/invitations/abc",
      `/invitations/${"a".repeat(129)}`,
    ]) {
      rememberInvitationLink(address);
      expect(takeInvitationLink(), address).toBeUndefined();
    }
  });

  test("something else written where the link is kept is not followed", () => {
    window.sessionStorage.setItem(KEY, "../admin");
    expect(takeInvitationLink()).toBeUndefined();
    window.sessionStorage.setItem(KEY, "abc/accept");
    expect(takeInvitationLink()).toBeUndefined();
  });

  test("a tab whose storage is refused keeps the link in memory for this page, and nothing throws", () => {
    refuseStorage("sessionStorage", "Chrome");
    expect(() => rememberInvitationLink("/invitations/abc")).not.toThrow();
    expect(takeInvitationLink()).toBe("abc");
    expect(takeInvitationLink()).toBeUndefined();
  });

  test("the invitation an address names", () => {
    expect(invitationIn("/invitations/abc_DEF-123")).toBe("abc_DEF-123");
    expect(invitationIn("/invitations/abc def")).toBeUndefined();
  });
});
