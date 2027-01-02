import { afterAll, beforeAll, describe, expect } from "bun:test";
import { CHECKS_SAID } from "@openbot/shared/coordinator";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { getGetChiefOfStaffResponseMock } from "@/lib/api/generated/chief-of-staff/chief-of-staff.msw";
import { getGetConversationResponseMock } from "@/lib/api/generated/conversations/conversations.msw";
import { getGetArtifactCollaborationSettingResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT_ID,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * A CHAT'S HEAD FOLDS WHAT IT CAN'T FIT INTO ITS OPTIONS, AND NOTHING IN IT OVERLAPS.
 *
 * Found on staging, at a computer with the side panel open: in the Chief of Staff's conversation the
 * head's "All tasks · Made · Settings" were drawn over its Work button ("Settings" and "Work" on top of
 * each other) and the name was cut to three letters. The lists hid only below one fixed width, which
 * knew nothing of the controls beside them or of the side panel narrowing the chat.
 *
 * Drawn by the real conversation route in the app's frame, with the app's stylesheet, against a server
 * that offers the redesign, main chats, voice and shared conversations and makes this conversation the
 * Chief of Staff's (so the head carries every link and control it can), at computer widths with the
 * side panel open and shut. At each: no two of the head's controls overlap, the name keeps a readable
 * width, and everything the head carries is either in it or a row of its Chat options. A group
 * conversation's head, drawn by the group's own route under a long title, is held to the same, with
 * what it folds a row of its Subthread options. It is a shared conversation four colleagues have open,
 * started by the reader, a Bot Admin, so its head also carries their faces, who it reaches and Keep
 * private: where those crowded the title down to a few letters before.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/chat-head-fold-browser.test.tsx
 *
 * In Chromium and WebKit both, unless OPENBOT_APP_ENGINES names others. OPENBOT_APP_SHOTS=<dir> saves
 * the screens.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium,webkit")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const NAME = "General Assistant";
/** The least room the name keeps (HEAD_TITLE_ROOM_PX in head-fold.tsx). */
const TITLE_ROOM = 128;

/** A group conversation with the Bot and another, under a long name, drawn by the group's own route. */
const GROUP = "vendor-group";
const GROUP_NAME =
  "Vendor renewals before the office move, and the notice letters each one needs";
const OTHER_BOT = "atlas";
const GROUP_SCENE: GroupFixture = {
  bots: [
    { id: BOT_ID, name: NAME },
    { id: OTHER_BOT, name: "Atlas" },
  ],
  people: [
    {
      userId: "sam",
      email: "sam.rivera@northwind.example",
      name: "Sam Rivera",
      creator: true,
    },
    ...["Ines Duarte", "Morgan Reyes", "Priya Natarajan", "Lee Okafor"].map(
      (name) => ({
        userId: name.split(" ")[0]?.toLowerCase() ?? name,
        email: `${name.split(" ")[0]?.toLowerCase()}@northwind.example`,
        name,
        creator: false,
      }),
    ),
  ],
  messages: [
    {
      id: "g1",
      ownerUserId: "sam",
      agentId: null,
      text: "Which of these renew before the move?",
      status: "completed",
      createdAt: "2026-12-30T09:00:00Z",
    },
  ],
};

const lead = () => ({
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: NAME,
  avatarSeed: BOT_ID,
  finish: null,
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  packageBotId: BOT_ID as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
});

const json = (body: unknown) =>
  Response.json(body, { headers: { "cache-control": "private, no-store" } });

/** Every control of the head drawn: the redesign, main chats, voice, shared conversations, and this
 * conversation the Chief of Staff's. */
