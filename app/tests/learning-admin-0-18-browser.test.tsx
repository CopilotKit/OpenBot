import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
} from "bun:test";
import type { Browser } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { APPROVED_NOT_WRITTEN } from "@/lib/learning/display";
import { ME_PATH, meResponse } from "./accounts-api";
import { bundle } from "./artifacts-screens.harness";
import { answerBotsList } from "./bots-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  LEARNING,
  learningConfigurationBody,
  learningContract,
  page as listPage,
  overviewBody,
  proposalBody,
  proposalDetailBody,
  served,
  testId,
} from "./learning-api";
import {
  HeldServer,
  openScreen,
  shoot,
  style,
  THEMES,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * Admin → Automatic learning against a server on Intelligence 0.18, in a real browser:
 *
 * - a Bot's participation offers the default or a container of its own, and nothing that leaves it
 *   out of Learning: 0.18 learns from every finished conversation of an organization that has
 *   Learning, so that choice did nothing. A Bot saved as left out reads as the default;
 * - approving a proposed skill whose skill 0.18 hasn't written yet (`publishedSkillId` null) says it
 *   is approved and that its skill comes for review once written, never "Published".
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/learning-admin-0-18-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as learning-<what>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const ORGANIZATION = "/api/v2/organizations/default";
const PROPOSAL = testId("vendor");

const bot = (id: string, name: string) => ({
  ...getGetBotResponseMock().bot,
  id,
  name,
  title: name,
  avatarSeed: id,
  hidden: false,
  mine: true,
  canManage: true,
});

/** Two Bots: one saved as left out of Learning, one with no setting of its own. */
const BOTS = [bot("ledger", "Ledger"), bot("planner", "Planner")];

class Server extends HeldServer {
  status: "pending_review" | "approved" = "pending_review";

  write(method: string, url: URL) {
    if (
      method === "POST" &&
      url.pathname === `${LEARNING.proposal(PROPOSAL)}/approve`
    ) {
      this.status = "approved";
      return served(learningContract.ApproveLearningProposalResponse, {
        proposalId: PROPOSAL,
        operation: "add",
        status: "approved",
        // Intelligence 0.18 writes the skill after the approval.
        publishedSkillId: null,
      });
    }
    return undefined;
  }

  read(url: URL, body?: unknown) {
    const path = url.pathname;
    if (path === ME_PATH)
      return meResponse({
        user: {
          id: "sam",
          name: "Sam Ortiz",
          email: "sam.ortiz@northwind.example",
          role: "admin",
        },
      });
    if (path === `${ORGANIZATION}/bots` || path === `${ORGANIZATION}/bots/read`)
      return answerBotsList(
        url.href,
        body === undefined
          ? { method: "GET" }
          : { method: "POST", body: JSON.stringify(body) },
        { visible: BOTS },
      );
    if (path === LEARNING.settings)
      return served(
        learningContract.GetLearningSettingsResponse,
        learningConfigurationBody({
          settings: {
            enabled: true,
            defaultTarget: { containerId: "openbot" },
            bots: { ledger: null },
          },
        }),
      );
    if (path === LEARNING.overview)
      return served(
        learningContract.GetLearningOverviewResponse,
        overviewBody({ pendingCandidateCount: 1 }),
      );
    if (path === LEARNING.proposals)
      return listPage(
        learningContract.ListLearningProposalsResponse,
        "proposals",
        [
          proposalBody({
            id: PROPOSAL,
            title: "summarize-vendor-payments",
            status: this.status,
          }),
        ],
      );
    if (path === LEARNING.proposal(PROPOSAL))
      return served(
        learningContract.GetLearningProposalResponse,
        proposalDetailBody({
          id: PROPOSAL,
          title: "summarize-vendor-payments",
          status: this.status,
        }),
      );
    if (path === LEARNING.skills)
      return served(learningContract.ListPublishedSkillsResponse, {
        containerId: "openbot",
        skills: [],
        nextCursor: null,
      });
    return undefined;
  }
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("presses-at-once.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

describe.skipIf(!asked)("Automatic learning on Intelligence 0.18", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of [1440, 700]) {
        const open = async () => {
          const browser = browsers.find(([name]) => name === engine)?.[1];
          if (!browser) throw new Error(`no ${engine}`);
          const server = new Server();
          const page = await openScreen({
            browser,
            script,
            server,
            path: "/admin/learning",
            ready: "Summarize vendor payments",
            theme,
          });
          await page.setViewportSize({ width, height: 900 });
          return { page, server };
        };

        test(`a Bot can't be left out of Learning, in ${engine}, ${theme}, ${width}px`, async () => {
          const { page, server } = await open();
          try {
            const ledger = page.getByRole("combobox", {
              name: "Ledger participation",
            });
            await ledger.scrollIntoViewIfNeeded();
            const shown = await ledger.textContent();
            await ledger.click();
            await page.getByRole("listbox").waitFor();
            await shoot(
              page,
              `learning-participation-${engine}-${theme}-${width}`,
            );
            // Saved as left out, it reads as the default it learns into.
            expect(shown).toMatch(/default/);
            const options = page.getByRole("option");
            expect(await options.count()).toBe(2);
            expect(
              await page.getByRole("option", { name: /Leave out/ }).count(),
            ).toBe(0);
          } finally {
            server.releaseAll();
            await page.close();
          }
        });

        test(`an approval whose skill isn't written yet says so, in ${engine}, ${theme}, ${width}px`, async () => {
          const { page, server } = await open();
          try {
            await page
              .getByRole("button", { name: /Summarize vendor payments/ })
              .first()
              .click();
            const dialog = page.getByRole("dialog");
            const approve = dialog.getByRole("button", {
              name: "Approve and publish",
            });
            await approve.waitFor();
            // The dialog's classes weren't on the page when it was styled: style it as the app is.
            await style(page);
            await approve.click();
            const said = dialog.getByRole("status");
            await said.waitFor();
            await shoot(page, `learning-approved-${engine}-${theme}-${width}`);
            expect(await said.textContent()).toBe(APPROVED_NOT_WRITTEN.note);
            await dialog.getByRole("button", { name: "Done" }).click();
            const row = page.getByRole("button", {
              name: /Summarize vendor payments/,
            });
            await page
              .getByText(APPROVED_NOT_WRITTEN.row, { exact: true })
              .first()
              .waitFor();
            await row.first().scrollIntoViewIfNeeded();
            await shoot(
              page,
              `learning-approved-row-${engine}-${theme}-${width}`,
            );
            expect(await row.first().textContent()).not.toContain("Published");
          } finally {
            server.releaseAll();
            await page.close();
          }
        });
      }
});
