import { describe, expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ARTIFACTS_HOST,
  CONTENT_TICKET_MS,
  DASHBOARD_ID,
  DECK_ID,
  PAGE_ID,
  PAGE_MAKING_ID,
  PLAN_ID,
  SHARED_ID,
  SHEET_ID,
  THUMBNAIL_DARK_SHA,
  THUMBNAIL_LIGHT_SHA,
  ticketMadeAt,
} from "./artifacts-api";
import {
  asks,
  cardOf,
  cardsReady,
  conversation,
  DRAWN,
  desktopCalls,
  desktopSaid,
  EXPORTED_PDF,
  HOLDS,
  inside,
  inViewer,
  LAYOUT_PARTS,
  measured,
  NARROW,
  ORIGIN,
  open,
  PHONE,
  restyle,
  shoot,
  shots,
  THEMES,
  unanswered,
  WIDE,
  withArtifactsBrowser,
} from "./artifacts-screens.harness";
import { ownBrowsersAsked } from "./browser-engines";
import { still } from "./page-still";
import { test } from "./renderer-crash";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * The artifact screens, in a real browser: the card a Bot's artifact tool draws in a conversation,
 * the viewer it opens in the panel (versions, source, what changed, restore), the Share dialog, the
 * Download menu, the Artifacts page, an artifact full screen, and the artifacts host's own page for
 * people outside the organization.
 *
 * The app is the real one: the Artifacts page and full screen on the app's real route tree, the
 * artifacts host booted as main.tsx boots it, and the conversation's cards and panel the real
 * components wired as the conversation route wires them. The server is in the page
 * (`artifacts-browser.ts`): the artifacts, sharing and export areas answered by `artifacts-api.ts`,
 * which parses every answer with the generated response schema and every write with its request
 * schema, so it can't drift from the spec without failing here. Sockets are the browser's own,
 * answered by the test.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifacts-screens.test.tsx
 *
 * Chromium by default, as CI has it; OPENBOT_APP_ENGINE=webkit runs Safari's engine instead. With
 * OPENBOT_APP_SHOTS=<dir> every screen is saved as
 * <screen>-<theme>-<width>.png, in light and dark, wide (1440), narrow (700, the panel a sheet) and
 * at a phone's width (390), beside one of the app's own pages (Teams) to compare them with.
 *
 * Each screen's layout, in each theme and width, is held in artifacts-screens-layout-1.test.tsx and
 * the files numbered after it, dealt over several files so the browser jobs run them side by side
 * (artifacts-screens.harness.ts).
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
withArtifactsBrowser(asked);

// In the suite as well as the browser jobs: a layout file missing, or one dealing out the wrong
// part, would leave a share of the screens unheld with nothing going red.
test("every layout case is in one of the layout files, once", () => {
  const files = readdirSync(import.meta.dir)
    .filter((file) => /^artifacts-screens-layout-\d+\.test\.tsx$/.test(file))
    .sort();
  const parts = Array.from({ length: LAYOUT_PARTS }, (_, index) => index + 1);
  expect(files).toEqual(
    parts.map((part) => `artifacts-screens-layout-${part}.test.tsx`).sort(),
  );
  for (const part of parts) {
    const source = readFileSync(
      join(import.meta.dir, `artifacts-screens-layout-${part}.test.tsx`),
      "utf8",
    );
    expect({ part, deals: source.match(/layoutPart\((\d+)\)/g) }).toEqual({
      part,
      deals: [`layoutPart(${part})`],
    });
  }
});

/* ------------------------------------------------------------------------------------- The flows */

