import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CHATGPT_DEVICE_CODE_OFF,
  OUTSIDE_STEPS,
  type OutsideStep,
  USE_AN_API_KEY_INSTEAD,
} from "./outside-steps";

/**
 * Every step OpenBot gives in another product's own screens is held to that product's own docs
 * (shared/outside-steps.ts), so it can be re-read in one place, and `scripts/outside-steps.ts` reads
 * each doc live every day.
 *
 * FOUND IN USE (12 Dec 2026): the ChatGPT sign-in said "Under Security and login, switch on “Enable
 * device code sign-in”", a section and a switch OpenAI's own docs name nowhere, and nothing said a
 * work account's admin has to turn it on.
 */

/** Each product's own sites: a step's docs and links are on one of them. */
const VENDOR_SITES: Record<string, readonly string[]> = {
  ChatGPT: ["openai.com", "chatgpt.com"],
};

const onSite = (url: string, sites: readonly string[]) => {
  const host = new URL(url).hostname;
  return sites.some((site) => host === site || host.endsWith(`.${site}`));
};

const steps = Object.entries(OUTSIDE_STEPS) as [string, OutsideStep][];

describe("a step in another product's screens says what its own docs say", () => {
  test.each(steps)("%s is backed by its vendor's own docs", (_id, step) => {
    const sites = VENDOR_SITES[step.product];
    expect(sites).toBeDefined();
    expect(step.docs.length).toBeGreaterThan(0);
    for (const doc of step.docs) {
      expect(doc.url.startsWith("https://")).toBe(true);
      expect(onSite(doc.url, sites ?? [])).toBe(true);
      expect(doc.quote.trim().length).toBeGreaterThan(0);
    }
    expect(step.read).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // A link opens on the vendor's own site, at an address one of its docs gives.
    if (step.opens) {
      expect(onSite(step.opens, sites ?? [])).toBe(true);
      const opens = step.opens.replace(/^https:\/\//, "");
      expect(step.docs.some((doc) => doc.quote.includes(opens))).toBe(true);
    }
  });

  test("the device code sign-in covers a personal account, a workspace, and a key instead", () => {
    expect(CHATGPT_DEVICE_CODE_OFF).toContain(
      OUTSIDE_STEPS.chatgptDeviceCodeYours.says,
    );
    expect(CHATGPT_DEVICE_CODE_OFF).toContain(
      OUTSIDE_STEPS.chatgptDeviceCodeWorkspace.says,
    );
    expect(CHATGPT_DEVICE_CODE_OFF).toContain(USE_AN_API_KEY_INSTEAD);
  });
});

/** The screens that sign a person in to an AI provider, on the web and on the phone. */
const CONNECT_SCREENS = [
  "app/src/components/settings/chatgpt-browser-sign-in.tsx",
  "app/src/components/settings/ai-connection-chooser.tsx",
  "mobile/src/ai-sign-in.ts",
  "mobile/src/ai-sign-in-panel.tsx",
];

const VENDORS = "ChatGPT|OpenAI|Claude|Anthropic|Gemini|Google|Grok|xAI";

describe("the connect screens name another product's places only as its docs do", () => {
  const root = join(import.meta.dir, "..");
  const quoted = steps.flatMap(([, step]) =>
    step.docs.map((doc) => doc.quote.toLowerCase()),
  );

  test.each(CONNECT_SCREENS)("%s", (file) => {
    const text = readFileSync(join(root, file), "utf8");
    // A section or a switch in another product, by name: "Under Security and login, switch on “…”".
    expect(text.match(/\bUnder [A-Z][\w ]+,/g) ?? []).toEqual([]);
    expect(text.match(/switch on “/g) ?? []).toEqual([]);
    // "ChatGPT's security settings": the kind of settings is one the vendor's own docs name.
    for (const match of text.matchAll(
      new RegExp(`\\b(?:${VENDORS})(?:'s)? (\\w+) settings\\b`, "g"),
    )) {
      const kind = `${match[1]} settings`.toLowerCase();
      expect({
        said: match[0],
        backed: quoted.some((q) => q.includes(kind)),
      }).toEqual({
        said: match[0],
        backed: true,
      });
    }
  });
});
