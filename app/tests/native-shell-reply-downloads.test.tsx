import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetNativeShellForTests } from "@/lib/native-shell/shell";
import { settleReactWork } from "./settle-react-work";

/**
 * A reply in the phone app offers no Download that its web view cannot do.
 *
 * A table's Download and a code block's Download build their file in the page and hand the browser
 * a `blob:` address. Read on 2026-12-02 in the phone apps' own code: the iOS app saves only a file
 * from the app's own server address and drops this one without a word, and the Android app answers
 * "This file can't be saved from the app." So in the app's shell neither is drawn, as "Get
 * troubleshooting logs" and Audit's Export are not, and Copy stays on both.
 *
 * The table is OpenBot's own (`lib/markdown-table.tsx`) and is read here as drawn. The code block is
 * Streamdown's, hidden by a rule in `styles.css` that is read here as written.
 */

const REPLY = [
  "Here you go.",
  "",
  "```python",
  "print('hi')",
  "```",
  "",
  "| Item | Count |",
  "|---|---|",
  "| Apples | 3 |",
].join("\n");

type ShellWindow = { __OPENBOT_NATIVE_SHELL__?: unknown };

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

/** Puts the page in a phone app's shell (as its injected object says) or takes it out. */
function inShell(platform: "ios" | "android" | null) {
  const page = window as ShellWindow;
  if (platform)
    page.__OPENBOT_NATIVE_SHELL__ = { platform, version: "0.1", bridge: 1 };
  else delete page.__OPENBOT_NATIVE_SHELL__;
  forgetNativeShellForTests();
}

afterEach(() => {
  cleanup();
  inShell(null);
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

async function drawnReply() {
  const messages: Message[] = [
    { id: "u1", role: "user", content: "A table and some code, please." },
    { id: "a1", role: "assistant", content: REPLY },
  ];
  const view = render(<ChatTranscript messages={messages} restoring={false} />);
  await waitFor(() => {
    expect(view.container.querySelectorAll("tbody tr")).toHaveLength(1);
  });
  await within(document.body).findByTitle("Copy table");
  return view;
}

describe("a table in a reply", () => {
  test("in a browser, offers Download beside Copy", async () => {
    inShell(null);
    await drawnReply();
    expect(within(document.body).queryByTitle("Download table")).not.toBeNull();
    expect(within(document.body).queryByTitle("Copy table")).not.toBeNull();
  });

  for (const platform of ["ios", "android"] as const)
    test(`in the ${platform} app, offers Copy and no Download`, async () => {
      inShell(platform);
      await drawnReply();
      expect(within(document.body).queryByTitle("Download table")).toBeNull();
      expect(within(document.body).queryByTitle("Copy table")).not.toBeNull();
      expect(
        within(document.body).queryByTitle("View fullscreen"),
      ).not.toBeNull();
    });
});

describe("a code block in a reply", () => {
  const styles = readFileSync(
    join(import.meta.dir, "..", "src", "styles.css"),
    "utf8",
  );

  // The mark the rule below goes by. A Streamdown that renamed it would leave the button drawn.
  test("draws its Download as the button the shell's rule names", async () => {
    const view = await drawnReply();
    const download = view.container.querySelector(
      '[data-streamdown="code-block-download-button"]',
    );
    expect(download).not.toBeNull();
    expect(download?.getAttribute("title")).toBe("Download file");
    expect(
      view.container.querySelector(
        '[data-streamdown="code-block-copy-button"]',
      ),
    ).not.toBeNull();
  });

  test("has that button hidden in the shell and nowhere else, and Copy left alone", () => {
    const selector =
      'html[data-native-shell] [data-streamdown="code-block-download-button"]';
    const at = styles.indexOf(`${selector} {`);
    expect(at).toBeGreaterThan(-1);
    expect(styles.slice(at, styles.indexOf("}", at))).toContain(
      "display: none;",
    );
    // Only under the shell's mark: a browser keeps the button.
    expect(
      styles.split('[data-streamdown="code-block-download-button"]'),
    ).toHaveLength(2);
    expect(styles).not.toContain("code-block-copy-button");
  });
});
