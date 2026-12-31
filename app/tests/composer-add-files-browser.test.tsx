import { afterAll, beforeAll, describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  box,
  CONVERSATION,
  type ConversationServer,
  sendable,
  shoot as shootTo,
  startConversationServer,
  styleConversation,
  typed,
} from "./conversation-browser-scene";
import { test } from "./renderer-crash";

/**
 * Every way of adding a file to a message works, in a real browser: paste, drop, and the `+` button.
 *
 * From dogfooding: "paste files into prompt text area does not work". Pasting or dropping a file is
 * how people attach in every chat app (Claude: "drag and drop the files directly into the chat
 * window", images "copied and pasted from the clipboard"; Gemini: images dragged or pasted from a web
 * page), so each gesture is exercised here the way a browser delivers it, and each must land on the
 * strip through the same upload as the `+` button:
 *
 *  - a screenshot pasted (an image and no text);
 *  - files copied in Finder or Explorer, pasted with their names as text, as Firefox, Electron and
 *    some Chromium builds hand them over: the names used to be typed and the files dropped;
 *  - an image copied from a web page, pasted with its address as text (Safari's Copy Image);
 *  - files dropped on the conversation above the box, which used to be refused without a word;
 *  - a file dropped on the box, and one picked with `+`;
 *  - on Home, a file dropped anywhere on the page, held until the message is sent.
 *
 * Then the message is sent and the Bot gets every file, each uploaded once by the one upload path.
 * Short text still pastes as text.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/composer-add-files-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as add-files-<step>-<engine>.png.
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

const ANSWERED = "Q3 revenue was 4.2M, up from 3.1M, mostly from the north.";
const QUESTION = "What do these say about Q3?";
const SNIPPET = "north region, 1.2M";

/** A real picture, as a screenshot or a copied image would be. */
const PNG = readFileSync(
  join(import.meta.dir, "..", "public", "icon-192.png"),
).toString("base64");
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n",
).toString("base64");

/** A file as the page builds it: its name, its type, and its bytes. */
type Payload = { name: string; type: string; base64: string };
const png = (name: string): Payload => ({
  name,
  type: "image/png",
  base64: PNG,
});
const pdf = (name: string): Payload => ({
  name,
  type: "application/pdf",
  base64: PDF,
});
const csv = (name: string): Payload => ({
  name,
  type: "text/csv",
  base64: Buffer.from("region,revenue\nnorth,1.2\n").toString("base64"),
});

/**
 * A paste into the box, as the browser delivers one: a `paste` event on the box whose clipboard
 * carries these files, and this text beside them.
 */
async function paste(page: Page, files: Payload[], text = "") {
  await box(page).click();
  await page.keyboard.press("End");
  await page.evaluate(
    ({ files, text }) => {
      const clipboardData = new DataTransfer();
      for (const file of files)
        clipboardData.items.add(
          new File(
            [Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))],
            file.name,
            { type: file.type },
          ),
        );
      if (text) clipboardData.setData("text/plain", text);
      document
        .querySelector('[contenteditable="true"][aria-label="Message"]')
        ?.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData,
            bubbles: true,
            cancelable: true,
          }),
        );
    },
    { files, text },
  );
}

/**
 * Files dragged in and let go on an element, as the browser delivers a drop: `dragenter`,
 * `dragover` and `drop` on it, carrying the files. Named by selector rather than by a point, which
 * WebKit answers with nothing for a point scrolled out of view.
 */
async function drop(page: Page, at: { on: string }, files: Payload[]) {
  return page.evaluate(
    ({ at, files }) => {
      const data = new DataTransfer();
      for (const file of files)
        data.items.add(
          new File(
            [Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))],
            file.name,
            { type: file.type },
          ),
        );
      const target = document.querySelector(at.on);
      if (!target) throw new Error(`nothing at ${at.on}`);
      let accepted = false;
      for (const type of ["dragenter", "dragover", "drop"]) {
        const event = new DragEvent(type, {
          dataTransfer: data,
          bubbles: true,
          cancelable: true,
        });
        target.dispatchEvent(event);
        if (type === "dragover") accepted = event.defaultPrevented;
      }
      return {
        accepted,
        inBox: Boolean(target.closest('[aria-label="Message"]')),
      };
    },
    { at, files },
  );
}

const tile = (page: Page, name: string) =>
  page.getByRole("button", { name: `Remove ${name}` });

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
  shootTo(page, shots, `add-files-${name}`);