async function headServer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      redesign: true,
      mainConversations: true,
      voice: true,
      sharedConversations: true,
      sharedConversationsStart: true,
      conversationFiles: true,
      // Bot Admin: a conversation says who it reaches, and its starter may change it.
      botAdmin: true,
    });
  if (path === conversationPath(GROUP) && request.method === "GET")
    return json({
      conversation: {
        ...getGetConversationResponseMock().conversation,
        id: GROUP,
        name: GROUP_NAME,
        // A subthread is titled by its summary.
        summary: GROUP_NAME,
        botIds: [BOT_ID, OTHER_BOT],
        threadId: "group-thread",
        main: false,
        /*
         * Shared with four colleagues, who all have it open, and reaching its Bot's people too: Sam
         * started it, so Keep private is Sam's to press (Bot Admin).
         */
        shared: true,
        audience: { private: false, shareable: true },
      },
    });
  if (path === `${ORGANIZATION}/settings/artifact-collaboration`)
    return json(getGetArtifactCollaborationSettingResponseMock());
  if (
    path === conversationPath(GROUP, "/presence") &&
    request.method !== "DELETE"
  )
    return json({
      people: GROUP_SCENE.people.map((person) => ({
        personId: person.userId,
        name: person.name,
      })),
      nextCursor: null,
    });
  const group = answerGroupRead(
    request.url,
    { method: request.method },
    GROUP,
    GROUP_SCENE,
  );
  if (group) return group;
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [lead()], nextCursor: null });
  if (path === `${ORGANIZATION}/bots/${BOT_ID}`) return json({ bot: lead() });
  if (path === `${ORGANIZATION}/people/me/chief-of-staff`) {
    const state = getGetChiefOfStaffResponseMock();
    return json({
      ...state,
      chiefOfStaff: state.chiefOfStaff && {
        ...state.chiefOfStaff,
        botId: BOT_ID,
        builtInBotId: BOT_ID,
        conversationId: CONVERSATION,
        lastRun: null,
      },
    });
  }
  return undefined;
}

/**
 * What the head carries, and the row of its Chat options that stands for each once it is folded: the
 * names the head's control may have (a label, or its words), then the row's.
 */
const CARRIED: [head: string[], row: string][] = [
  [["All tasks"], "All tasks"],
  [["Made"], "Made"],
  [["Settings"], "Chief of Staff settings"],
  [["Look now"], "Look now"],
  [["Work, tasks, routines and goals", "Tasks"], "Tasks"],
  [["Call"], "Start voice call"],
  [["Add people"], "Start a group"],
  [["Bot settings"], "Bot settings"],
  [["Files and links"], "Files and links"],
];

