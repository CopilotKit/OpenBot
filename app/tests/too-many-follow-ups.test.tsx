import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Page, Request } from "playwright-core";
import { waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import {
  asked,
  engines,
  FakeServer,
  LOOKS,
  NORTHWIND,
  open,
  shoot,
  start,
  stop,
} from "./organization-notices-browser";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * Two places #2515's handling of 429 (too many requests from this person for now) did not reach:
 *
 * - A save that worked, whose refresh after it was refused 429. The save's `onSuccess` waits for the
 *   refresh, and the refused read was asked again only after its Retry-After, doubled each time, up to
 *   a minute: the button said "Saving…" all that time about a save that was done.
 * - A conversation's history read, which is not a query. Refused 429, it counted as a failed read,
 *   three tries inside one Retry-After said "Couldn't load earlier messages" about a conversation
 *   that had lost nothing, and it was never read again.
 *
 * In a real browser, Chromium and WebKit, with the API and the runtime answered at their own
 * addresses, each refusing for a while from its first 429 as a limiter does:
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/too-many-follow-ups.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as too-many-follow-ups-<step>-<engine>-<width>-<theme>.png.
 */
beforeAll(async () => {
  if (asked) await start("too-many-follow-ups.fixture.tsx");
}, 120_000);

afterAll(async () => {
  await stop();
});

/** How long the server refuses from its first 429, and the Retry-After it gives: longer than "at once". */
const REFUSED_FOR_SECONDS = 5;
const TOO_MANY = "Too many requests. Try again in a moment.";
const HISTORY_UNAVAILABLE =
  "Couldn't load earlier messages. You can keep using this conversation.";
const SAVED = "Your name has been saved.";

/**
 * The moment each page starts at, on its own clock (browser-clock-pinned.test.ts says why). The clock
 * moves on from it as the real one does: the app waits out each Retry-After against the page's Date.
 */
const DRAWN_AT = "2026-12-10T12:00:00Z";
const pinClock = (page: Page) => page.clock.install({ time: DRAWN_AT });

/** Refuses an address 429 from the first time it is asked after `arm`, for REFUSED_FOR_SECONDS. */
class Limiter {
  private armed = false;
  private until = 0;
  refused = 0;
  arm() {
    this.armed = true;
  }
  /** The 429 to answer with now, or undefined to answer as usual. */
  refuse() {
    if (this.armed) {
      this.armed = false;
      this.until = Date.now() + REFUSED_FOR_SECONDS * 1000;
    }
    if (Date.now() >= this.until) return undefined;
    this.refused += 1;
    return {
      status: 429,
      json: {
        type: "https://open.bot/errors/rate-limited",
        title: "Too many requests.",
        status: 429,
        detail: TOO_MANY,
        code: "RATE_LIMITED",
        category: "rate_limit",
        retryable: true,
        requestId: "req_test",
        traceId: "trace_test",
      },
      contentType: "application/problem+json",
      headers: { "Retry-After": String(REFUSED_FOR_SECONDS) },
    };
  }
}

const OPENING = [
  {
    id: "asked",
    role: "user",
    content: "What is 586 plus 637? Reply with the number only.",
  },
  { id: "answered", role: "assistant", content: "1223" },
];
const LATER = {
  id: "later",
  role: "assistant",
  content: "Freight is on time.",
};

/** The Bot the conversation is with, as the API's Bot read gives it. */
const BOT = {
  id: "general-assistant",
  name: "General Assistant",
  title: "",
  roleDescription: "",
  avatarSeed: "General Assistant",
  lastConversationAt: null,
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private",
};

class FollowUpServer extends FakeServer {
  name = "Dana Whitfield";
  /** The person's own read (`people/me`), which saving their name refreshes. */
  person = new Limiter();
  /** How many of the person's reads were answered, not refused, since their name was saved. */
  personAnsweredSinceSave = 0;
  /** The conversation's history, read from the runtime. */
  history = new Limiter();
  stored: unknown[] = OPENING;

  override answer(request: Request) {
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    if (path.startsWith("/api/copilotkit")) return this.runtime(path);
    const rest =
      path.match(/^\/api\/v2\/organizations\/([^/]+)(\/.*)$/)?.[2] ?? "";
    if (path.startsWith(`/api/v2/organizations/${NORTHWIND.id}/`)) {
      if (rest === "/people/me" && method === "PATCH") {
        this.name = (request.postDataJSON() as { name: string }).name;
        this.person.arm();
        this.personAnsweredSinceSave = 0;
        return { status: 200, json: { person: this.me() } };
      }
      if (rest === "/people/me" && method === "GET") {
        const refused = this.person.refuse();
        if (refused) return refused;
        this.personAnsweredSinceSave += 1;
        return {
          status: 200,
          json: { person: this.me(), openbotVersion: "v1.2.3" },
        };
      }
      if (rest === "/bots/general-assistant" && method === "GET")
        return { status: 200, json: { bot: BOT } };
      if (/^\/conversations\/[^/]+\/voice-sessions$/.test(rest))
        return { status: 200, json: { sessions: [], nextCursor: null } };
    }
    return super.answer(request);
  }

  private me() {
    return personBody({
      id: "dana",
      name: this.name,
      email: "dana@example.com",
      role: "user",
    });
  }

  private runtime(path: string) {
    if (path === "/api/copilotkit/info")
      return {
        status: 200,
        json: {
          version: "fixture",
          agents: {
            "general-assistant": { description: "Fixture", capabilities: {} },
          },
          mode: "intelligence",
          intelligence: { wsUrl: "ws://openbot.test/client" },
          telemetryDisabled: true,
        },
      };
    // Joining a thread with nothing to replay: what the conversation shows is its stored history.
    if (path.endsWith("/connect")) return { status: 204, json: undefined };
    if (/\/threads\/[^/]+\/messages$/.test(path))
      return (
        this.history.refuse() ?? {
          status: 200,
          json: { messages: this.stored },
        }
      );
    return this.notFound();
  }
}

/**
 * Whether `words` are on screen at some moment within `ms`, looked for every 100 ms: a hold, for
 * words that must never show while the server refuses.
 */
async function seenWithin(page: Page, words: string, ms: number) {
  const until = Date.now() + ms;
  // Clock-bound on purpose: a hold proving the words never show for the whole time the server
  // refuses (its Retry-After); seeing them only ends the hold early, as a failure.
  while (Date.now() < until) {
    if (
      await page
        .getByText(words, { exact: true })
        .isVisible()
        .catch(() => false)
    )
      return true;
    await page.waitForTimeout(100);
  }
  return false;
}

describe.skipIf(!asked)(
  "429 after a save, and on a conversation's history",
  () => {
    for (const engine of engines)
      test(`a save whose refresh is refused says it is saved at once, and the refresh comes in after, in ${engine}`, async () => {
        const look = LOOKS[0];
        const server = new FollowUpServer();
        const page = await open(engine, look, server, "/profile", pinClock);
        try {
          const signedInAs = page.getByTestId("signed-in-as");
          await signedInAs.getByText("Dana Whitfield").waitFor({
            timeout: 15_000,
          });
          await page.getByLabel("Name").fill("Dana Okafor");
          await page.getByRole("button", { name: "Save name" }).click();
          // The save is done as soon as the server says so: it says so while the refresh after it,
          // refused and so asked again only after its Retry-After, has still not been answered.
          await waitUntil(
            () =>
              page
                .getByText(SAVED, { exact: true })
                .isVisible()
                .catch(() => false),
            "the profile to say the name was saved",
          );
          const savedAtOnce = server.personAnsweredSinceSave === 0;
          const button = (
            await page.locator("button[type=submit]").innerText()
          ).trim();
          await shoot(page, "too-many-follow-ups", "saved", engine, look);
          // The refresh, asked again quietly after the Retry-After, brings the new name in.
          const refreshed = await signedInAs
            .getByText("Dana Okafor")
            .waitFor({ timeout: 20_000 })
            .then(
              () => true,
              () => false,
            );
          await shoot(page, "too-many-follow-ups", "refreshed", engine, look);
          await expectSettled(async () => ({
            refused: server.person.refused > 0,
            savedAtOnce,
            button,
            refreshed,
            tooManySaid: await page.getByText(TOO_MANY).count(),
          })).toEqual({
            refused: true,
            savedAtOnce: true,
            button: "Save name",
            refreshed: true,
            tooManySaid: 0,
          });
        } finally {
          await page.close();
        }
      }, 60_000);

    for (const engine of engines)
      test(`a conversation whose history read is refused keeps showing, then loads, and never says it is unavailable, in ${engine}`, async () => {
        const look = LOOKS[0];
        const server = new FollowUpServer();
        server.history.arm();
        const page = await open(
          engine,
          look,
          server,
          "/conversation",
          pinClock,
        );
        try {
          const box = page.getByRole("textbox", { name: "Message" });
          await box.waitFor({ timeout: 15_000 });
          // While it is refused: the conversation stays open, and says nothing is lost.
          await page.waitForTimeout(2_500);
          await shoot(
            page,
            "too-many-follow-ups",
            "opening-refused",
            engine,
            look,
          );
          const whileRefused = {
            refused: server.history.refused > 0,
            composer: await box.isVisible(),
            unavailable: await page.getByText(HISTORY_UNAVAILABLE).count(),
          };
          const opened = {
            unavailableSeen: await seenWithin(
              page,
              HISTORY_UNAVAILABLE,
              REFUSED_FOR_SECONDS * 1000,
            ),
            loaded: await page
              .getByText("1223", { exact: true })
              .waitFor({ timeout: 20_000 })
              .then(
                () => true,
                () => false,
              ),
          };
          await shoot(
            page,
            "too-many-follow-ups",
            "opening-loaded",
            engine,
            look,
          );

          // Shown, then refreshed for a Bot's line and refused: what is shown stays, and the line comes in.
          server.stored = [...OPENING, LATER];
          server.history.arm();
          const before = server.history.refused;
          await page.evaluate(() =>
            (window as unknown as { botSaid: (text: string) => void }).botSaid(
              "Freight is on time.",
            ),
          );
          await page.waitForTimeout(2_500);
          await shoot(
            page,
            "too-many-follow-ups",
            "refresh-refused",
            engine,
            look,
          );
          const refreshRefused = {
            refused: server.history.refused > before,
            kept: await page.getByText("1223", { exact: true }).isVisible(),
          };
          const refreshed = {
            unavailableSeen: await seenWithin(
              page,
              HISTORY_UNAVAILABLE,
              REFUSED_FOR_SECONDS * 1000,
            ),
            loaded: await page
              .getByText(LATER.content, { exact: true })
              .waitFor({ timeout: 20_000 })
              .then(
                () => true,
                () => false,
              ),
            kept: await page.getByText("1223", { exact: true }).isVisible(),
          };
          await shoot(
            page,
            "too-many-follow-ups",
            "refresh-loaded",
            engine,
            look,
          );

          expect({ whileRefused, opened, refreshRefused, refreshed }).toEqual({
            whileRefused: { refused: true, composer: true, unavailable: 0 },
            opened: { unavailableSeen: false, loaded: true },
            refreshRefused: { refused: true, kept: true },
            refreshed: { unavailableSeen: false, loaded: true, kept: true },
          });
        } finally {
          await page.close();
        }
      }, 90_000);
  },
);
