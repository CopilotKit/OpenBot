import { describe, expect, test } from "bun:test";
import { OUTSIDE_STEPS, type OutsideStep } from "../shared/outside-steps";
import { pageSays, staleDocs } from "./outside-steps";

/**
 * The daily check that every step in another product's screens still matches that product's docs
 * (scripts/outside-steps.ts), against the docs' own markup as read on 12 Dec 2026. No network here:
 * the daily run reads the pages live.
 */

/** learn.chatgpt.com/docs/auth, the device code items, as served. */
const CODEX_AUTH_PAGE =
  "<ol><li>Enable device code login in your ChatGPT security settings (personal account) or ChatGPT workspace permissions (workspace admin).</li><li>Open the link in your browser, sign in, then enter the one-time code.</li></ol>";

/** help.openai.com article 7967234, its link to ChatGPT's security settings, as served. */
const MFA_PAGE =
  '<li><p>Go to <a href="https://chatgpt.com/#settings/Security" target="_blank" rel="noopener noreferrer">ChatGPT settings</a>.</p></li><li><p>Select <b>Security and login</b>.</p></li>';

const PAGES: Record<string, string> = {
  "https://learn.chatgpt.com/docs/auth": CODEX_AUTH_PAGE,
  "https://help.openai.com/en/articles/7967234": MFA_PAGE,
};

describe("the daily docs check", () => {
  test("finds each quote in its doc as the vendor serves it", async () => {
    expect(
      await staleDocs(OUTSIDE_STEPS, async (url) => PAGES[url] ?? ""),
    ).toEqual([]);
  });

  test("says which step went stale when a doc stops saying its quote", async () => {
    const moved: Record<string, string> = {
      ...PAGES,
      "https://learn.chatgpt.com/docs/auth":
        "<li>Turn on device sign-in under Settings, then Connected apps.</li>",
    };
    const stale = await staleDocs(
      OUTSIDE_STEPS,
      async (url) => moved[url] ?? "",
    );
    expect(stale.map((line) => line.split(":")[0])).toEqual([
      "chatgptDeviceCodeYours",
      "chatgptDeviceCodeWorkspace",
      "chatgptDeviceCodePage",
    ]);
  });

  test("a doc that can't be read is stale too, never skipped", async () => {
    const stale = await staleDocs(OUTSIDE_STEPS, async () => {
      throw new Error("503");
    });
    const steps: Record<string, OutsideStep> = OUTSIDE_STEPS;
    const docs = Object.values(steps).flatMap((step) => step.docs);
    expect(stale).toHaveLength(docs.length);
  });

  test("reads a quote across tags and line breaks", () => {
    expect(
      pageSays(
        "<p>Enable device code login in your <b>ChatGPT security\n settings</b></p>",
        "Enable device code login in your ChatGPT security settings",
      ),
    ).toBe(true);
  });
});
