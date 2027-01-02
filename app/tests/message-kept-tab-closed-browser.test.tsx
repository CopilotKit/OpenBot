import { describe, expect } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { box, CONVERSATION, shoot, typed } from "./conversation-browser-scene";
import {
  browsers,
  does,
  earlier,
  GROUP,
  idsRun,
  letLostGo,
  loseRuns,
  openConversation,
  runsOf,
  send,
  server,
  shown,
  startKeptMessages,
  testReloadedBeforeItWent,
} from "./kept-message-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * A MESSAGE KEPT IN A TAB THAT WAS CLOSED IS THE NEXT TAB'S, AND NOBODY'S AFTER A MONTH.
 *
 * The rest of what message-kept-until-sent-browser.test.tsx proves, over the same server and page
 * (`kept-message-scene.ts`), in a file of its own so that no file takes longer than one may
 * (MAX_FILE_MINUTES, scripts/browser-timings.ts).
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/message-kept-tab-closed-browser.test.tsx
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
    what: " when the conversation already holds the same short words",
    thread: earlier("ok"),
    text: "ok",
  });

  /*
   * A TAB CLOSED BEFORE THE RUN STARTED loses nothing. Found after the copy was kept in the tab
   * (`sessionStorage`): closing the tab took the message with it. Now the copy is kept where every
   * tab reads it, and the next page to open the conversation puts it back, once.
   */
  for (const engine of engines)
    test(`in a tab closed before it went is kept: the next tab puts it back once, said as not sent, and Try again sends it once, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      // Tabs of one browser, which share its storage.
      const tabs = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => tabs.close());
      const open = async () => {
        const tab = await tabs.newPage();
        tab.on("pageerror", (error) => console.error(error));
        const read = tab.waitForResponse((response) =>
          /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
        );
        await tab.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
        await box(tab).waitFor({ timeout: 30_000 });
        await read;
        return tab;
      };
      const first = await open();
      /*
       * The run is lost on its way: taken in and never started, as one that never reached the
       * runtime. Held in the browser instead, WebKit's driver lets the request go as the tab closes,
       * and the server then has the message.
       */
      loseRuns();
      const text = "Outline the launch plan.";
      await send(first, text);
      await does.aRunLost;
      const sentAs = does.lostIds[0];
      // The tab is closed while its run waits: no run with the message ever starts.
      await first.close();
      letLostGo();
      expect(runsOf(text)).toBe(0);
      const next = await open();
      // The words are back in the box, and the conversation says the message wasn't sent.
      await expectSettled(async () => (await typed(next)).trim()).toBe(text);
      const again = next.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await shoot(next, shots, `kept-until-sent-tab-closed-${engine}`);
      // Claimed once: a third tab opened now says nothing of it.
      const third = await open();
      expect(runsOf(text)).toBe(0);
      await again.click();
      // Sent once, from the box, under the id it first went under: the server can tell it again.
      await expectSettled(() => runsOf(text)).toBe(1);
      expect(sentAs).toBeString();
      expect(idsRun(text)).toEqual([sentAs]);
      await expectSettled(() => shown(next, text)).toBe(1);
      await expectSettled(async () => (await typed(next)).trim()).toBe("");
      // at once: the third tab read the thread before Try again went and was answered, so anything
      // it was going to say about the message is already on its screen.
      expect(
        await third.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(runsOf(text)).toBe(1);
    });

  /*
   * IN A GROUP TOO: the same store keeps a group's message on its way, under the same names. Found in
   * the 1.5 putback list: a group kept no copy, so a tab closed before the server answered took the
   * words with it.
   */
  for (const engine of engines)
    test(`in a group, in a tab closed before it went is kept: the next tab puts it back once, said as not sent, and Try again sends it once, in ${engine}`, async () => {
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      // Tabs of one browser, which share its storage.
      const tabs = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => tabs.close());
      const open = async () => {
        const tab = await tabs.newPage();
        tab.on("pageerror", (error) => console.error(error));
        const read = tab.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
            `/api/v2/organizations/default/conversations/${GROUP}/messages`,
        );
        await tab.goto(`${server.origin}/group/${GROUP}?theme=light`);
        await box(tab).waitFor({ timeout: 30_000 });
        await read;
        return tab;
      };
      const first = await open();
      // The message is taken in and never answered, as one that never reached the server.
      loseRuns();
      const text = "Plan the offsite.";
      await send(first, text);
      await does.aRunLost;
      const sentAs = does.lostIds[0];
      // The tab is closed while its message waits: the server never holds it.
      await first.close();
      letLostGo();
      expect(does.groupHeld).toEqual([]);
      const next = await open();
      // The words are back in the box, and the group says the message wasn't sent.
      await expectSettled(async () => (await typed(next)).trim()).toBe(text);
      const again = next.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await shoot(next, shots, `kept-until-sent-group-tab-closed-${engine}`);
      expect(does.groupHeld).toEqual([]);
      await again.click();
      // Sent once, from the box, under the id it first went under.
      await expectSettled(() => does.groupHeld.length).toBe(1);
      expect(sentAs).toBeString();
      expect(does.groupHeld.map((post) => post.id)).toEqual([sentAs ?? ""]);
      await expectSettled(async () => (await typed(next)).trim()).toBe("");
    });

  /*
   * A TAB CLOSED AFTER ITS SEND FAILED AND PUT THE WORDS BACK IN THE BOX, WHILE THE SERVER HAD THE
   * MESSAGE. The box's words are kept where every tab reads them; the record of what the failed send
   * put there was kept in the tab, and went with it. The next tab then showed the message and the same
   * words in the box, ready to send twice. Now the record outlives the tab, and the next tab takes the
   * words out again, with nothing said.
   */
  for (const engine of engines)
    test(`whose send failed in a tab closed after, while the server had it, leaves the next tab's box empty with nothing said, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      const tabs = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => tabs.close());
      const open = async () => {
        const tab = await tabs.newPage();
        tab.on("pageerror", (error) => console.error(error));
        const read = tab.waitForResponse((response) =>
          /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
        );
        await tab.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
        await box(tab).waitFor({ timeout: 30_000 });
        await read;
        return tab;
      };
      const first = await open();
      does.runsKeptThenFail = true;
      const text = "Outline the launch plan.";
      await send(first, text);
      // The send fails in the first tab: said, and its words back in the box.
      await first
        .getByRole("button", { name: "Try again" })
        .waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(first)).trim()).toBe(text);
      does.runsKeptThenFail = false;
      await first.close();
      const next = await open();
      // The thread has the message, once.
      await expectSettled(() => shown(next, text)).toBe(1);
      // Its words are taken out of the box again.
      await expectSettled(async () => (await typed(next)).trim()).toBe("");
      await shoot(next, shots, `kept-until-sent-failed-tab-closed-${engine}`);
      // at once: the thread is read and the box settled, so anything the tab was going to say about
      // the message is on its screen.
      expect(
        await next.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(runsOf(text)).toBe(0);
    });

  /*
   * WHAT A FAILED SEND LEFT IN THE BROWSER IS KEPT NO LONGER THAN A DRAFT. Found in review: the record
   * of what the send put back in the box had no date and sat outside the sweep of old drafts, so under
   * a conversation nobody opened again the person's words stayed in the browser for good. Now every
   * record kept for a box goes once nobody has come back to it in 30 days, dropped by the first box
   * opened anywhere in a visit, and a fresh one stays.
   */
  for (const engine of engines)
    test(`whose send failed is kept no longer than a draft: 30 days on, a box opened elsewhere drops all of it, and a fresh one stays, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      const text = "Outline the launch plan.";
      /** What the browser keeps for the conversation's box: its drafts and the records beside them. */
      const keptOf = (tab: Page) =>
        tab.evaluate(
          (conversation) =>
            Object.keys(localStorage)
              .filter(
                (key) =>
                  /^openbot:composer-(draft|put-back):/.test(key) &&
                  key.includes(conversation),
              )
              .sort(),
          CONVERSATION,
        );
      /**
       * A browser whose tab, its clock `daysAgo` days behind, sent the message, heard it fail while the
       * server had it, and was closed: what it kept is dated then.
       */
      const leftBehind = async (daysAgo: number) => {
        const tabs = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          reducedMotion: "reduce",
        });
        atTestEnd(() => tabs.close());
        const first = await tabs.newPage();
        first.on("pageerror", (error) => console.error(error));
        await first.addInitScript((days) => {
          const now = Date.now.bind(Date);
          Date.now = () => now() - days * 24 * 60 * 60 * 1000;
        }, daysAgo);
        const read = first.waitForResponse((response) =>
          /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
        );
        await first.goto(
          `${server.origin}/channel/${CONVERSATION}?theme=light`,
        );
        await box(first).waitFor({ timeout: 30_000 });
        await read;
        does.runsKeptThenFail = true;
        await send(first, text);
        await first
          .getByRole("button", { name: "Try again" })
          .waitFor({ timeout: 30_000 });
        await expectSettled(async () => (await typed(first)).trim()).toBe(text);
        does.runsKeptThenFail = false;
        // What the failed send put back is recorded (written once the tab holds its lock).
        await expectSettled(async () =>
          (await keptOf(first)).some((key) =>
            key.startsWith("openbot:composer-put-back:"),
          ),
        ).toBe(true);
        await first.close();
        // What the browser keeps now, read on a page of its own that runs nothing of the app.
        const peek = await tabs.newPage();
        await peek.goto(`${server.origin}/api/nothing-here`);
        const kept = await keptOf(peek);
        await peek.close();
        return { tabs, kept };
      };
      /** A tab on Home, whose box, with no conversation, opens first in this visit. */
      const home = async (tabs: BrowserContext) => {
        const tab = await tabs.newPage();
        tab.on("pageerror", (error) => console.error(error));
        await tab.goto(`${server.origin}/home?theme=light`);
        await box(tab).waitFor({ timeout: 30_000 });
        return tab;
      };
      const old = await leftBehind(31);
      const fresh = await leftBehind(0);
      const oldHome = await home(old.tabs);
      // Nothing of it is left: not the words in the box, nor what the failed send kept beside them.
      await expectSettled(() => keptOf(oldHome)).toEqual([]);
      await shoot(oldHome, shots, `kept-until-sent-old-swept-${engine}`);
      const freshHome = await home(fresh.tabs);
      // at once: Home's box has opened, so the sweep that runs as the first box opens is done.
      expect(await keptOf(freshHome)).toEqual(fresh.kept);
      // And the fresh record still does its work: the conversation has the message, so its words
      // come out of the box again, with nothing said.
      const back = await fresh.tabs.newPage();
      const read = back.waitForResponse((response) =>
        /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
      );
      await back.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await box(back).waitFor({ timeout: 30_000 });
      await read;
      await expectSettled(async () => (await typed(back)).trim()).toBe("");
      // at once: the thread is read and the box settled, so anything the tab was going to say about
      // the message is on its screen.
      expect(
        await back.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(runsOf(text)).toBe(0);
    });

  /*
   * A SEND THAT FAILS AFTER THE PERSON WENT TO ANOTHER SCREEN. Its box is gone, so nothing took the
   * words back, and the conversation opened again showed neither the words nor that they weren't sent.
   */
  for (const engine of engines)
    test(`that fails once the person has gone to another screen is back in the box when they return, said as not sent, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const page = await openConversation(engine);
      // From Home into the conversation, so Back is the way out of it.
      await page.goto(`${server.origin}/home?theme=light`);
      await box(page).waitFor({ timeout: 30_000 });
      const enter = async () => {
        await page.getByText("Overnight job failures", { exact: true }).click();
        await page.waitForURL(new RegExp(`/channel/${CONVERSATION}`), {
          timeout: 30_000,
        });
        await page
          .getByRole("log")
          .getByText("Done earlier.", { exact: true })
          .waitFor({ timeout: 30_000 });
      };
      await enter();
      loseRuns();
      const text = "Outline the launch plan.";
      await send(page, text);
      await does.aRunLost;
      await page.goBack();
      await page.getByTestId("home-page").waitFor({ timeout: 30_000 });
      letLostGo();
      // The page has let go of the message: it holds its copy's lock for as long as it is sending it.
      await expectSettled(() =>
        page.evaluate(async () =>
          ((await navigator.locks.query()).held ?? []).some((lock) =>
            lock.name?.includes("unsent"),
          ),
        ),
      ).toBe(false);
      await enter();
      await expectSettled(async () => (await typed(page)).trim()).toBe(text);
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await again.click();
      await expectSettled(() => runsOf(text)).toBe(1);
      expect(idsRun(text)).toEqual([does.lostIds[0]]);
    });
});
