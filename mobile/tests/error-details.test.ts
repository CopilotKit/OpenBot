/**
 * "Share details" sends what finds a failure on the server, and nothing anybody wrote: a screen's ids are kept, a
 * draft message or a sign-in's code in its address is not.
 */
import { expect, test } from "bun:test";
import { detailsText } from "../src/error-details";

const phone = {
  release: "1.2.4",
  appVersion: "1.2.4",
  build: "57",
  updateId: "0b9e5a52-1c1f-4a07-9c4b-1a5f3b7e9d10",
  os: "ios",
  osVersion: "27.2.1",
  device: "iPhone Duo",
  server: "https://cloud.openbot.ai",
  at: new Date("2026-12-01T23:51:55.000Z"),
};

test("a failed reply names its conversation, its run, the app and the phone", () => {
  expect(
    detailsText(
      "fetch failed",
      {
        screen: "/conversation",
        params: { channelId: "conv_1", agentId: "agent_0ac6a0a8" },
        runId: "run_9",
      },
      phone,
    ),
  ).toBe(
    [
      "Error: fetch failed",
      "Screen: /conversation",
      "Conversation: conv_1",
      "Bot: agent_0ac6a0a8",
      "Run: run_9",
      "OpenBot: 1.2.4",
      "App: 1.2.4 (57)",
      "Update: 0b9e5a52-1c1f-4a07-9c4b-1a5f3b7e9d10",
      "Phone: iPhone Duo, ios 27.2.1",
      "Server: https://cloud.openbot.ai",
      "When: 2026-12-01T23:51:55.000Z",
    ].join("\n"),
  );
});

test("what a person wrote, or a sign-in's code, never leaves in the address", () => {
  const text = detailsText(
    "Couldn't send your message.",
    {
      screen: "/conversation",
      params: { channelId: "conv_1", draft: "my secret plan", code: "abc123" },
    },
    phone,
  );
  expect(text).toContain("Conversation: conv_1");
  expect(text).not.toContain("my secret plan");
  expect(text).not.toContain("abc123");
});

test("a problem that showed no error still says the app, the phone and the server", () => {
  const text = detailsText(
    undefined,
    {},
    { ...phone, release: undefined, build: null, updateId: null, device: null },
  );
  expect(text).toBe(
    [
      "OpenBot: version not known",
      "App: 1.2.4",
      "Phone: ios 27.2.1",
      "Server: https://cloud.openbot.ai",
      "When: 2026-12-01T23:51:55.000Z",
    ].join("\n"),
  );
});
