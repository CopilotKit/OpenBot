/**
 * What the phone tells OpenBot it understands (src/release.ts, `OpenBot-Capabilities`): the header's name is the one
 * the server reads, generated from shared/client-capabilities.ts, each token is one the server knows, and every
 * request carries them.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CAPABILITIES_HEADER,
  CONVERSATION_WORK_TURN,
  KNOWN_CAPABILITIES,
  SHARED_CONVERSATIONS,
} from "../../shared/client-capabilities";
import { TIME_ZONE_HEADER } from "../../shared/person-time-zone";
import {
  CAPABILITIES_HEADER as PHONE_CAPABILITIES_HEADER,
  TIME_ZONE_HEADER as PHONE_TIME_ZONE_HEADER,
} from "../src/shared-copy/tool-name";

// src/release.ts reads the built app's config, which needs a phone: its source is read.
const release = readFileSync(
  join(import.meta.dir, "..", "src", "release.ts"),
  "utf8",
);

/** The tokens in `export const CAPABILITIES … = [ … ]`. */
const listed = (): string[] => {
  const list = /export const CAPABILITIES[^=]*=\s*\[([^\]]*)\]/.exec(release);
  return [...(list?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(
    (match) => match[1] as string,
  );
};

/** The names src/release.ts takes from the generated copy of shared/. */
const fromCopy = (): string[] => {
  const imported = /import \{([^}]*)\} from "\.\/shared-copy\/tool-name";/.exec(
    release,
  );
  return (imported?.[1] ?? "").split(",").map((name) => name.trim());
};

test("the header is the one the server reads, taken from the generated copy", () => {
  expect(PHONE_CAPABILITIES_HEADER).toBe(CAPABILITIES_HEADER);
  expect(fromCopy()).toContain("CAPABILITIES_HEADER");
});

test("every token the phone names is one the server knows, and the working turn is among them", () => {
  const tokens = listed();
  expect(tokens.length).toBeGreaterThan(0);
  for (const token of tokens) expect(KNOWN_CAPABILITIES).toContain(token);
  // Without it a conversation's work leaves out the person's own turn, and the phone shows nothing while a Bot
  // works on what was just sent.
  expect(tokens).toContain(CONVERSATION_WORK_TURN);
  // Without it the server hides a one-Bot shared conversation from the phone and shows a shared one as a plain group.
  expect(tokens).toContain(SHARED_CONVERSATIONS);
});

test("every request carries them, whether or not the build names a release", () => {
  expect(release).toContain('[CAPABILITIES_HEADER]: CAPABILITIES.join(" "),');
});

/*
 * The phone named no zone, so someone who only used the phone app had none kept and was briefed at 08:00 UTC,
 * midnight in California (found on OpenBot Cloud, 11 December 2026). Every request now names the phone's zone in
 * the header the server reads.
 */
test("every request names the phone's zone, in the header the server reads", () => {
  expect(PHONE_TIME_ZONE_HEADER).toBe(TIME_ZONE_HEADER);
  expect(fromCopy()).toContain("TIME_ZONE_HEADER");
  expect(release).toContain("[TIME_ZONE_HEADER]: zone");
  expect(release).toContain("const zone = deviceTimeZone();");
});