describe.skipIf(!asked)("every way of adding a file to a message", () => {
  for (const engine of engines) {
    test(`a long attachment name fits and the file is removable at 390px in ${engine}`, async () => {
      server.reset();
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        reducedMotion: "reduce",
      });
      const name =
        "FY26 operating review with regional notes and financial assumptions.pdf";
      try {
        await page.goto(`${server.origin}/channel/${CONVERSATION}`);
        await paste(page, [pdf(name)]);
        const remove = tile(page, name);
        await remove.waitFor();
        await sendable(page);
        if (!shots) await styleConversation(page);
        await shoot(page, `compact-phone-${engine}`);
        const fits = await remove.evaluate((button) => {
          const row = button.closest("li")?.getBoundingClientRect();
          const form = button.closest("form")?.getBoundingClientRect();
          return Boolean(
            row &&
              form &&
              row.height <= 36 &&
              row.left >= form.left &&
              row.right <= form.right,
          );
        });
        expect(fits).toBe(true);
        await remove.click();
        await remove.waitFor({ state: "detached" });
        expect(server.scene().runs).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  for (const engine of engines)
    test(`in a conversation: pasted, dropped and picked files all attach, and the Bot gets them, in ${engine}`, async () => {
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
        await page.goto(`${server.origin}/channel/${CONVERSATION}`);
        await box(page).waitFor({ timeout: 15_000 });
        await box(page).click();
        await page.keyboard.type(QUESTION);

        // A short text paste is typed, as it always was.
        await page.keyboard.press("Shift+Enter");
        await paste(page, [], SNIPPET);
        await page.waitForFunction(
          (snippet) =>
            document
              .querySelector('[contenteditable="true"][aria-label="Message"]')
              ?.textContent?.includes(snippet),
          SNIPPET,
        );

        // A screenshot: a picture and no text.
        await paste(page, [png("Screenshot 2026-12-09 at 16.40.12.png")]);
        await tile(page, "Screenshot 2026-12-09 at 16.40.12.png").waitFor();

        // Files copied in Finder, handed over with their names as text: the files, not the names.
        await paste(
          page,
          [pdf("q3-report.pdf"), csv("regions.csv")],
          "q3-report.pdf\nregions.csv",
        );
        await tile(page, "q3-report.pdf").waitFor();
        await tile(page, "regions.csv").waitFor();

        // An image copied from a web page, with its address as text: the image, not the address.
        await paste(
          page,
          [png("trend.png")],
          "https://example.com/charts/trend.png",
        );
        await tile(page, "trend.png").waitFor();
        await sendable(page);
        await shoot(page, `1-pasted-${engine}`);

        // Files let go over the conversation above the box.
        const above = { on: '[data-slot="conversation"] > :first-child' };
        const dropped = await drop(page, above, [
          png("whiteboard.png"),
          pdf("contract.pdf"),
        ]);
        expect(dropped).toEqual({ accepted: true, inBox: false });
        await tile(page, "whiteboard.png").waitFor();
        await tile(page, "contract.pdf").waitFor();

        // A file let go on the box itself.
        const onBox = await drop(
          page,
          { on: '[contenteditable="true"][aria-label="Message"]' },
          [csv("north.csv")],
        );
        expect(onBox.inBox).toBe(true);
        await tile(page, "north.csv").waitFor();

        // And one picked with the + button.
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("button", { name: "Attach a file" }).click();
        await (await chooser).setFiles({
          name: "notes.csv",
          mimeType: "text/csv",
          buffer: Buffer.from("q3,notes\n"),
        });
        await tile(page, "notes.csv").waitFor();
        await sendable(page);
        await shoot(page, `2-all-attached-${engine}`);

        // Nothing that described the files was typed: only the question and the short paste.
        const words = await typed(page);
        expect(words).toContain(QUESTION);
        expect(words).toContain(SNIPPET);
        expect(words).not.toContain("q3-report.pdf");
        expect(words).not.toContain("https://example.com");

        // Each file went up once, by the same upload the + button uses.
        expect([...server.scene().uploads].sort()).toEqual(
          [
            "Screenshot 2026-12-09 at 16.40.12.png",
            "q3-report.pdf",
            "regions.csv",
            "trend.png",
            "whiteboard.png",
            "contract.pdf",
            "north.csv",
            "notes.csv",
          ].sort(),
        );

        // Sent: the Bot gets the words and all eight files.
        await page.locator('[data-slot="composer-send"]').click();
        await page.getByText(ANSWERED).first().waitFor({ timeout: 15_000 });
        expect(server.scene().runs).toHaveLength(1);
        const parts = server.scene().runs[0] as {
          type: string;
          metadata?: { filename?: string };
        }[];
        expect(
          parts
            .filter((part) => part.type !== "text")
            .map((part) => part.metadata?.filename)
            .sort(),
        ).toEqual([...server.scene().uploads].sort());
        await shoot(page, `3-sent-${engine}`);
      } finally {
        await context.close();
      }
    }, 120_000);

  for (const engine of engines)
    test(`on Home: a file dropped anywhere on the page waits in the box and goes with the message, in ${engine}`, async () => {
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
        await page.keyboard.type(QUESTION);
        // On the page itself, around the box.
        const dropped = await drop(page, { on: '[data-testid="home-page"]' }, [
          pdf("q3-report.pdf"),
        ]);
        expect(dropped).toEqual({ accepted: true, inBox: false });
        await tile(page, "q3-report.pdf").waitFor();
        await paste(page, [png("Screenshot.png")]);
        await tile(page, "Screenshot.png").waitFor();
        await sendable(page);
        await shoot(page, `4-home-${engine}`);
        // Nothing goes up until the first message makes the conversation.
        expect(server.scene().uploads).toEqual([]);

        await page.locator('[data-slot="composer-send"]').click();
        await page.waitForFunction(() => window.homeSent !== undefined);
        const sent = await page.evaluate(() => window.homeSent);
        expect(sent?.text.trim()).toBe(QUESTION);
        expect(sent?.files.map((file) => file.name).sort()).toEqual([
          "Screenshot.png",
          "q3-report.pdf",
        ]);
      } finally {
        await context.close();
      }
    }, 120_000);
});
