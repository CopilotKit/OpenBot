import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ChatgptSourceSteps } from "@/components/imports/sources/chatgpt";
import { ClaudeSourceSteps } from "@/components/imports/sources/claude";
import { GrokSourceSteps } from "@/components/imports/sources/grok";
import { importSource } from "@/components/imports/sources/index";
import { settleReactWork } from "./settle-react-work";

/**
 * The import steps say what each assistant's own help page says, read 2026-12-08:
 *
 * - ChatGPT, help.openai.com/en/articles/7260999: "ChatGPT sends an email or SMS message when the
 *   export is ready. Exports can take up to 7 days to arrive." and "If your account uses only a
 *   phone number, check your SMS messages."
 * - Claude, support.claude.com/en/articles/9450526: "The download link will expire 24 hours after
 *   it's created, and it may work only once, so download the file right away." and "Primary Owners
 *   don't see the "Export data" button in their personal settings. Primary Owners export the whole
 *   organization's data from Organization settings > Data and privacy".
 * - Grok, x.ai/legal/faq: "Please go to your Grok mobile app or Grok.com (Settings/Data Controls) to
 *   delete or download your data." Nothing about an email or how long it takes. The Grok import
 *   brings conversations, the files the person uploaded, and projects as Bots (openbot-backend
 *   server/src/imports/importers/grok.ts).
 */

beforeAll(() =>
  GlobalRegistrator.register({ url: "http://openbot.invalid/settings/import" }),
);
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function said(Steps: () => React.ReactNode): string {
  const { container } = render(<Steps />);
  return (container.textContent ?? "").replace(/\s+/g, " ");
}

test("ChatGPT: up to 7 days, and a text for an account with only a phone number", () => {
  const text = said(ChatgptSourceSteps);
  expect(text).toContain("up to 7 days");
  expect(text).not.toContain("a few days");
  expect(text).toContain("If your account uses only a phone number");
  expect(text).toContain("texts you");
  expect(text).toContain("within 24 hours");
});

test("Claude: the link may work only once, and a Primary Owner's organization export goes through Enterprise history, not here", () => {
  const text = said(ClaudeSourceSteps);
  expect(text).toContain("24 hours");
  expect(text).toContain("may work only once");
  expect(text).toContain("Primary Owner");
  expect(text).toContain("won't see Export data in your own settings");
  expect(text).toContain("Organization settings, then Data and privacy");
  // The organization's export holds every member's chats: the server refuses it on this screen.
  expect(text).toContain(
    "holds every member's chats, so it can't be added here",
  );
  expect(text).toContain(
    "an admin connects Claude Enterprise under Admin, Enterprise history",
  );
  expect(text).not.toContain(
    "You export the whole organization's data instead",
  );
});

test("Grok: no promise of an email, and the list says what the import brings", () => {
  const text = said(GrokSourceSteps);
  expect(text).not.toMatch(/email/i);
  expect(text).toContain("Under Download account data, press Download.");

  const grok = importSource("grok");
  expect(grok?.description).toBe(
    "Bring your conversations, files and projects from Grok. Projects become Bots.",
  );
});