describe.skipIf(!asked)("artifacts in a conversation", () => {
  test("a card opens its version in the panel; step, compare and restore", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(),
      theme: "light",
      window: WIDE,
      ready: cardsReady,
    });
    try {
      // Each card is pinned to the version its turn made, and says when the artifact moved on.
      const cards = page.locator("[data-slot=artifact-card]");
      await expect(cards.nth(0).textContent()).resolves.toContain(
        "Document · v1",
      );
      await expect(cards.nth(1).textContent()).resolves.toContain(
        "Document · v2",
      );
      // What changed, in full, on its own line.
      await cards
        .nth(1)
        .locator("[data-slot=artifact-card-note]", {
          hasText: "Added the risks",
        })
        .waitFor();
      await cards
        .nth(1)
        .getByText("Updated since. v3 is the newest.")
        .waitFor();

      await cards
        .nth(1)
        .getByRole("button", { name: "Open Q3 launch plan" })
        .click();
      await page.getByText("You're looking at v2. The newest is v3.").waitFor();
      const url = new URL(page.url());
      expect(url.searchParams.get("artifact")).toBe(PLAN_ID);
      expect(url.searchParams.get("artifactVersion")).toBe("2");
      // The version on screen, by who made it: a Bot for the person looking.
      await page.getByText("Researcher for you").first().waitFor();
      await page.getByRole("heading", { name: "Risks" }).waitFor();
      await restyle(page);
      await shoot(page, "flow-panel-older-version");

      // Back to the first version, which has nothing earlier to compare.
      await page.getByRole("button", { name: "Previous version" }).click();
      await page.getByRole("button", { name: /Version 1 of 3/ }).waitFor();
      await page.getByRole("tab", { name: "Changes" }).click();
      await page.getByText("This is the first version").waitFor();
      // Forward again: v2 against v1 adds the risks.
      await page.getByRole("button", { name: "Next version" }).click();
      await page
        .locator("[data-change=add]", { hasText: "## Risks" })
        .waitFor();
      await restyle(page);
      await shoot(page, "flow-panel-changes");

      // Restore v2 as the newest, built on v3 as current (If-Match "3").
      await page.getByRole("button", { name: "Restore v2" }).click();
      await page.getByText("Restored v2 as v4").waitFor();
      await page.getByRole("button", { name: /Version 4 of 4/ }).waitFor();
      expect(await page.getByText("You're looking at").count()).toBe(0);
      // FOUND IN THE END-TO-END RUN: the line under the stepper said "Restored v2 · Restored version
      // 2". The restore is said once.
      const line = await inViewer(page)
        .locator("[data-slot=artifact-version-bar] p")
        .textContent();
      expect(line).toContain("Restored version 2");
      expect(line).not.toContain("Restored v2");
      const restore = (await asks(page)).find((one) =>
        one.path.endsWith("/versions/2/restore"),
      );
      expect(restore).toMatchObject({ method: "POST", ifMatch: '"3"' });
      expect(restore?.key).toBeTruthy();
      expect(
        await page.evaluate(
          (id) =>
            window.artifactsServer.store.get(id)?.versions.at(-1)?.restoredFrom,
          PLAN_ID,
        ),
      ).toBe(2);
      // The card stays pinned to its own version, and now says v4 is the newest.
      await cards
        .nth(1)
        .getByText("Updated since. v4 is the newest.")
        .waitFor();
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  /*
   * FOUND ON OPENBOT CLOUD (1.2.14): a Bot made a private page for its person; its card read the
   * version, and when the person opened it in the panel minutes later the Preview said "Not found".
   * The frame took its address from that cached read, whose content ticket had run out, so the
   * artifacts host knew nobody and refused a private page. Making it open to the organization only
   * seemed to fix it because the change read the version again, with a new ticket.
   */
  test("a page opened minutes after its card read it runs in the panel, at an address with a good ticket", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(),
      theme: "light",
      window: WIDE,
      clock: true,
      ready: cardsReady,
    });
    try {
      const card = cardOf(page, "Pricing calculator").first();
      await card.scrollIntoViewIfNeeded();
      // The card has read the version, and with it the page's address.
      await card
        .locator("[data-slot=artifact-page-thumbnail]")
        .waitFor({ state: "attached" });
      // Longer than a content ticket lasts.
      await page.clock.fastForward(CONTENT_TICKET_MS + 60_000);
      await card
        .getByRole("button", { name: "Open Pricing calculator" })
        .click();
      const frame = inViewer(page).locator(
        "iframe[data-slot=artifact-page-frame]",
      );
      await frame.waitFor();
      const ticket = ticketMadeAt(
        new URL((await frame.getAttribute("src")) as string).searchParams.get(
          "ticket",
        ),
      );
      const now = await page.evaluate(() => Date.now());
      expect(ticket).not.toBeNull();
      expect(now - (ticket as number)).toBeLessThan(CONTENT_TICKET_MS);
      // The page itself ran in the frame: its own heading, not the host's refusal.
      await page
        .frameLocator("iframe[data-slot=artifact-page-frame]")
        .getByRole("heading", { name: "Pricing" })
        .waitFor();
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("Share: audience, a request answered, roles, a team, an outside invite, someone removed", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(`?artifact=${PLAN_ID}`),
      theme: "light",
      window: WIDE,
      ready: (one) => one.getByRole("button", { name: "Share" }).waitFor(),
    });
    try {
      await page.getByRole("button", { name: "Share" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Copy link" }).waitFor();
      await restyle(page);
      await shoot(page, "flow-share-dialog");
      const stored = () =>
        page.evaluate((id) => {
          const one = window.artifactsServer.store.get(id);
          return {
            visibility: one?.visibility,
            people: one?.people.map(
              (grant) => `${grant.person.id}:${grant.role}`,
            ),
            teams: one?.teams.map((team) => `${team.id}:${team.role}`),
            invites: one?.invites.map((invite) => invite.email),
            requests: one?.requests.length,
          };
        }, PLAN_ID);

      await dialog.getByRole("combobox", { name: "Who can open it" }).click();
      await page
        .getByRole("option", { name: "Everyone in the organization" })
        .click();
      await dialog
        .getByText("Everyone in the organization can view it.")
        .waitFor();

      // Priya asked for access: shared with her as she asked.
      await dialog
        .getByRole("button", { name: "Share with Priya Nair" })
        .click();
      await dialog
        .getByRole("combobox", { name: "Role for Priya Nair" })
        .waitFor();

      const samsRole = dialog.getByRole("combobox", {
        name: "Role for Sam Ortiz",
      });
      await samsRole.click();
      await page.getByRole("option", { name: "Viewer" }).click();
      // The dialog greys out its controls while a change saves. Sam's role reads Viewer only once
      // the server's answer is drawn, so from here they only turn back on, which a press waits for.
      // Pressed straight after the choice, "Add a team" raced the save on a loaded runner:
      // Playwright found it enabled, the save then greyed it out, and the press landed on a disabled
      // button, which takes no mouse events. The list never opened, and "Finance" never came.
      await samsRole.filter({ hasText: "Viewer" }).waitFor();

      await dialog.getByRole("combobox", { name: "Add a team" }).click();
      await page.getByRole("option", { name: "Finance" }).click();
      await dialog.getByText("Team, 12 people").waitFor();

      await dialog
        .getByRole("textbox", { name: "Email address to invite" })
        .fill("jo@partner.example");
      await dialog.getByRole("button", { name: "Invite", exact: true }).click();
      await dialog.getByText("jo@partner.example").first().waitFor();

      await dialog.getByRole("button", { name: "Remove Sam Ortiz" }).click();
      await dialog
        .getByRole("combobox", { name: "Role for Sam Ortiz" })
        .waitFor({ state: "detached" });

      expect(await stored()).toEqual({
        visibility: "organization",
        people: ["priya:viewer"],
        teams: ["team_sales:viewer", "team_finance:viewer"],
        invites: ["jo@partner.example", "alex@partner.example"],
        requests: 0,
      });
      await restyle(page);
      await shoot(page, "flow-share-dialog-after");
      expect(await measured(page)).toEqual(HOLDS);
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("Share, where an admin turned public links and outside invites off", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(`?policy=off&artifact=${PLAN_ID}`),
      theme: "light",
      window: WIDE,
      ready: (one) => one.getByRole("button", { name: "Share" }).waitFor(),
    });
    try {
      await page.getByRole("button", { name: "Share" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("An admin turned off public links.").waitFor();
      await restyle(page);
      await dialog
        .getByText(
          "An admin turned off invitations to people outside the organization.",
        )
        .waitFor();
      expect(
        await dialog
          .getByRole("textbox", { name: "Email address to invite" })
          .count(),
      ).toBe(0);
      // The invitation sent before is still listed, to be taken back.
      await dialog.getByText("alex@partner.example").waitFor();
      await dialog.getByRole("combobox", { name: "Who can open it" }).click();
      const anyone = page.getByRole("option", { name: "Anyone with the link" });
      expect(await anyone.getAttribute("aria-disabled")).toBe("true");
      await page.keyboard.press("Escape");
      await restyle(page);
      await shoot(page, "flow-share-policy-off");
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Download makes the file on the server and saves it when ready", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(`?artifact=${PLAN_ID}`),
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByRole("button", { name: "Download", exact: true }).waitFor(),
    });
    try {
      await page.getByRole("button", { name: "Download", exact: true }).click();
      await page.getByRole("menuitem", { name: "Word" }).waitFor();
      await restyle(page);
      await shoot(page, "flow-download-menu");
      const saved = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: "PDF" }).click();
      const download = await saved;
      expect(download.suggestedFilename()).toBe("Q3 launch plan.pdf");
      // The file itself arrived, not only its name.
      expect(await download.failure()).toBeNull();
      expect(readFileSync(await download.path(), "utf8")).toBe(EXPORTED_PDF);
      const exported = (await asks(page)).filter((one) =>
        one.path.includes("/exports"),
      );
      expect(exported[0]).toMatchObject({
        method: "POST",
        body: { format: "pdf", version: 3 },
      });
      // Read until the server said it was ready.
      expect(
        exported.filter((one) => one.method === "GET").length,
      ).toBeGreaterThanOrEqual(2);
      // Handed to the browser, the file is the browser's to show: the spinner stops, and the
      // menu can be opened again.
      await page
        .getByRole("button", { name: "Download", exact: true })
        .waitFor();
      expect(
        await page.getByRole("button", { name: "Making the file" }).count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  /*
   * Seen on 2026-12-02 in OpenBot Desktop 1.2.8, connected to OpenBot Cloud: "click download on any
   * options, spinner spins, nothing happens… oh wait, they DID download to my downloads folder…
   * but it was silent". The window has no downloads of its own; once it has saved the file it now
   * says so on the page (`openbot:download`, desktop/src-tauri/src/downloads.rs, whose real window
   * is tested in window_e2e_tests.rs), and the page says where the file went.
   */
  test("in OpenBot Desktop, a download says where the file went and shows it in Finder", async () => {
    const { page } = await open({
      entry: "app",
      path: `/artifacts?artifact=${PLAN_ID}`,
      theme: "light",
      window: WIDE,
      desktop: true,
      ready: (one) =>
        one.getByRole("button", { name: "Download", exact: true }).waitFor(),
    });
    try {
      await page.getByRole("button", { name: "Download", exact: true }).click();
      const saved = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: "PDF" }).click();
      const download = await saved;
      expect(await download.failure()).toBeNull();
      // As OpenBot Desktop does once the file is in Downloads (`downloads::tell_script`).
      await desktopSaid(page, {
        id: 7,
        fileName: download.suggestedFilename(),
        folder: "Downloads",
        saved: true,
        system: "macos",
      });
      await page.getByText("Downloaded Q3 launch plan.pdf").waitFor();
      await page.getByText("It's in your Downloads folder.").waitFor();
      // The spinner stopped.
      await page
        .getByRole("button", { name: "Download", exact: true })
        .waitFor();
      expect(
        await page.getByRole("button", { name: "Making the file" }).count(),
      ).toBe(0);
      await restyle(page);
      await shoot(page, "flow-download-desktop-saved");
      await page.getByRole("button", { name: "Show in Finder" }).click();
      await page.waitForFunction(() =>
        (
          window as unknown as { desktopCalls: { command: string }[] }
        ).desktopCalls.some(
          (call) => call.command === "plugin:openbot-desktop|show_download",
        ),
      );
      expect(await desktopCalls(page, "show_download")).toEqual([{ id: 7 }]);

      // A file the window couldn't save is said, never dropped.
      await desktopSaid(page, {
        id: 8,
        fileName: "Q3 launch plan.pdf",
        folder: "Downloads",
        saved: false,
        system: "macos",
      });
      await page.getByText("Couldn't download Q3 launch plan.pdf").waitFor();
      await restyle(page);
      await shoot(page, "flow-download-desktop-failed");
    } finally {
      await page.close();
    }
  }, 60_000);

  test("an open artifact closes when the person's access ends", async () => {
    const { page, sockets } = await open({
      entry: "conversation",
      path: conversation(`?artifact=${PLAN_ID}`),
      theme: "light",
      window: WIDE,
      ready: (one) => one.getByRole("button", { name: "Share" }).waitFor(),
    });
    try {
      const socket = sockets.get(PLAN_ID);
      expect(socket).toBeDefined();
      socket?.send(
        JSON.stringify({
          artifactId: PLAN_ID,
          organizationId: "default",
          reason: "unshared",
        }),
      );
      await page
        .getByText("This artifact isn't shared with you any more.")
        .waitFor();
      expect(await page.getByRole("button", { name: "Share" }).count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe.skipIf(!asked)("the Artifacts page and full screen", () => {
  test("lists, narrows, opens full page, pins", async () => {
    const { page } = await open({
      entry: "app",
      path: "/artifacts",
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByRole("button", { name: "Pricing calculator" }).waitFor(),
    });
    try {
      const tiles = page.locator("[data-slot=artifact-tile]");
      expect(await tiles.count()).toBe(9);
      // The sidebar's Artifacts row is the current page, under Conversations.
      await page.getByRole("link", { name: "Artifacts" }).first().waitFor();

      await page.getByRole("button", { name: "Shared with me" }).click();
      await page.waitForFunction(
        () =>
          document.querySelectorAll("[data-slot=artifact-tile]").length === 1,
      );
      await tiles
        .getByRole("button", { name: "EMEA renewals review" })
        .waitFor();

      await page.getByRole("button", { name: "All", exact: true }).click();
      await page
        .getByRole("searchbox", { name: "Search artifacts" })
        .fill("plan");
      // The search reaches the address after its pause, then narrows the list. Waited for in that
      // order: "Shared with me" left one tile on screen a moment ago, which isn't the search's.
      await page.waitForFunction(
        () => new URL(window.location.href).searchParams.get("q") === "plan",
      );
      await page.waitForFunction(
        () =>
          document.querySelectorAll("[data-slot=artifact-tile]").length === 1,
      );
      expect(new URL(page.url()).searchParams.get("q")).toBe("plan");
      await page
        .getByRole("searchbox", { name: "Search artifacts" })
        .fill("zzz");
      await page.getByText("No matches").waitFor();
      await page.getByRole("searchbox", { name: "Search artifacts" }).fill("");

      await page.getByRole("combobox", { name: "Kind" }).click();
      await page.getByRole("option", { name: "Dashboard" }).click();
      await page.waitForFunction(
        () =>
          document.querySelectorAll("[data-slot=artifact-tile]").length === 1,
      );
      await page.getByRole("button", { name: "List" }).click();
      await page.getByRole("button", { name: /Pipeline dashboard/ }).click();
      await page.getByRole("tab", { name: "Preview" }).waitFor();
      // The viewer's classes came after the page's stylesheet was made: make it again.
      await restyle(page);
      await inViewer(page).getByText("Deals by stage").first().waitFor();
      expect(new URL(page.url()).searchParams.get("artifact")).toBe(
        DASHBOARD_ID,
      );

      // Pinned from the viewer's menu: it joins the Pinned list, back on the page.
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Pin" }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Back to Artifacts" }).click();
      await page.waitForFunction(
        () => new URL(location.href).searchParams.get("artifact") === null,
      );
      await page.getByRole("combobox", { name: "Kind" }).click();
      await page.getByRole("option", { name: "Every kind" }).click();
      await page.getByRole("button", { name: "Pinned", exact: true }).click();
      await page.getByRole("button", { name: /Pipeline dashboard/ }).waitFor();
      await page.getByRole("button", { name: /Q3 launch plan/ }).waitFor();
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  /*
   * FOUND IN THE END-TO-END RUN. A document's text, a deck's slide, a dashboard's cards and a sheet's
   * table were drawn hard against the panel's left and right edges, with no gutter, unlike the
   * toolbar and the tabs above them.
   */
  test("typed content sits inside the viewer with room around it, not against its edges", async () => {
    for (const [id, text] of [
      [DASHBOARD_ID, "Deals by stage"],
      [PLAN_ID, "Q3 launch plan"],
    ] as const) {
      const { page } = await open({
        entry: "conversation",
        path: conversation(`?artifact=${id}`),
        theme: "light",
        window: WIDE,
        ready: (one) => inViewer(one).getByText(text).first().waitFor(),
      });
      try {
        const inset = await page.evaluate(() => {
          const viewer = document
            .querySelector("[data-slot=artifact-viewer]")
            ?.getBoundingClientRect();
          const content = document
            .querySelector(
              "[data-slot=artifact-viewer] :is([data-slot=artifact-document],[data-slot=artifact-dashboard])",
            )
            ?.getBoundingClientRect();
          if (!viewer || !content) return null;
          return {
            left: content.left - viewer.left,
            right: viewer.right - content.right,
          };
        });
        expect(inset).not.toBeNull();
        expect(inset?.left ?? 0).toBeGreaterThanOrEqual(12);
        expect(inset?.right ?? 0).toBeGreaterThanOrEqual(12);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  /*
   * FOUND IN THE SECOND END-TO-END RUN. Full screen and wide, the comments sit in a column beside
   * the artifact. A deck (each slide drawn at its own size, then scaled) or a wide sheet made the
   * artifact's side of that row as wide as what it held, so the slide ran past the window and the
   * comments column was pushed off screen.
   */
  test("full screen and wide, a deck or a sheet leaves the comments on screen beside it", async () => {
    for (const id of [DECK_ID, SHEET_ID]) {
      const { page } = await open({
        entry: "app",
        path: `/artifacts/${id}`,
        theme: "light",
        window: WIDE,
        ready: (one) =>
          one
            .getByRole("complementary", {
              name: "Comments beside the artifact",
            })
            .waitFor(),
      });
      try {
        // The deck's slide is measured and scaled after it is drawn: let it settle.
        await still(page);
        const placed = await page.evaluate(() => {
          const aside = document
            .querySelector('[aria-label="Comments beside the artifact"]')
            ?.getBoundingClientRect();
          const viewer = document
            .querySelector("[data-slot=artifact-viewer]")
            ?.getBoundingClientRect();
          return {
            asideLeft: aside?.left ?? Number.NaN,
            asideRight: aside?.right ?? Number.NaN,
            viewerRight: viewer?.right ?? Number.NaN,
            width: innerWidth,
          };
        });
        expect(placed.asideRight).toBeLessThanOrEqual(placed.width + 0.5);
        expect(placed.asideLeft).toBeLessThan(placed.width - 300);
        expect(placed.viewerRight).toBeLessThanOrEqual(placed.width + 0.5);
        expect(await measured(page)).toEqual(HOLDS);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  /*
   * FOUND IN THE SECOND END-TO-END RUN. An owner had no way to delete an artifact in the app: the
   * record said canDelete and the API deleted, but no screen offered it.
   */
  test("the owner deletes an artifact from the viewer's menu, after saying so; somebody else's offers no Delete", async () => {
    const { page } = await open({
      entry: "app",
      path: `/artifacts?artifact=${PLAN_ID}`,
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByRole("button", { name: "More actions" }).waitFor(),
    });
    try {
      const tiles = page.locator("[data-slot=artifact-tile]");
      // However many the list holds (the fixtures grow), Delete takes exactly one away. The list is
      // there under the open artifact, hidden.
      await tiles.first().waitFor({ state: "attached" });
      const before = await tiles.count();
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
      const dialog = page.getByRole("dialog", {
        name: /^Delete .Q3 launch plan.\?$/,
      });
      await dialog.waitFor();
      await restyle(page);
      expect(await measured(page)).toEqual(HOLDS);
      await shoot(page, "artifact-delete-confirm-light-1440");
      await dialog.getByRole("button", { name: "Delete", exact: true }).click();
      // The artifact closes, and the list shows, without it.
      await page.waitForFunction(
        () => new URL(location.href).searchParams.get("artifact") === null,
      );
      // Said done by a success notice, whatever its words; the list below is what shows it went.
      await page.locator('[data-slot="toast"][data-type="success"]').waitFor();
      await page.waitForFunction(
        (left) =>
          document.querySelectorAll("[data-slot=artifact-tile]").length ===
          left,
        before - 1,
      );
      expect(await tiles.count()).toBe(before - 1);
      const deletes = (await asks(page)).filter(
        (one) => one.method === "DELETE",
      );
      expect(deletes.map((one) => one.path)).toEqual([
        `/api/v2/organizations/default/artifacts/${PLAN_ID}`,
      ]);
      expect(deletes[0]?.key).toBeTruthy();
      // Somebody else's artifact: no Delete in its menu.
      await page.goto(`${ORIGIN}/artifacts?artifact=${SHARED_ID}`);
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Pin" }).waitFor();
      expect(await page.getByRole("menuitem", { name: "Delete" }).count()).toBe(
        0,
      );
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  /*
   * FROM THE SCREEN-BY-SCREEN AUDIT. The gallery held two cards a row in the prose column, with
   * empty space on both sides, and an artifact opened in a 560px panel, as a sheet over a dimmed page
   * on a narrower window, under three rows of controls.
   */
  test("three cards a row; an artifact opens full page under one header row, and Back finds the list as it was", async () => {
    const { page } = await open({
      entry: "app",
      path: "/artifacts",
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByRole("button", { name: "Pricing calculator" }).waitFor(),
    });
    try {
      const columns = () =>
        page.evaluate(() => {
          const tops = [
            ...document.querySelectorAll("[data-slot=artifact-tile]"),
          ].map((tile) => Math.round(tile.getBoundingClientRect().top));
          return tops.filter((top) => top === tops[0]).length;
        });
      expect(await columns()).toBe(3);
      await page.setViewportSize(NARROW);
      await page.waitForFunction(
        () =>
          document
            .querySelectorAll("[data-slot=artifact-tile]")[1]
            ?.getBoundingClientRect().top ===
          document
            .querySelectorAll("[data-slot=artifact-tile]")[0]
            ?.getBoundingClientRect().top,
      );
      expect(await columns()).toBe(2);
      await page.setViewportSize(PHONE);
      await page.waitForFunction(
        () =>
          (document
            .querySelectorAll("[data-slot=artifact-tile]")[1]
            ?.getBoundingClientRect().top ?? 0) >
          (document
            .querySelectorAll("[data-slot=artifact-tile]")[0]
            ?.getBoundingClientRect().top ?? 0),
      );
      expect(await columns()).toBe(1);
      // Short enough that the list scrolls.
      await page.setViewportSize({ width: WIDE.width, height: 600 });

      // Scrolled down the list, a tile in the last row opens: one of the person's own, so Share is there.
      const last = page
        .locator("[data-slot=artifact-tile]")
        .filter({ hasText: "Launch countdown" });
      await last.scrollIntoViewIfNeeded();
      const scroller = () =>
        page.evaluate(() => {
          let element = document.querySelector(
            "[data-slot=artifact-tile]",
          )?.parentElement;
          while (element && getComputedStyle(element).overflowY !== "auto")
            element = element.parentElement;
          return element?.scrollTop ?? -1;
        });
      const scrolled = await scroller();
      expect(scrolled).toBeGreaterThan(0);
      const title = "Launch countdown";
      await last.getByRole("button").click();
      await page.getByRole("tab", { name: "Preview" }).waitFor();
      await restyle(page);

      // Full page: the main pane, edge to edge, with the sidebar beside it as it was.
      const placed = await page.evaluate(() => {
        const full = document
          .querySelector("[data-slot=artifact-full-page]")
          ?.getBoundingClientRect();
        const pane = document
          .querySelector("[data-slot=artifact-full-page]")
          ?.parentElement?.getBoundingClientRect();
        const header = document
          .querySelector("[data-slot=artifact-viewer-header]")
          ?.getBoundingClientRect();
        return {
          full: full && pane ? full.width === pane.width : false,
          header: header?.height ?? 0,
          sidebar: [...document.querySelectorAll("[data-sidebar=sidebar]")]
            .length,
        };
      });
      expect(placed.full).toBe(true);
      expect(placed.header).toBeGreaterThan(0);
      expect(placed.header).toBeLessThanOrEqual(48);
      expect(placed.sidebar).toBeGreaterThan(0);
      // One row: the title, the tabs, the version and Share, each named for a screen reader.
      const header = page.locator("[data-slot=artifact-viewer-header]");
      await header.getByRole("heading", { name: title, level: 1 }).waitFor();
      await header.getByRole("tablist").waitFor();
      await header.getByRole("button", { name: /Choose a version/ }).waitFor();
      await header.getByRole("button", { name: "Share" }).waitFor();
      await header.getByRole("button", { name: "More actions" }).waitFor();
      // The tabs work from the keyboard.
      await header.getByRole("tab", { name: "Preview" }).focus();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Enter");
      await page
        .getByRole("tab", { name: /Source|Code/, selected: true })
        .waitFor();
      expect(await measured(page)).toEqual(HOLDS);

      // Back: the list, scrolled where it was, with focus on the tile that opened it.
      await page.getByRole("button", { name: "Back to Artifacts" }).click();
      await page.waitForFunction(
        () => new URL(location.href).searchParams.get("artifact") === null,
      );
      expect(await scroller()).toBe(scrolled);
      // Focus moves once the list is drawn again, a moment after the address changes: read the
      // moment the address changed, it was still on Back.
      await page.waitForFunction(
        () =>
          document.activeElement
            ?.closest("[data-slot=artifact-tile]")
            ?.textContent?.includes("Launch countdown") ?? false,
        undefined,
        { timeout: 5_000 },
      );
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("a link to an artifact still opens it, full page; Back leads to the list", async () => {
    for (const path of [
      `/artifacts?artifact=${PLAN_ID}`,
      `/artifacts/${PLAN_ID}`,
    ]) {
      const { page } = await open({
        entry: "app",
        path,
        theme: "light",
        window: WIDE,
        ready: (one) =>
          one
            .getByRole("heading", { name: "Q3 launch plan", level: 1 })
            .first()
            .waitFor(),
      });
      try {
        await page.getByRole("button", { name: "More actions" }).waitFor();
        await page
          .getByRole("link", { name: "Back to Artifacts" })
          .or(page.getByRole("button", { name: "Back to Artifacts" }))
          .click();
        await page
          .getByRole("button", { name: "Pricing calculator" })
          .waitFor();
        const url = new URL(page.url());
        expect(url.pathname).toBe("/artifacts");
        expect(url.searchParams.get("artifact")).toBeNull();
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  /*
   * FROM THE DESIGN REVIEW. On a narrow window the panel was a sheet, and Escape closed it. Full
   * page, Escape still closes the artifact, unless a menu or a field has it.
   */
  test("Escape closes the artifact, after closing a menu over it first", async () => {
    const { page } = await open({
      entry: "app",
      path: `/artifacts?artifact=${PLAN_ID}`,
      theme: "light",
      window: NARROW,
      ready: (one) =>
        one.getByRole("button", { name: "More actions" }).waitFor(),
    });
    try {
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menu").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      expect(new URL(page.url()).searchParams.get("artifact")).toBe(PLAN_ID);
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => new URL(location.href).searchParams.get("artifact") === null,
      );
      await page.getByRole("button", { name: "Pricing calculator" }).waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);

  test("opened full screen from a conversation, Back says Back and goes back there", async () => {
    const { page } = await open({
      entry: "app",
      path: "/artifacts",
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByRole("button", { name: "Pricing calculator" }).waitFor(),
    });
    try {
      // As the panel's Open full screen navigates: with the state that says where it came from.
      await page.evaluate(
        (artifactId) =>
          (
            window as unknown as {
              appRouter: {
                navigate: (options: Record<string, unknown>) => Promise<void>;
              };
            }
          ).appRouter.navigate({
            to: "/artifacts/$artifactId",
            params: { artifactId },
            state: { artifactFromConversation: true },
          }),
        PLAN_ID,
      );
      await page.getByRole("button", { name: "Back", exact: true }).waitFor();
      expect(
        await page.getByRole("button", { name: "Back to Artifacts" }).count(),
      ).toBe(0);
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.waitForFunction(() => location.pathname === "/artifacts");
      // A link from anywhere else keeps "Back to Artifacts".
      await page.goto(`${ORIGIN}/artifacts/${PLAN_ID}`);
      await page.getByLabel("Back to Artifacts").waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);

  /*
   * REGRESSION (Alex Clarke, #openbot-dogfooding, 2026-12-08, OpenBot Desktop 1.2.12). Full screen
   * in a narrow window, he typed a review note in the Comments tab, looked at Preview, and came back
   * to an empty box with Comment greyed out. The tabs draw only the open one, so the box was drawn
   * anew, and it had held the words itself. Wide, the same comments are a second box, in the column
   * beside the artifact, which never had them either.
   */
  test("an unsent comment stays through Preview and back, across the wide column, and a reload", async () => {
    const note =
      "Can we confirm the baseline before we use this figure in the rollout notes?";
    // Alex's window: full screen, narrower than the comments column beside the artifact needs.
    const narrow = { width: 900, height: 900 };
    const { page } = await open({
      entry: "app",
      path: `/artifacts/${PLAN_ID}`,
      theme: "light",
      window: narrow,
      ready: (one) => one.getByRole("tab", { name: "Comments" }).waitFor(),
    });
    const box = () =>
      page.getByRole("tabpanel").getByRole("textbox", { name: "New comment" });
    const commentButton = () =>
      page
        .getByRole("tabpanel")
        .getByRole("button", { name: "Comment", exact: true });
    try {
      await page.getByRole("tab", { name: "Comments" }).click();
      await box().fill(note);
      await restyle(page);
      await shoot(page, "artifact-comment-typed-light-900");

      // Preview, and back.
      await page.getByRole("tab", { name: "Preview" }).click();
      await inViewer(page).getByText("Q3 launch plan").first().waitFor();
      await page.getByRole("tab", { name: "Comments" }).click();
      expect(await box().inputValue()).toBe(note);
      expect(await commentButton().isEnabled()).toBe(true);
      await restyle(page);
      await shoot(page, "artifact-comment-kept-light-900");
      expect(await measured(page)).toEqual(HOLDS);

      // Wide enough for the column beside the artifact: the same words are in its box.
      await page.setViewportSize(WIDE);
      const beside = page
        .getByRole("complementary", { name: "Comments beside the artifact" })
        .getByRole("textbox", { name: "New comment" });
      await beside.waitFor();
      expect(await beside.inputValue()).toBe(note);
      await restyle(page);
      await shoot(page, "artifact-comment-kept-light-1440");

      // A reload keeps it too.
      await page.setViewportSize(narrow);
      await page.reload();
      await page.getByRole("tab", { name: "Comments" }).waitFor();
      await restyle(page);
      await page.getByRole("tab", { name: "Comments" }).click();
      await box().waitFor();
      expect(await box().inputValue()).toBe(note);

      // Sent, it is gone: the box is empty, and still empty after Preview and back.
      await commentButton().click();
      await page.waitForFunction(
        (sent) =>
          window.artifactsServer.asked.some(
            (one) =>
              one.method === "POST" &&
              one.path.endsWith("/comment-threads") &&
              (one.body as { body?: string } | undefined)?.body === sent,
          ),
        note,
      );
      await page.waitForFunction(
        () =>
          (
            document.querySelector(
              "[role=tabpanel] textarea",
            ) as HTMLTextAreaElement | null
          )?.value === "",
      );
      await page.getByRole("tab", { name: "Preview" }).click();
      await page.getByRole("tab", { name: "Comments" }).click();
      expect(await box().inputValue()).toBe("");
      expect(await commentButton().isEnabled()).toBe(false);
    } finally {
      await page.close();
    }
  }, 90_000);
});

describe.skipIf(!asked)("the artifacts host", () => {
  test("a public link shows the artifact, labelled as made by a Bot, and nothing else", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${SHARED_ID}?outside=1`,
      host: true,
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByText("Nine renewals are due this quarter.").waitFor(),
    });
    try {
      await page.getByText("Made by a Bot").waitFor();
      expect(await page.getByRole("tab").count()).toBe(0);
      expect(await page.getByRole("button", { name: "Share" }).count()).toBe(0);
      expect(
        await page.getByRole("button", { name: "Previous version" }).count(),
      ).toBe(0);
      // Only what the real server answers somebody outside: the record and the current version.
      expect(await unanswered(page)).toEqual([]);
      expect(
        (await asks(page)).map((one) => `${one.method} ${one.path}`),
      ).toEqual(
        expect.arrayContaining([
          `GET /api/v2/organizations/default/artifacts/${SHARED_ID}`,
        ]),
      );
    } finally {
      await page.close();
    }
  }, 60_000);

  test("signed out, the viewer never asks what the real server refuses somebody outside", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${SHARED_ID}?outside=1`,
      host: true,
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByText("Nine renewals are due this quarter.").waitFor(),
    });
    try {
      // The fake answers as the real server does: the list, the history, sharing and every write
      // are the sign-in's 401 to somebody outside, whatever the artifact.
      const refused = await page.evaluate(async (id) => {
        // A second version, so the first is one somebody outside can't read.
        const artifact = window.artifactsServer.store.get(id);
        const first = artifact?.versions[0];
        if (artifact && first) artifact.versions.push({ ...first });
        const base = `/api/v2/organizations/default/artifacts/${id}`;
        const status = async (path: string, init?: RequestInit) =>
          (await fetch(path, init)).status;
        const write = {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "k1",
            "if-match": '"1"',
          },
          body: JSON.stringify({ content: { markdown: "x" } }),
        };
        return {
          list: await status("/api/v2/organizations/default/artifacts"),
          versions: await status(`${base}/versions`),
          sharing: await status(`${base}/sharing`),
          save: await status(`${base}/content`, write),
          olderVersion: await status(`${base}/versions/1`),
        };
      }, SHARED_ID);
      expect(refused).toEqual({
        list: 401,
        versions: 401,
        sharing: 401,
        save: 401,
        olderVersion: 404,
      });
    } finally {
      await page.close();
    }
  }, 60_000);

  test("signed out, an open public artifact closes once it is made private, saying it isn't shared", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${SHARED_ID}?outside=1`,
      host: true,
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByText("Nine renewals are due this quarter.").waitFor(),
    });
    try {
      await page.evaluate((id) => {
        const artifact = window.artifactsServer.store.get(id);
        if (artifact) artifact.visibility = "private";
      }, SHARED_ID);
      // The viewer reads the record again on its own; the next read is refused.
      await page
        .getByText(
          "This artifact isn't there, or it hasn't been shared with you. Ask whoever sent you the link to share it.",
        )
        .waitFor({ timeout: 20_000 });
      expect(await page.getByText("Couldn't load").count()).toBe(0);
      expect(
        await page.getByText("Nine renewals are due this quarter.").count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("signed out, an admin switching public links off ends an open public artifact", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${SHARED_ID}?outside=1`,
      host: true,
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByText("Nine renewals are due this quarter.").waitFor(),
    });
    try {
      await page.evaluate(() => {
        window.artifactsServer.policy.publicLinks = "off";
      });
      await page
        .getByText(
          "This artifact isn't there, or it hasn't been shared with you. Ask whoever sent you the link to share it.",
        )
        .waitFor({ timeout: 20_000 });
    } finally {
      await page.close();
    }
  }, 60_000);

  /*
   * FOUND IN THE END-TO-END RUN. Somebody in the organization who opened a link to an artifact shared
   * with them, on the artifacts host where the app's sign-in never reaches, got "Couldn't load this
   * artifact" and a box for an invitation's code, and no way at all to sign in.
   */
  test("somebody signed out who isn't let in is offered Sign in, which starts the hand-off from the app", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${PLAN_ID}?outside=1`,
      host: true,
      unnamed: true,
      theme: "light",
      window: WIDE,
      ready: (one) => one.getByLabel("Were you sent a code?").waitFor(),
    });
    try {
      // An address the browser follows (Base UI's Button drawn as an <a>), named Sign in.
      const signIn = page.locator("a", { hasText: /^Sign in$/ });
      expect(await signIn.count()).toBeGreaterThan(0);
      const expected = `/api/auth/artifacts-host/start?to=${encodeURIComponent(`/${PLAN_ID}`)}`;
      for (const href of await signIn.evaluateAll((links) =>
        links.map((link) => link.getAttribute("href")),
      ))
        expect(href).toBe(expected);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("an invitation's code opens an artifact that isn't public", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${PLAN_ID}?outside=1`,
      host: true,
      // Not open to them yet, so the host names no organization: the code's answer does.
      unnamed: true,
      theme: "light",
      window: WIDE,
      ready: (one) => one.getByLabel("Were you sent a code?").waitFor(),
    });
    try {
      await page.getByLabel("Were you sent a code?").fill("WRONG-CODE");
      await page.getByRole("button", { name: "Open" }).click();
      await page.getByText("didn't work").first().waitFor();
      await page.getByLabel("Were you sent a code?").fill("k7qxm 2rtpb");
      await page.getByRole("button", { name: "Open" }).click();
      // The viewer's own title, above the document's first heading.
      await page
        .getByRole("heading", { name: "Q3 launch plan", level: 1 })
        .first()
        .waitFor();
      await page.getByText("Made by a Bot").waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe.skipIf(!asked)("glimpses show every kind as itself", () => {
  test("a page's card shows its picture; one still being made runs the page in its sandbox until the picture comes; no card is a placeholder", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(),
      theme: "light",
      window: WIDE,
      ready: cardsReady,
    });
    try {
      // Every card, each brought on screen: drawn as its artifact, never a stand-in.
      const titles = [
        "Q3 launch plan",
        "Pipeline dashboard",
        "Pricing calculator",
        "Board update, November",
        "Hiring tracker",
        "Signup flow",
        "Mortgage calculator",
        "Launch countdown",
      ];
      for (const title of titles) {
        const glimpse = cardOf(page, title)
          .first()
          .locator("[data-slot=artifact-glimpse]");
        await glimpse.scrollIntoViewIfNeeded();
        // Drawn by classes the stylesheet was not built for yet: attached first, styled below.
        await glimpse.locator(DRAWN).first().waitFor({ state: "attached" });
      }
      await restyle(page);

      // A page with its picture: the light one, loaded, and the page itself not run.
      const priced = cardOf(page, "Pricing calculator");
      const picture = priced.locator("[data-slot=artifact-page-thumbnail]");
      await picture.waitFor();
      expect(await picture.getAttribute("src")).toContain(
        `/artifacts/${PAGE_ID}/assets/${THUMBNAIL_LIGHT_SHA}`,
      );
      await page.waitForFunction(
        (sha) =>
          [...document.querySelectorAll("img")].some(
            (img) =>
              img.src.includes(sha) &&
              img.complete &&
              img.naturalWidth === 1280,
          ),
        THUMBNAIL_LIGHT_SHA,
      );
      expect(
        await priced.locator("[data-slot=artifact-page-live]").count(),
      ).toBe(0);

      // A page whose picture is still being made: the page itself, sandboxed, out of reach.
      const making = cardOf(page, "Mortgage calculator");
      const frame = making.locator("[data-slot=artifact-page-live]");
      await frame.waitFor();
      expect(await frame.getAttribute("sandbox")).toBe("allow-scripts");
      expect(await frame.getAttribute("src")).toStartWith(
        `${ARTIFACTS_HOST}/${PAGE_MAKING_ID}/v/1/content`,
      );
      expect(await frame.getAttribute("tabindex")).toBe("-1");
      expect(
        await frame.evaluate((element) => {
          const box = element.parentElement as HTMLElement;
          return {
            inert: box.inert,
            pointer: getComputedStyle(box).pointerEvents,
          };
        }),
      ).toEqual({ inert: true, pointer: "none" });
      // It runs: the page's own heading drew inside the frame.
      await page
        .frameLocator(
          `[data-slot=artifact-page-live][src*="${PAGE_MAKING_ID}"]`,
        )
        .getByRole("heading", { name: "Pricing" })
        .waitFor();
      expect(
        await making.locator("[data-slot=artifact-page-thumbnail]").count(),
      ).toBe(0);

      // A picture that arrives while the card is on screen takes the frame's place.
      const later = cardOf(page, "Launch countdown");
      await later.scrollIntoViewIfNeeded();
      await later
        .locator("[data-slot=artifact-page-thumbnail]")
        .waitFor({ timeout: 15_000 });
      await later
        .locator("[data-slot=artifact-page-live]")
        .waitFor({ state: "detached", timeout: 15_000 });
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("in dark, a page's card shows its dark picture", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(),
      theme: "dark",
      window: WIDE,
      ready: cardsReady,
    });
    try {
      const picture = cardOf(page, "Pricing calculator").locator(
        "[data-slot=artifact-page-thumbnail]",
      );
      await picture.waitFor({ state: "attached" });
      await restyle(page);
      await picture.waitFor();
      expect(await picture.getAttribute("src")).toContain(THUMBNAIL_DARK_SHA);
    } finally {
      await page.close();
    }
  }, 60_000);

  /*
   * A page's picture is its 1280 by 720 first screen. The card cut it from the top into a wider,
   * shorter box (`object-cover`), so the card showed mostly empty top and lost the page's lower half.
   * Now it is drawn whole, 16:9, as large as fits inside the card's preview, as a deck's slide is.
   * The page running in its sandbox before its picture comes is fitted the same way.
   */
  for (const theme of THEMES)
    for (const window of [WIDE, PHONE])
      test(`a page's card shows its whole picture, 16:9, inside the preview, ${theme} ${window.width}px`, async () => {
        const { page } = await open({
          entry: "conversation",
          path: conversation(),
          theme,
          window,
          ready: cardsReady,
        });
        try {
          /** The drawn box's shape and whether it fits its card's preview whole, and fills it. */
          const fit = async (title: string, slot: string) => {
            const glimpse = cardOf(page, title)
              .first()
              .locator("[data-slot=artifact-glimpse]");
            await glimpse.scrollIntoViewIfNeeded();
            const drawn = glimpse.locator(`[data-slot=${slot}]`);
            // Drawn by classes the stylesheet was not built for yet: attached first, styled, then seen.
            await drawn.waitFor({ state: "attached" });
            await restyle(page);
            await drawn.waitFor();
            await still(page);
            const outer = await glimpse.boundingBox();
            const inner = await drawn.boundingBox();
            if (!outer || !inner) return null;
            return {
              inside: await inside(glimpse, [drawn]),
              ratio: Math.round((inner.width / inner.height) * 100) / 100,
              // As large as fits: as tall as the preview, or as wide, less the room around it.
              fills:
                Math.abs(inner.height - (outer.height - 24)) <= 1.5 ||
                Math.abs(inner.width - (outer.width - 24)) <= 1.5,
            };
          };
          const whole = { inside: true, ratio: 1.78, fills: true };
          expect(
            await fit("Pricing calculator", "artifact-page-thumbnail"),
          ).toEqual(whole);
          expect(
            await fit("Mortgage calculator", "artifact-page-live"),
          ).toEqual(whole);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await cardOf(page, "Pricing calculator")
              .first()
              .screenshot({
                path: join(
                  shots,
                  `card-page-whole-${theme}-${window.width}.png`,
                ),
              });
            await cardOf(page, "Board update, November")
              .first()
              .screenshot({
                path: join(
                  shots,
                  `card-slides-beside-${theme}-${window.width}.png`,
                ),
              });
          }
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const window of [WIDE, PHONE])
    test(`a deck's card and tile show its whole first slide, and a diagram's card the whole diagram, ${window.width}px`, async () => {
      const { page } = await open({
        entry: "conversation",
        path: conversation(),
        theme: "light",
        window,
        ready: cardsReady,
      });
      try {
        const glimpse = cardOf(page, "Board update, November").locator(
          "[data-slot=artifact-glimpse]",
        );
        await glimpse.scrollIntoViewIfNeeded();
        const title = glimpse.getByText("Board update", { exact: true });
        const subtitle = glimpse.getByText("November 2026", { exact: true });
        await subtitle.waitFor();
        await restyle(page);
        expect(await inside(glimpse, [title, subtitle])).toBe(true);

        // A diagram's card shows the whole diagram too.
        const diagram = cardOf(page, "Signup flow").locator(
          "[data-slot=artifact-glimpse]",
        );
        await diagram.scrollIntoViewIfNeeded();
        const drawing = diagram.locator("svg").first();
        await drawing.waitFor({ state: "attached" });
        await diagram
          .getByText("Invite the team")
          .waitFor({ state: "attached" });
        await restyle(page);
        expect(await inside(diagram, [drawing])).toBe(true);
      } finally {
        await page.close();
      }

      const list = await open({
        entry: "app",
        path: "/artifacts",
        theme: "light",
        window,
        ready: (one) =>
          one.getByRole("button", { name: "Board update, November" }).waitFor(),
      });
      try {
        const tile = list.page.locator("[data-slot=artifact-tile]", {
          has: list.page.getByRole("button", {
            name: "Board update, November",
          }),
        });
        const glimpse = tile.locator("[data-slot=artifact-glimpse]");
        await glimpse.scrollIntoViewIfNeeded();
        const subtitle = glimpse.getByText("November 2026", { exact: true });
        await subtitle.waitFor();
        await restyle(list.page);
        expect(
          await inside(glimpse, [
            glimpse.getByText("Board update", { exact: true }),
            subtitle,
          ]),
        ).toBe(true);
      } finally {
        await list.page.close();
      }
    }, 60_000);
});

/*
 * The grid's card is the Settings gallery's component card: the artifact's name 16px semibold and
 * its line 12px over a glimpse of it, 8px from the next card, and nothing in it floats: a page's or a
 * deck's picture lies flat on its surface (docs/app-guidelines.md, "The look", rule 5). Reached with
 * the keyboard it takes the solid focus ring, not the half one it had, and Enter opens the artifact.
 * A deck, focused to take the arrow keys, takes the same ring.
 */
describe.skipIf(!asked)("the Artifacts grid's card", () => {
  /** The `--ring` token as the browser draws it, and how a box draws its ring and its shadows. */
  const looks = (
    page: import("playwright-core").Page,
    selector: string,
    pseudo?: string,
  ) =>
    page.evaluate(
      ({ wanted, part }) => {
        const probe = document.createElement("i");
        probe.style.color = "var(--ring)";
        document.body.append(probe);
        const ring = getComputedStyle(probe).color;
        probe.remove();
        const element = document.querySelector(wanted);
        if (!element) return null;
        const style = getComputedStyle(element, part);
        // Every shadow in the list, as x, y, blur and spread: a ring is all zero but its spread.
        const shadows = [
          ...style.boxShadow.matchAll(
            /(-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px/g,
          ),
        ].map((found) => found.slice(1, 5).map(Number));
        return {
          ring,
          boxShadow: style.boxShadow,
          floats: shadows.some(
            ([x, y, blur]) => x !== 0 || y !== 0 || blur !== 0,
          ),
          border: style.borderColor,
        };
      },
      { wanted: selector, part: pseudo },
    );

  test("reads as the gallery's card, lies flat, takes the solid ring from the keyboard and opens its artifact; a deck takes the same ring", async () => {
    const { page } = await open({
      entry: "app",
      path: "/artifacts",
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByRole("button", { name: "Pricing calculator" }).waitFor(),
    });
    try {
      const name = page.getByRole("button", {
        name: "Pricing calculator",
        exact: true,
      });
      const card = page.locator("[data-slot=artifact-tile]", { has: name });
      // The page's picture and the deck's first slide, drawn in their glimpses: sized once the
      // page is styled, so styled first.
      const screen = card.locator("[data-slot=artifact-page-screen]");
      await screen.waitFor({ state: "attached" });
      const deck = page.locator("[data-slot=artifact-tile]", {
        has: page.getByRole("button", { name: "Board update, November" }),
      });
      const slide = deck
        .locator("[data-kind=slides][data-mode=thumbnail]")
        .getByText("November 2026", { exact: true });
      await slide.waitFor({ state: "attached" });
      await restyle(page);
      await screen.waitFor();
      await slide.waitFor();

      const type = await name.evaluate((button) => {
        const line = button.nextElementSibling as HTMLElement;
        return {
          name: [
            getComputedStyle(button).fontSize,
            getComputedStyle(button).fontWeight,
          ],
          line: getComputedStyle(line).fontSize,
        };
      });
      expect(type).toEqual({ name: ["16px", "600"], line: "12px" });

      // Three cards a row, 8px apart.
      const gap = await page.evaluate(() => {
        const [first, second] = [
          ...document.querySelectorAll("[data-slot=artifact-tile]"),
        ].map((tile) => tile.getBoundingClientRect());
        return first && second ? Math.round(second.left - first.right) : null;
      });
      expect(gap).toBe(8);

      // A page's picture and a deck's slide lie flat: an edge, no shadow under them.
      expect(
        (
          await looks(
            page,
            "[data-slot=artifact-tile] [data-slot=artifact-page-screen]",
          )
        )?.floats,
      ).toBe(false);
      expect(
        (
          await looks(
            page,
            "[data-slot=artifact-tile] [data-kind=slides][data-mode=thumbnail] > div > div",
          )
        )?.floats,
      ).toBe(false);

      // Reached with the keyboard: the card's edge and its ring are the solid `ring`.
      await page.keyboard.press("Tab");
      await name.focus();
      await page.waitForTimeout(200);
      const focused = await page.evaluate(
        () => document.activeElement?.textContent,
      );
      expect(focused).toBe("Pricing calculator");
      const ring = await looks(
        page,
        "[data-slot=artifact-tile]:has(button:focus-visible) button",
        "::after",
      );
      const edge = await looks(
        page,
        "[data-slot=artifact-tile]:has(button:focus-visible)",
      );
      expect(ring?.boxShadow).toContain(ring?.ring ?? "no ring");
      expect(edge?.border).toBe(edge?.ring ?? "no ring");

      // Enter opens it, over the list.
      await page.keyboard.press("Enter");
      await page.waitForFunction(() =>
        new URL(window.location.href).searchParams.has("artifact"),
      );
      await page.getByRole("tab", { name: "Preview" }).waitFor();
    } finally {
      await page.close();
    }

    const deck = await open({
      entry: "app",
      path: `/artifacts/${DECK_ID}`,
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.locator("[data-kind=slides][data-mode=view]").waitFor(),
    });
    try {
      const view = deck.page.locator("[data-kind=slides][data-mode=view]");
      await deck.page.keyboard.press("Tab");
      await view.focus();
      await deck.page.waitForTimeout(200);
      const ring = await looks(
        deck.page,
        "[data-kind=slides][data-mode=view]:focus-visible",
      );
      expect(ring?.boxShadow).toContain(ring?.ring ?? "no ring");
    } finally {
      await deck.page.close();
    }
  }, 60_000);
});

/* ----------------------------------------------------------------------- Every screen, looked at */
