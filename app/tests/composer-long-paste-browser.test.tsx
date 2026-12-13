import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, BrowserType, Page } from "playwright-core";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  box,
  CONVERSATION,
  type ConversationServer,
  type StoredFile,
  sendable,
  shoot as shootTo,
  startConversationServer,
  typed,
} from "./conversation-browser-scene";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * A long paste is attached to the message, not typed into the box, in a real browser.
 *
 * Asked for from dogfooding: pasting a long log into the message box dumped all of it into the box,
 * and into the message. Claude.ai, ChatGPT and Claude Code each fold a long paste away instead: an
 * attachment card ("Pasted text"), or a placeholder, that the model still reads in full. ChatGPT's
 * "Show in text field" puts it back in the box to edit.
 *
 * Here the real conversation (`ChannelChat`) and Home's box, in the app's frame, bundled from the
 * fixture beside this file, against a server on this machine that answers as the API, the runtime
 * and the thread's gateway do (`conversation-browser-scene.ts`). The person types, pastes, presses
 * the paste's tile to edit it, removes one, and sends. The paste is a real `paste` event on the box,
 * carrying its text the way a browser's clipboard hands it over.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/composer-long-paste-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as long-paste-<step>-<engine>-<theme>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const INTRO = "Here is last night's worker log. Why did job 4812 fail?";
/** A short paste: typed into the box, as it always was. */
const SNIPPET = "ERROR worker-3 job 4812: connection reset by peer";
/** A long paste: 120 lines of a worker's log, about 9,000 characters. */
const LOG = Array.from({ length: 120 }, (_, line) => {
  const minute = String(line % 60).padStart(2, "0");
  const job = 4700 + line;
  return line === 112
    ? `2026-12-08T03:${minute}:07Z ERROR worker-3 job ${job} failed: connection reset by peer (retry 3 of 3)`
    : `2026-12-08T03:${minute}:07Z INFO  worker-${line % 4} job ${job} done in ${40 + (line % 50)}ms, 0 retries`;
}).join("\n");
/** The log's last line, which a box holding the paste would show and one without it would not. */
const LOG_END = LOG.split("\n").at(-1) ?? "";
const ANSWERED =
  "Job 4812 failed after three retries: worker-3 lost its connection.";

/** A stored upload's words. */
const textOf = (file: StoredFile | undefined) =>
  file ? new TextDecoder().decode(file.bytes) : undefined;

const browsers = new Map<string, Browser>();
let server: ConversationServer;

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({ answer: ANSWERED });
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

const shoot = (page: Page, name: string) =>
  shootTo(page, shots, `long-paste-${name}`);

/**
 * A paste into the box, as the browser delivers one: a `paste` event on the box, with the copied
 * text on its clipboard, the caret at the end of what is typed.
 */
