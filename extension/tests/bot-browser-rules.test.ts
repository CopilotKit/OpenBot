// The rules a Bot's task in the person's own browser is held to, read against real addresses: which pages it may open,
// which site a tab counts as, and that it never acts in the connected OpenBot itself.
import { describe, expect, test } from "bun:test";
import {
  clipError,
  clipText,
  ERROR_MAX,
  isOpenBotItself,
  onSite,
  openableSite,
  PAGE_TEXT_MAX,
  REFUSED,
  refuseTask,
} from "../src/background/bot-browser/rules";

const OPENBOT = "https://bot.copilotkit.ai";

describe("the pages a Bot may open in the person's browser", () => {
  test("http and https pages, by their registrable domain", () => {
    expect(openableSite("https://admin.bot.copilotkit.ai/organizations")).toBe(
      "copilotkit.ai",
    );
    expect(openableSite("https://mail.google.com/mail/u/0/#inbox")).toBe(
      "google.com",
    );
    expect(openableSite("https://www.bbc.co.uk/news")).toBe("bbc.co.uk");
    expect(openableSite("http://localhost:5173/account")).toBe("localhost");
  });

  test("nothing else: the browser's own pages, files, scripts and extensions", () => {
    for (const url of [
      "chrome://settings/passwords",
      "chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html",
      "file:///Users/sam/Documents/taxes.pdf",
      "javascript:alert(1)",
      "data:text/html,<h1>hi</h1>",
      "about:blank",
      "not an address",
      "",
      undefined,
    ])
      expect(openableSite(url)).toBeNull();
  });

  test("a tab counts as on the approved site when its registrable domain matches", () => {
    expect(onSite("https://admin.bot.copilotkit.ai/", "copilotkit.ai")).toBe(
      true,
    );
    expect(onSite("https://docs.copilotkit.ai/", " CopilotKit.ai ")).toBe(true);
    expect(onSite("https://copilotkit.ai.evil.example/", "copilotkit.ai")).toBe(
      false,
    );
    expect(onSite("https://accounts.google.com/signin", "copilotkit.ai")).toBe(
      false,
    );
    expect(onSite("chrome://settings", "settings")).toBe(false);
  });

  test("the connected OpenBot itself is never used, so a Bot can't answer its own approvals", () => {
    expect(isOpenBotItself("https://bot.copilotkit.ai/chat/123", OPENBOT)).toBe(
      true,
    );
    // Another app on the same site is the person's to allow.
    expect(isOpenBotItself("https://admin.bot.copilotkit.ai/", OPENBOT)).toBe(
      false,
    );
    expect(isOpenBotItself("http://bot.copilotkit.ai/", OPENBOT)).toBe(false);
  });
});

describe("a task refused before anything is touched", () => {
  test("an action this Recorder doesn't know asks for an update", () => {
    expect(
      refuseTask({ action: "download", site: "example.com" }, OPENBOT),
    ).toBe(REFUSED.update);
  });

  test("open: a page off the approved site, an address that isn't a web page, and OpenBot itself", () => {
    expect(
      refuseTask(
        {
          action: "open",
          url: "https://github.com/settings",
          site: "copilotkit.ai",
        },
        OPENBOT,
      ),
    ).toBe(REFUSED.otherSite("github.com", "copilotkit.ai"));
    expect(
      refuseTask(
        { action: "open", url: "file:///etc/passwd", site: "localhost" },
        OPENBOT,
      ),
    ).toBe(REFUSED.address);
    expect(
      refuseTask(
        {
          action: "open",
          url: "https://bot.copilotkit.ai/settings",
          site: "copilotkit.ai",
        },
        OPENBOT,
      ),
    ).toBe(REFUSED.openbot);
    expect(
      refuseTask(
        {
          action: "open",
          url: "https://admin.bot.copilotkit.ai/",
          site: "copilotkit.ai",
        },
        OPENBOT,
      ),
    ).toBeNull();
  });
});

describe("what one answer carries", () => {
  test("a long page is cut and says so; a short one is whole", () => {
    expect(clipText("Hello\n\n\n\nworld  \n")).toEqual({
      text: "Hello\n\nworld",
      truncated: false,
    });
    const long = clipText("a".repeat(PAGE_TEXT_MAX + 10));
    expect(long.text).toHaveLength(PAGE_TEXT_MAX);
    expect(long.truncated).toBe(true);
  });

  test("an error fits the API's limit", () => {
    expect(clipError("x".repeat(ERROR_MAX * 2))).toHaveLength(ERROR_MAX);
    expect(clipError(REFUSED.password)).toBe(REFUSED.password);
  });
});
