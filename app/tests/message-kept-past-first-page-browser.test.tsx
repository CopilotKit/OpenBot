import { describe, expect } from "bun:test";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { box, CONVERSATION, shoot, typed } from "./conversation-browser-scene";
import {
  browsers,
  does,
  earlier,
  letLostGo,
  loseRuns,
  runsOf,
  send,
  server,
  startKeptMessages,
  testReloadedBeforeItWent,
} from "./kept-message-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * A KEPT MESSAGE THE CONVERSATION HAS, OR ONLY SEEMS TO HAVE.
 *
 * The rest of what message-kept-until-sent-browser.test.tsx proves, over the same server and page
 * (`kept-message-scene.ts`), in a file of its own so that no file takes longer than one may
 * (MAX_FILE_MINUTES, scripts/browser-timings.ts).
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/message-kept-past-first-page-browser.test.tsx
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
    what: " when an earlier message holds its words inside it",
    thread: earlier("look"),
    text: "ok",
  });

  /*
   * A KEPT MESSAGE THE CONVERSATION HAS, PAST ITS FIRST PAGE. A kept copy can last a month. The message
   * reached the server after all, and the conversation then went on past a page of newer messages (from
   * a phone, say): the page the next tab reads doesn't have it, and the tab said it wasn't sent and
   * offered to send it again. Now the server is asked for that one message, and a message it has is
   * let go with nothing said. A server from before `after` answers the newest page whatever the id,
   * which proves nothing: never offered to send again on no proof (a second send is the other half
   * of this), the copy is let go quietly there too.
   */
  const servers = [
    { what: "", old: false },
    { what: ", asked of a server from before after,", old: true },
  ];
  for (const engine of engines)
    for (const { what, old } of servers)
      test(`kept in a tab closed before it went, that the server has past the conversation's first page${what} is let go with nothing said, in ${engine}`, async () => {
        does.paged = true;
        does.ignoresAfter = old;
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
            /\/threads\/[^/]+\/messages$/.test(
              new URL(response.url()).pathname,
            ),
          );
          await tab.goto(
            `${server.origin}/channel/${CONVERSATION}?theme=light`,
          );
          await box(tab).waitFor({ timeout: 30_000 });
          await read;
          return tab;
        };
        const first = await open();
        // Lost on its way as far as this tab knows; the tab is closed with the message kept.
        loseRuns();
        const text = "Outline the launch plan.";
        await send(first, text);
        await does.aRunLost;
        const sentAs = does.lostIds[0];
        expect(sentAs).toBeString();
        await first.close();
        letLostGo();
        // The server has it after all, and more than a page of newer messages came after it.
        const newer = Array.from({ length: 60 }, (_, index) => [
          {
            id: `phone-ask-${index}`,
            role: "user",
            content: `From the phone ${index}`,
          },
          {
            id: `phone-answer-${index}`,
            role: "assistant",
            content: `Answered ${index}`,
          },
        ]).flat();
        server.scene().stored = [
          ...earlier("What's on today?"),
          { id: sentAs, role: "user", content: text },
          { id: "launch-answer", role: "assistant", content: "On it." },
          ...newer,
        ];
        /*
         * The next tab opens Home first and goes to the conversation from the list, as a person does: how
         * the server pages a conversation is known by then, so it reads the newest page, not all of it.
         */
        const next = await tabs.newPage();
        next.on("pageerror", (error) => console.error(error));
        const said = next.waitForResponse((response) =>
          new URL(response.url()).pathname.endsWith("/deployment"),
        );
        await next.goto(`${server.origin}/home?theme=light`);
        await box(next).waitFor({ timeout: 30_000 });
        await said;
        const read = next.waitForResponse((response) =>
          /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
        );
        await next.getByText("Overnight job failures", { exact: true }).click();
        await next.waitForURL(new RegExp(`/channel/${CONVERSATION}`), {
          timeout: 30_000,
        });
        // Its newest page: the message it kept is not in it.
        const page = new URL((await read).url());
        expect(page.searchParams.get("limit")).toBe("100");
        await next
          .getByRole("log")
          .getByText("Answered 59", { exact: true })
          .waitFor({ timeout: 30_000 });
        // The kept copy is decided on and gone: a tab opened now has nothing to decide.
        await expectSettled(() =>
          next.evaluate(() =>
            Object.keys(localStorage).some((key) => key.includes("unsent")),
          ),
        ).toBe(false);
        // at once: it is decided, and its words went nowhere: the conversation's box keeps nothing.
        expect(
          await next.evaluate(() =>
            Object.keys(localStorage).some(
              (key) =>
                key.startsWith("openbot:composer-draft:") &&
                key.includes("conversation%3Alaunch-conversation"),
            ),
          ),
        ).toBe(false);
        // The box stays empty, nothing is said, and nothing is offered to send again.
        await expectSettled(async () => (await typed(next)).trim()).toBe("");
        await shoot(next, shots, `kept-until-sent-past-first-page-${engine}`);
        // at once: the thread is read and drawn, and the kept copy decided, so anything the tab was
        // going to say about the message is on its screen.
        expect(
          await next.getByRole("button", { name: "Try again" }).count(),
        ).toBe(0);
        expect(runsOf(text)).toBe(0);
      });
});
