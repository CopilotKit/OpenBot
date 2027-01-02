import { describe, expect } from "bun:test";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { box, CONVERSATION, shoot, typed } from "./conversation-browser-scene";
import {
  browsers,
  does,
  earlier,
  groupSent,
  holdFirstRun,
  idsRun,
  openConversation,
  openGroup,
  runsOf,
  send,
  server,
  shown,
  shownOnce,
  startKeptMessages,
  testReloadedBeforeItWent,
} from "./kept-message-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * A MESSAGE IS NEVER LOST BETWEEN SEND AND THE SERVER, IN A REAL BROWSER.
 *
 * FOUND IN THE END-TO-END RUN ON STAGING: a message is drawn as sent, and the box empties, the moment
 * Send is pressed. The page sends it only once the conversation has joined its thread and read its
 * history, a second or more on a long conversation, and the run's request is then on its way. The
 * page was reloaded in that moment and the message was gone: never stored, the Bot never asked, the
 * box empty. Now it is kept in the browser until the server has started its run, and a page opened
 * after one that never got that far puts the words back in the box, says the message wasn't sent, and
 * sends it again with one press, once.
 *
 * The real conversation with the app's runtime client in Intelligence mode, as OpenBot Cloud runs it,
 * against the server in `conversation-browser-scene.ts`.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/message-kept-until-sent-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

startKeptMessages(asked);