async function paste(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.press("End");
  await page.evaluate((copied) => {
    const editor = document.querySelector(
      '[contenteditable="true"][aria-label="Message"]',
    ) as HTMLElement;
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", copied);
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, text);
}

/** What the box shows. */

describe.skipIf(!asked)("a long paste is attached, not typed", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      test(`in a conversation: attached, edited back in the box, removed, and sent whole, in ${engine}, ${theme}`, async () => {
        server.reset();
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        const page = await context.newPage();
        page.on("pageerror", (error) => console.error(error));
        const name = `${engine}-${theme}`;
        try {
          await page.goto(
            `${server.origin}/channel/${CONVERSATION}?theme=${theme}`,
          );
          await box(page).waitFor({ timeout: 15_000 });

          // A short paste is typed, as it always was.
          await box(page).click();
          await page.keyboard.type(INTRO);
          await page.keyboard.press("Shift+Enter");
          await paste(page, SNIPPET);
          await page.waitForFunction(
            (snippet) =>
              document
                .querySelector('[contenteditable="true"][aria-label="Message"]')
                ?.textContent?.includes(snippet),
            SNIPPET,
          );
          await expectSettled(() => page.getByLabel(/^Remove /).count()).toBe(
            0,
          );

          // A long one is attached: a tile on the strip, and none of it in the box.
          await page.keyboard.press("Shift+Enter");
          await paste(page, LOG);
          await page
            .getByRole("button", { name: "Remove Pasted text.txt" })
            .waitFor();
          await sendable(page);
          await shoot(page, `1-pasted-${name}`);
          expect(await typed(page)).not.toContain(LOG_END);
          expect(await typed(page)).toContain(SNIPPET);
          // The whole of it went up, byte for byte.
          expect(server.scene().uploads).toEqual(["Pasted text.txt"]);
          expect(textOf([...server.scene().files.values()][0])).toBe(LOG);
          // A screen reader hears where it went.
          await expectSettled(() =>
            page.getByRole("status").filter({ hasText: "Pasted text" }).count(),
          ).toBe(1);

          // The unsent message is kept over a reload, the paste with it, still able to go back in the box.
          await page.waitForFunction(
            (log) =>
              Object.keys(localStorage).some((key) =>
                (localStorage.getItem(key) ?? "").includes(
                  JSON.stringify(log).slice(1, 200),
                ),
              ),
            LOG,
          );
          await page.reload();
          await page
            .getByRole("button", { name: "Remove Pasted text.txt" })
            .waitFor({ timeout: 15_000 });
          await sendable(page);
          expect(await typed(page)).toContain(SNIPPET);
          expect(server.scene().uploads).toEqual(["Pasted text.txt"]);

          // Pressing the tile puts it back in the box to edit, and gives its file back.
          await page
            .getByRole("button", {
              name: "Edit Pasted text.txt in the message box",
            })
            .click();
          await page.waitForFunction(
            (end) =>
              document
                .querySelector('[contenteditable="true"][aria-label="Message"]')
                ?.textContent?.includes(end),
            LOG_END,
          );
          await expectSettled(() =>
            page
              .getByRole("button", { name: "Remove Pasted text.txt" })
              .count(),
          ).toBe(0);
          await page.waitForFunction(
            () =>
              (document.activeElement as HTMLElement | null)?.isContentEditable,
          );
          await shoot(page, `2-edited-${name}`);
          expect(server.scene().removals).toEqual(["stored-1"]);

          // Start again: the question, and the log pasted twice. The second is removed.
          await page.keyboard.press("ControlOrMeta+A");
          await page.keyboard.press("Backspace");
          await page.waitForFunction(
            () =>
              (
                document.querySelector(
                  '[contenteditable="true"][aria-label="Message"]',
                )?.textContent ?? ""
              ).trim() === "",
          );
          await page.keyboard.type(INTRO);
          await paste(page, LOG);
          await page
            .getByRole("button", { name: "Remove Pasted text.txt" })
            .waitFor();
          await paste(page, LOG);
          await page
            .getByRole("button", { name: "Remove Pasted text 2.txt" })
            .waitFor();
          await sendable(page);
          await shoot(page, `3-two-pastes-${name}`);
          await page
            .getByRole("button", { name: "Remove Pasted text 2.txt" })
            .click();
          await page
            .getByRole("button", { name: "Remove Pasted text 2.txt" })
            .waitFor({ state: "detached" });
          expect((await typed(page)).trim()).toBe(INTRO);

          // Sent: the words and the one paste, which the Bot gets whole.
          await page.locator('[data-slot="composer-send"]').click();
          await page.getByText(ANSWERED).first().waitFor({ timeout: 15_000 });
          expect(server.scene().runs).toHaveLength(1);
          const parts = server.scene().runs[0] as {
            type: string;
            text?: string;
            metadata?: { attachmentId?: string; filename?: string };
          }[];
          expect(parts.filter((part) => part.type === "text")).toEqual([
            { type: "text", text: INTRO },
          ]);
          const sent = parts.filter((part) => part.type !== "text");
          expect(sent).toHaveLength(1);
          expect(sent[0]?.metadata?.filename).toBe("Pasted text.txt");
          const stored = server
            .scene()
            .files.get(sent[0]?.metadata?.attachmentId ?? "");
          expect(textOf(stored)).toBe(LOG);
          // The sent message shows the paste as its file, not as the text.
          await page.getByText("Pasted text.txt").first().waitFor();
          await expectSettled(() => page.getByText(LOG_END).count()).toBe(0);
          await shoot(page, `4-sent-${name}`);
        } finally {
          await context.close();
        }
      }, 120_000);

  for (const engine of engines)
    test(`in Home's box, which holds its files until it sends: attached, and sent whole, in ${engine}`, async () => {
      server.reset();
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => console.error(error));
      try {
        await page.goto(`${server.origin}/home`);
        await box(page).click();
        await page.keyboard.type(INTRO);
        await paste(page, LOG);
        await page
          .getByRole("button", { name: "Remove Pasted text.txt" })
          .waitFor();
        await sendable(page);
        await shoot(page, `5-home-${engine}`);
        expect(await typed(page)).not.toContain(LOG_END);
        // Nothing goes up until the first message makes the conversation.
        expect(server.scene().uploads).toEqual([]);
        // Kept in this browser over a reload, as Home keeps any file it holds.
        await page.waitForTimeout(300);
        await page.reload();
        await page
          .getByRole("button", {
            name: "Edit Pasted text.txt in the message box",
          })
          .waitFor({ timeout: 15_000 });
        await sendable(page);

        await page.locator('[data-slot="composer-send"]').click();
        await page.waitForFunction(() => window.homeSent !== undefined);
        const sent = await page.evaluate(() => window.homeSent);
        expect(sent?.text.trim()).toBe(INTRO);
        expect(sent?.files).toEqual([{ name: "Pasted text.txt", text: LOG }]);
      } finally {
        await context.close();
      }
    }, 120_000);
});
