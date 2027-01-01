import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Page, Request } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import {
  APPROVAL_PREFERENCES_PATH,
  APPROVAL_RULES_PATH,
  APPROVAL_SETTINGS_PATH,
  APPROVALS_PATH,
  approvalInboxResponse,
  CONVERSATION_GRANTS_PATH,
  PERSON_APPROVAL_RULES_PATH,
  QUESTIONS_PATH,
} from "./approvals-api";
import {
  JOIN_CALLS,
  LINKED,
  waitingJoinRequests,
} from "./join-request-cards.calls";
import {
  asked,
  cutOff,
  engines,
  FakeServer,
  LOOKS,
  open,
  shoot,
  start,
  stop,
} from "./organization-notices-browser";
import { test } from "./renderer-crash";

/**
 * The cards for requests to join an organization hold their layout in a conversation, in the app's
 * look, light and dark, wide and at a phone's width (join-request-cards.fixture.tsx): the admin's
 * list, letting somebody in and turning somebody down, each waiting and done, one refused; and a
 * member's own ask, which never names the organization.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/join-request-cards-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each scene is saved as join-cards-<scene>-<engine>-<width>-<theme>.png.
 */

/** The approvals API's answers, read once: the fake server answers as it goes. */
const approvals = new Map<string, unknown>();

class Server extends FakeServer {
  override answer(request: Request) {
    const path = new URL(request.url()).pathname;
    if (approvals.has(path)) return { status: 200, json: approvals.get(path) };
    return this.notFound();
  }
}

/** Sideways scroll, a control past the edge, or a card's contents past the card. */
async function spilling(page: Page) {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const card of document.querySelectorAll(
      "figure[data-settings-card], [data-slot=decision-card]",
    )) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)
          out.push(child.textContent?.trim().slice(0, 40) ?? child.tagName);
      }
    }
    return [...new Set(out)];
  });
}

beforeAll(async () => {
  if (!asked) return;
  for (const path of [
    APPROVALS_PATH,
    QUESTIONS_PATH,
    APPROVAL_PREFERENCES_PATH,
    PERSON_APPROVAL_RULES_PATH,
    CONVERSATION_GRANTS_PATH,
    APPROVAL_SETTINGS_PATH,
    APPROVAL_RULES_PATH,
  ]) {
    const response = approvalInboxResponse(path, {
      requests: waitingJoinRequests(),
    });
    if (response) approvals.set(path, await response.json());
  }
  await start("join-request-cards.fixture.tsx");
}, 120_000);

afterAll(async () => {
  await stop();
});

describe.skipIf(!asked)("the cards for requests to join", () => {
  for (const engine of engines)
    for (const look of LOOKS)
      for (const scene of ["admin", "member"] as const)
        test(`the ${scene}'s cards in ${engine}, ${look.width}, ${look.theme}`, async () => {
          const page = await open(
            engine,
            { ...look, height: 2400 },
            new Server(),
            `/conversation/${scene}`,
          );
          try {
            const calls = JOIN_CALLS.filter((call) => call.scene === scene);
            await page
              .getByRole("region", { name: "Waiting for your approval" })
              .waitFor({ timeout: 15_000 });
            await expectSettled(() =>
              page.locator("figure[data-settings-card]").count(),
            ).toBe(calls.filter((call) => call.state !== "waiting").length);
            await shoot(page, "join-cards", scene, engine, look);
            expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });
            expect(await spilling(page)).toEqual([]);
            if (scene === "member") {
              // at once: the page is settled above; the member's side never names the organization.
              // What we draw only: the person's own message, which carries the link, is theirs.
              const cards = await page
                .locator(
                  'figure[data-settings-card], [data-slot="decision-card"]',
                )
                .allInnerTexts();
              expect(cards.length).toBeGreaterThan(0);
              expect(cards.join(" ")).not.toContain(LINKED);
            } else {
              // Each person is drawn as the Requests section draws them: their picture first.
              await expectSettled(() =>
                page.locator("[data-join-person] [data-slot=avatar]").count(),
              ).toBeGreaterThan(0);
            }
          } finally {
            await page.close();
          }
        }, 60_000);
});