describe.skipIf(!asked)("a message sent in a conversation", () => {
  testReloadedBeforeItWent(engines, {
    what: "",
    thread: [],
    text: "Outline the launch plan.",
  });

  /*
   * A SECOND TAB ON THE SAME CONVERSATION never says the first tab's message wasn't sent while it is
   * still on its way: the copy is kept in the tab that sent it.
   */
  for (const engine of engines)
    test(`on its way in one tab is never said as not sent in another tab of the conversation, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      // Two tabs of one browser, which share its storage.
      const tabs = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => tabs.close());
      const first = await tabs.newPage();
      await first.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await box(first).waitFor({ timeout: 30_000 });
      const run = await holdFirstRun(first);
      const text = "Outline the launch plan.";
      await send(first, text);
      await run.held;
      // The second tab opens the conversation and reads its thread while the first tab's run waits.
      const second = await tabs.newPage();
      const read = second.waitForResponse((response) =>
        /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
      );
      await second.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await box(second).waitFor({ timeout: 30_000 });
      await read;
      // The first tab's run goes on and is answered, long after the second tab read the thread.
      await run.release();
      await expectSettled(() => runsOf(text)).toBe(1);
      await expectSettled(() => shown(first, text)).toBe(1);
      // The second tab never put the words in its box nor said they weren't sent.
      await shoot(second, shots, `kept-until-sent-second-tab-${engine}`);
      // at once: the second tab read the thread long before the first tab's answer, so anything it
      // was going to say about the message is already on its screen.
      expect((await typed(second)).includes(text)).toBe(false);
      // at once: as above.
      expect(
        await second.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(runsOf(text)).toBe(1);
    });

  /*
   * A SECOND TAB OPEN WHEN THE MESSAGE IS SENT, and reading the thread again while it is on its way,
   * never takes it: the sending tab holds it while it is open.
   */
  for (const engine of engines)
    test(`on its way in one tab is never taken by a tab already open on the conversation that reads it again, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      const tabs = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => tabs.close());
      const first = await tabs.newPage();
      const second = await tabs.newPage();
      for (const tab of [first, second]) {
        await tab.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
        await box(tab).waitFor({ timeout: 30_000 });
      }
      const run = await holdFirstRun(first);
      const text = "Outline the launch plan.";
      await send(first, text);
      await run.held;
      // The second tab, open all along, reads the thread again while the first tab's run waits.
      const read = second.waitForResponse((response) =>
        /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
      );
      await second.reload();
      await box(second).waitFor({ timeout: 30_000 });
      await read;
      await run.release();
      await expectSettled(() => runsOf(text)).toBe(1);
      await expectSettled(() => shown(first, text)).toBe(1);
      await shoot(second, shots, `kept-until-sent-open-tab-${engine}`);
      // at once: the second tab read the thread long before the first tab's answer, so anything it
      // was going to say about the message is already on its screen.
      expect((await typed(second)).includes(text)).toBe(false);
      // at once: as above.
      expect(
        await second.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      // And the first tab's copy is gone once the server has it: a tab opened now says nothing.
      const later = await tabs.newPage();
      const laterRead = later.waitForResponse((response) =>
        /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
      );
      await later.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await box(later).waitFor({ timeout: 30_000 });
      await laterRead;
      await expectSettled(() => shown(later, text)).toBe(1);
      // at once: its thread is read and drawn, with the message in it.
      expect(
        await later.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(runsOf(text)).toBe(1);
    });

  /*
   * THE PAGE GOES THE MOMENT ITS FAILED SEND IS MARKED AS HANDED BACK TO THE BOX. Found in CI, in
   * WebKit on a loaded machine: a page reloaded while its run was asked for hears the run fail as it
   * goes. The kept copy was marked as handed back at once and the box saved the words a moment later,
   * and a page gone in between left the mark with no words, which reads as the person having removed
   * them: the message was lost, with nothing said. The moment is forced here, in every engine: nothing
   * the page writes after the mark is kept, as for a page that is gone.
   */
  for (const engine of engines)
    test(`whose page goes the moment its failed send is handed back is kept: back in the box, said as not sent, and Try again sends it once, in ${engine}`, async () => {
      const page = await openConversation(engine);
      await page.evaluate(() => {
        const set = Storage.prototype.setItem;
        const remove = Storage.prototype.removeItem;
        Storage.prototype.setItem = function (key: string, value: string) {
          if (document.documentElement.dataset.pageGone) return;
          set.call(this, key, value);
          if (key.includes("unsent-back"))
            document.documentElement.dataset.pageGone = "yes";
        };
        Storage.prototype.removeItem = function (key: string) {
          if (!document.documentElement.dataset.pageGone)
            remove.call(this, key);
        };
      });
      does.runsFail = true;
      const text = "Outline the launch plan.";
      await send(page, text);
      await page.locator("html[data-page-gone]").waitFor({ timeout: 30_000 });
      does.runsFail = false;
      await page.reload();
      await box(page).waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(page)).trim()).toBe(text);
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await again.click();
      await expectSettled(() => runsOf(text)).toBe(1);
      expect(does.failedIds[0]).toBeString();
      expect(idsRun(text)).toEqual([does.failedIds[0]]);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      await shownOnce(page, text);
    });

  /*
   * A BROWSER WITH NO ROOM FOR THE BOX'S WORDS KEEPS THE MESSAGE'S COPY. The copy was let go whether or
   * not the box's own save went in, on the page whose send failed and on the next one that put it back.
   * Every save of this conversation's draft is refused, as a full storage refuses it, until the
   * window's name says there is room.
   */
  for (const engine of engines)
    test(`whose words the browser has no room to save in the box is kept until it has, in ${engine}`, async () => {
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      const tabs = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => tabs.close());
      await tabs.addInitScript(
        (draft) => {
          const set = Storage.prototype.setItem;
          const full = window.name !== "has-room";
          Storage.prototype.setItem = function (key: string, value: string) {
            if (full && key.endsWith(draft)) {
              const html = document.documentElement;
              html.dataset.refused = "yes";
              throw new DOMException("No room left.", "QuotaExceededError");
            }
            set.call(this, key, value);
          };
        },
        encodeURIComponent(`conversation:${CONVERSATION}`),
      );
      const page = await tabs.newPage();
      page.on("pageerror", (error) => console.error(error));
      await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await box(page).waitFor({ timeout: 30_000 });
      does.runsFail = true;
      const text = "Outline the launch plan.";
      await send(page, text);
      await page
        .getByRole("button", { name: "Try again" })
        .waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(page)).trim()).toBe(text);
      does.runsFail = false;
      // The next page has no room either: it tries to put the words back, and is refused.
      await page.reload();
      await page.locator("html[data-refused]").waitFor({ timeout: 30_000 });
      // And one that has puts them back, said as not sent.
      await page.evaluate(() => {
        window.name = "has-room";
      });
      await page.reload();
      await box(page).waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(page)).trim()).toBe(text);
      await page
        .getByRole("button", { name: "Try again" })
        .waitFor({ timeout: 30_000 });
      expect(runsOf(text)).toBe(0);
    });

  /*
   * A QUEUED MESSAGE WHOSE SEND FAILED IS THE QUEUE'S AGAIN, and only the queue's: the next page sends
   * it from there, once, and never has it in the box as well.
   */
  for (const engine of engines)
    test(`from the queue that fails goes back to the queue alone: the next page sends it once, with nothing in the box, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const page = await openConversation(engine);
      const first = "Outline the launch plan.";
      const queued = "And the budget.";
      const run = await holdFirstRun(page);
      await send(page, first);
      await run.held;
      await box(page).click();
      await page.keyboard.type(queued);
      await page.keyboard.press("Enter");
      const waiting = page.getByRole("button", {
        name: /^Remove queued message/,
      });
      await waiting.waitFor({ timeout: 30_000 });
      does.runsFailFor = queued;
      await run.release();
      await expectSettled(() => does.failedIds.length).toBe(1);
      await waiting.waitFor({ timeout: 30_000 });
      does.runsFailFor = null;
      await page.reload();
      await box(page).waitFor({ timeout: 30_000 });
      await expectSettled(() => runsOf(queued)).toBe(1);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      // No copy is left for a later page to put back either, once its run is heard to start.
      await expectSettled(() =>
        page.evaluate(() =>
          Object.keys(localStorage).some((key) => key.includes("unsent")),
        ),
      ).toBe(false);
      expect(runsOf(queued)).toBe(1);
    });

  /*
   * A GROUP'S MESSAGE IS KEPT AS A CONVERSATION WITH ONE BOT'S IS, IN THE SAME STORE. Found in the
   * 1.5 putback list: a group kept no copy of a message on its way, so one that failed was said, and
   * after a reload the words were in the box with nothing saying they hadn't gone.
   */
  for (const engine of engines)
    test(`in a group, that cannot be sent is still said as not sent after a reload, the words back in the box once, and Try again sends it once, in ${engine}`, async () => {
      const page = await openGroup(engine);
      does.runsFail = true;
      const text = "Plan the offsite.";
      await send(page, text);
      await page
        .getByRole("button", { name: "Try again" })
        .waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(page)).trim()).toBe(text);
      does.runsFail = false;
      await page.reload();
      await box(page).waitFor({ timeout: 30_000 });
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(page)).trim()).toBe(text);
      await shoot(page, shots, `kept-until-sent-group-reloaded-${engine}`);
      expect(does.groupHeld).toEqual([]);
      await again.click();
      // Sent once more, under the id it first went under: the server can tell it again.
      await expectSettled(() => does.groupHeld.length).toBe(1);
      const firstId = does.failedIds[0] ?? "";
      expect(firstId).not.toBe("");
      expect(groupSent(text).map((post) => post.id)).toEqual([
        firstId,
        firstId,
      ]);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
    });

  for (const engine of engines)
    test(`that cannot be sent is never dropped: it says so, keeps the words, and Try again sends it once, in ${engine}`, async () => {
      does.runsFail = true;
      const page = await openConversation(engine);
      const text = "Draft the renewal note.";
      await send(page, text);
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      // The words are kept: back in the box, to go from there.
      await expectSettled(async () => (await typed(page)).includes(text)).toBe(
        true,
      );
      await shoot(page, shots, `kept-until-sent-failed-${engine}`);
      does.runsFail = false;
      await again.click();
      // Sent once: one run carries it, the conversation shows it once, and the box is empty.
      await expectSettled(() => runsOf(text)).toBe(1);
      // Under the id it first went under.
      expect(new Set(does.failedIds).size).toBe(1);
      expect(does.failedIds[0]).toBeString();
      expect(idsRun(text)).toEqual([does.failedIds[0]]);
      await shownOnce(page, text);
      await expectSettled(() => again.count()).toBe(0);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      expect(runsOf(text)).toBe(1);
    });
});