/** What a group's head carries that can fold, and its row in Subthread options. */
const GROUP_CARRIED: [head: string[], row: string][] = [
  [["Keep private"], "Keep private"],
  [["Files and links"], "Files and links"],
];

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "phone-team-chat.fixture.tsx",
    also: headServer,
  });
  await launchBrowserEngines(
    await import("playwright-core"),
    engines.join(","),
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

/** The Chief of Staff's main chat at a computer, with the Bot's settings open beside it or not. */
async function open(engine: string, width: number, panel: boolean) {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  const address = new URL(`/channel/${CONVERSATION}`, server.origin);
  address.searchParams.set("theme", "light");
  // The old link to a chat's settings opens them in the side panel, beside the chat.
  if (panel) address.searchParams.set("settings", "true");
  await page.goto(address.href);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  // The Chief of Staff's main chat is headed by the checks across Bots, not the Bot's name.
  await page
    .locator('[data-slot="conversation-header"]')
    .getByRole("heading", { name: CHECKS_SAID.from })
    .waitFor({ timeout: 20_000 });
  await page
    .getByRole("navigation", { name: "Chief of Staff lists" })
    .waitFor({ state: "attached", timeout: 20_000 });
  if (panel)
    await page
      .locator("#side-panel .bot-settings-intro")
      .getByText(NAME, { exact: true })
      .waitFor({ timeout: 20_000 });
  await styleConversation(page);
  return page;
}

/**
 * The group conversation at a computer, by its own route, with its lead Bot's settings opened beside
 * it from Subthread options or not.
 */
async function openGroup(
  engine: string,
  width: number,
  panel: boolean,
  height = 900,
) {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  const address = new URL(`/group/${GROUP}`, server.origin);
  address.searchParams.set("theme", "light");
  await page.goto(address.href);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await page
    .getByRole("heading", { name: GROUP_NAME })
    .waitFor({ timeout: 20_000 });
  const head = page.locator('[data-slot="conversation-header"]');
  // Its starter's Keep private, in the head or folded away, once its people are read.
  await head
    .getByRole("button", { name: "Keep private", includeHidden: true })
    .waitFor({ state: "attached", timeout: 20_000 });
  // Who else has it open: four faces' worth.
  await head
    .getByRole("region", { name: "Here now" })
    .waitFor({ timeout: 20_000 });
  if (panel) {
    await page
      .locator('[data-slot="conversation-header"]')
      .getByRole("button", { name: "Conversation options" })
      .click();
    await page
      .getByRole("menu", { name: "Subthread options" })
      .getByRole("menuitem", { name: "Bot settings" })
      .click();
    await page
      .locator("#side-panel .bot-settings-intro")
      .getByText(NAME, { exact: true })
      .waitFor({ timeout: 20_000 });
  }
  await styleConversation(page);
  return page;
}

/**
 * The head as drawn: each pair of its controls that overlap, whether the name has its room, whether
 * anything runs past the window, and the names of the controls it shows.
 */
const headAsSeen = (page: Page) =>
  page
    .locator('[data-slot="conversation-header"]')
    .first()
    .evaluate((head, room) => {
      const nameOf = (element: Element) =>
        (
          element.getAttribute("aria-label") ??
          element.textContent ??
          ""
        ).trim();
      const drawn = [...head.querySelectorAll("a, button")]
        .map((element) => ({
          element,
          name: nameOf(element),
          rect: element.getBoundingClientRect(),
        }))
        .filter(({ rect }) => rect.width > 0 && rect.height > 0);
      // A control inside another (a link in a heading's button) is that control, not a second one.
      const controls = drawn.filter(
        ({ element }) =>
          !drawn.some(
            (other) =>
              other.element !== element && other.element.contains(element),
          ),
      );
      const overlaps: string[] = [];
      for (const [index, one] of controls.entries())
        for (const two of controls.slice(index + 1))
          if (
            one.rect.left < two.rect.right - 0.5 &&
            two.rect.left < one.rect.right - 0.5 &&
            one.rect.top < two.rect.bottom - 0.5 &&
            two.rect.top < one.rect.bottom - 0.5
          )
            overlaps.push(`${one.name} over ${two.name}`);
      // The name the head keeps room for: a Bot's, or a subthread's or group's title.
      const title = head.querySelector<HTMLElement>(
        '[data-slot="main-chat-bot-name"], [data-slot="subthread-title"], #pageHeading > a > span',
      );
      /*
       * Its room on one line: a phone lets the name wrap to a second line, where it never overflows,
       * so read as drawn a name broken over two lines beside the controls looked as if it had room.
       */
      const oneLine = (name: HTMLElement) => {
        const { whiteSpace, display } = name.style;
        name.style.whiteSpace = "nowrap";
        name.style.display = "block";
        const fits = name.clientWidth + 1 >= Math.min(name.scrollWidth, room);
        name.style.whiteSpace = whiteSpace;
        name.style.display = display;
        return fits;
      };
      return {
        overlaps,
        titleHasRoom: title !== null && oneLine(title),
        sideways: document.documentElement.scrollWidth > innerWidth,
        shown: controls.map(({ name }) => name),
      };
    }, TITLE_ROOM);

/**
 * The rows of the conversation's options (Chat options on a Bot's chat, Subthread options on a
 * group), read with the menu open, then closed again.
 */
async function optionRows(
  page: Page,
  named = "Chat options",
): Promise<string[]> {
  await page
    .locator('[data-slot="conversation-header"]')
    .getByRole("button", { name: "Conversation options" })
    .click();
  const menu = page.getByRole("menu", { name: named });
  await menu.getByRole("menuitem").first().waitFor({ timeout: 20_000 });
  const rows = (await menu.getByRole("menuitem").allTextContents()).map(
    (text) => text.trim(),
  );
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  return rows;
}

/** The widths each head is drawn at, with the side panel open beside it or shut. */
const WIDTHS = [
  // The report: 1440px with the side panel open.
  [1440, true],
  [1366, true],
  [1280, true],
  [1180, true],
  [1024, false],
  [900, false],
] as const;

describe.skipIf(!asked)("a group's head at a computer", () => {
  for (const engine of engines)
    for (const [width, panel] of [
      ...WIDTHS,
      // The narrowest window the side panel still sits beside the conversation in (COMPACT_PANEL).
      [1120, true],
    ] as const)
      test(`folds what doesn't fit into Subthread options, nothing overlapping, at ${width}px${panel ? " beside the side panel" : ""} in ${engine}`, async () => {
        const page = await openGroup(engine, width, panel);
        await expectSettled(async () => {
          const { overlaps, titleHasRoom, sideways } = await headAsSeen(page);
          return { overlaps, titleHasRoom, sideways };
        }).toEqual({ overlaps: [], titleHasRoom: true, sideways: false });
        await shoot(
          page,
          shots,
          `group-head-${width}${panel ? "-panel" : ""}-${engine}`,
        );
        const shown = (await headAsSeen(page)).shown;
        const rows = await optionRows(page, "Subthread options");
        const lost = GROUP_CARRIED.filter(
          ([head, row]) =>
            !head.some((name) => shown.includes(name)) && !rows.includes(row),
        ).map(([, row]) => row);
        expect(lost).toEqual([]);
        await page.close();
      });
});

/*
 * Found on staging, on a phone: in a shared conversation its starter's Keep private stayed in the head
 * as words beside Files, search and Subthread options, and the title broke over two lines beside it.
 * The title was allowed a second line there, so it never overflowed and the head never folded.
 */
describe.skipIf(!asked)("a group's head on a phone", () => {
  for (const engine of engines)
    test(`folds Keep private into Subthread options, nothing overlapping, at 390px in ${engine}`, async () => {
      const page = await openGroup(engine, 390, false, 844);
      await expectSettled(async () => {
        const { overlaps, titleHasRoom, sideways } = await headAsSeen(page);
        return { overlaps, titleHasRoom, sideways };
      }).toEqual({ overlaps: [], titleHasRoom: true, sideways: false });
      await shoot(page, shots, `group-head-phone-390-${engine}`);
      const shown = (await headAsSeen(page)).shown;
      const rows = await optionRows(page, "Subthread options");
      const lost = GROUP_CARRIED.filter(
        ([head, row]) =>
          !head.some((name) => shown.includes(name)) && !rows.includes(row),
      ).map(([, row]) => row);
      expect(lost).toEqual([]);
      await page.close();
    });
});

describe.skipIf(!asked)("a chat's head at a computer", () => {
  for (const engine of engines)
    for (const [width, panel] of WIDTHS)
      test(`folds what doesn't fit into Chat options, nothing overlapping, at ${width}px${panel ? " beside the side panel" : ""} in ${engine}`, async () => {
        const page = await open(engine, width, panel);
        await expectSettled(async () => {
          const { overlaps, titleHasRoom, sideways } = await headAsSeen(page);
          return { overlaps, titleHasRoom, sideways };
        }).toEqual({ overlaps: [], titleHasRoom: true, sideways: false });
        await shoot(
          page,
          shots,
          `head-${width}${panel ? "-panel" : ""}-${engine}`,
        );
        const shown = (await headAsSeen(page)).shown;
        const rows = await optionRows(page);
        // Each thing the head carries is in it or, folded, a row of Chat options.
        const lost = CARRIED.filter(
          ([head, row]) =>
            !head.some((name) => shown.includes(name)) && !rows.includes(row),
        ).map(([, row]) => row);
        expect(lost).toEqual([]);
        await page.close();
      });
});
