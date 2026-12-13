import { afterAll, beforeAll, describe, expect } from "bun:test";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import {
  asked,
  cutOff,
  engines,
  FakeServer,
  type Look,
  NORTHWIND,
  OWN,
  open,
  shoot,
  start,
  stop,
} from "./organization-notices-browser";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * A Bot shared with somebody opens from its link, whichever of their organizations they were
 * working in.
 *
 * FOUND ON OPENBOT CLOUD, 1.2.14. Travis shared a Bot with Atai by name, in the organization they are
 * both in. Atai opened the link Travis's Sharing page gave him (`/channel/new?agent=…`) while working
 * in his own organization, which OpenBot Cloud gives everybody. The app asked for the Bot there,
 * where it isn't, the server answered 404, and the page said "This Bot isn't available to you. It may
 * be unpublished or not shared with you." Both were wrong: the share covered him, and the server's
 * rule was right. The link named the Bot and not the organization it is in.
 *
 * Here, in a real browser, Chromium and WebKit, with the real signed-in gate and the real new
 * conversation page, Dana works in her own organization and opens a link to a Bot shared with her in
 * Northwind Freight:
 *
 *   - the link as 1.2.14 wrote it, naming no organization: the app finds the one of hers that has
 *     the Bot, works there, and opens the conversation with the Bot in To:;
 *   - the link as it is written now, naming Northwind: the same, without asking anywhere else, and
 *     the address drops the organization once the app works there;
 *   - a link naming an organization she isn't in: the page says the Bot is in an organization she
 *     isn't in, and how to get in, and the app stays where she was.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/bot-link-organization-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as bot-link-organization-<step>-<engine>-<width>-<theme>.png.
 */
const SHARED = {
  ...getGetBotResponseMock().bot,
  id: "agent_8320b6f5-61cb-4ade-a99d-37d786e2a260",
  name: "All-In Desk",
  title: "Research",
  mine: false,
  canManage: false,
  systemOwned: false,
  hidden: false,
  visibility: "private" as const,
};

const UNAVAILABLE =
  "This Bot isn't available to you. It may be unpublished or not shared with you.";
const NOT_IN_IT =
  "This Bot is in an organization you're not in. Ask whoever sent the link to invite you.";

/** Two looks per engine: the desktop width light, a phone dark. */
const SHOWN: Look[] = [
  { width: 1440, height: 900, theme: "light" },
  { width: 390, height: 844, theme: "dark" },
];

beforeAll(async () => {
  if (asked) await start("bot-link-organization.fixture.tsx");
}, 120_000);

afterAll(async () => {
  await stop();
});

function inOwnOrganization(): FakeServer {
  const server = new FakeServer();
  server.active = OWN.id;
  server.sharedBot = SHARED;
  return server;
}

describe.skipIf(!asked)("a shared Bot's link", () => {
  for (const engine of engines)
    for (const look of SHOWN) {
      for (const link of [
        {
          name: "naming no organization (1.2.14's)",
          path: `/channel/new?agent=${SHARED.id}`,
        },
        {
          name: "naming its organization",
          path: `/channel/new?agent=${SHARED.id}&organization=${NORTHWIND.id}`,
        },
      ])
        test(`${link.name} opens the Bot in its organization, in ${engine}, ${look.width}, ${look.theme}`, async () => {
          const server = inOwnOrganization();
          const page = await open(engine, look, server, link.path);
          try {
            const chip = page.getByRole("button", {
              name: `Remove ${SHARED.name}`,
            });
            await chip
              .or(page.getByText(UNAVAILABLE))
              .first()
              .waitFor({ timeout: 15_000 });
            await shoot(
              page,
              "bot-link-organization",
              link.path.includes("organization=") ? "named" : "unnamed",
              engine,
              look,
            );
            await expectSettled(() => page.getByText(UNAVAILABLE).count()).toBe(
              0,
            );
            await expectSettled(() => chip.count()).toBe(1);
            // The app works in Northwind now, on the server and in the address.
            expect(server.switched).toEqual([NORTHWIND.id]);
            const at = new URL(page.url());
            expect(at.pathname).toBe("/channel/new");
            expect(at.searchParams.get("agent")).toBe(SHARED.id);
            expect(at.searchParams.get("organization")).toBeNull();
            await expectSettled(() =>
              page.getByRole("textbox", { name: "Message" }).isEnabled(),
            ).toBe(true);
            expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });
          } finally {
            await page.close();
          }
        }, 60_000);

      test(`naming an organization she isn't in says so, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const server = inOwnOrganization();
        const page = await open(
          engine,
          look,
          server,
          `/channel/new?agent=${SHARED.id}&organization=org_elsewhere`,
        );
        try {
          const said = page.getByText(NOT_IN_IT);
          await said
            .or(page.getByText(UNAVAILABLE))
            .first()
            .waitFor({ timeout: 15_000 });
          await shoot(
            page,
            "bot-link-organization",
            "not-theirs",
            engine,
            look,
          );
          await expectSettled(() => said.count()).toBe(1);
          expect(server.switched).toEqual([]);
          expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });
        } finally {
          await page.close();
        }
      }, 60_000);
    }
});
