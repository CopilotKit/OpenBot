/**
 * What the phone tells OpenBot it understands (src/release.ts, `OpenBot-Capabilities`): its copies of the header's
 * name and of each token are the ones the server reads (shared/client-capabilities.ts), and every request carries
 * them.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CAPABILITIES_HEADER,
  CONVERSATION_WORK_TURN,
  KNOWN_CAPABILITIES,
} from "../../shared/client-capabilities";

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

test("the header is the one the server reads", () => {
  expect(release).toContain(
    `export const CAPABILITIES_HEADER = "${CAPABILITIES_HEADER}";`,
  );
});

test("every token the phone names is one the server knows, and the working turn is among them", () => {
  const tokens = listed();
  expect(tokens.length).toBeGreaterThan(0);
  for (const token of tokens) expect(KNOWN_CAPABILITIES).toContain(token);
  // Without it a conversation's work leaves out the person's own turn, and the phone shows nothing while a Bot
  // works on what was just sent.
  expect(tokens).toContain(CONVERSATION_WORK_TURN);
});

test("every request carries them, whether or not the build names a release", () => {
  expect(release).toContain('[CAPABILITIES_HEADER]: CAPABILITIES.join(" "),');
});
