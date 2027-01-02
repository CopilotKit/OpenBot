import { describe, expect } from "bun:test";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { box, CONVERSATION, shoot, typed } from "./conversation-browser-scene";
import {
  browsers,
  does,
  earlier,
  holdFirstRun,
  idsRun,
  openConversation,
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
