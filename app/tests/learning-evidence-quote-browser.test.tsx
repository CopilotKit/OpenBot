import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
} from "bun:test";
import type { Browser } from "playwright-core";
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
import { HeldServer, openScreen, shoot, THEMES } from "./press-at-once.harness";
import { test } from "./renderer-crash";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * A Bot's answer quoted under "Learned from" in a proposed skill reads as the conversation showed it:
 * its markdown drawn, a table as a table, and the table kept inside the quote's box, scrolling there
 * if it is wider, never pushing the dialog sideways.
 *
 * FOUND ON A REAL INTELLIGENCE 0.18.1 (the Learning journeys' screens, 2026-12-12): the quote showed
 * the Bot's answer as raw markdown, a table's pipes and dashes and `**` around the total, all run
 * into one paragraph.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/learning-evidence-quote-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * the dialog is saved as learning-evidence-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const ORGANIZATION = "/api/v2/organizations/default";
const PROPOSAL = testId("vendor");
const INSIGHT = testId("ins1");

/** The answer the real run quoted: a heading, a four-column table and a bold total. */
const ANSWER = [
  "# Vendor payments, week of Nov 24",
  "",
  "| Vendor | Amount (USD) | Due date | Status |",
  "|---|---:|---|---|",
  "| Umbrella Ltd | $45,000.00 | Nov 21 | Pending (OVERDUE) |",
  "| Hooli | $999.99 | Nov 25 | Pending |",
  "| Stark Industries | $15,250.00 | Nov 26 | Paid |",
  "",
  "**Total due: $45,999.99**",
].join("\n");

/** The organization's Learning with one proposed skill, learned from that answer. */
class Server extends HeldServer {
  write() {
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
        { visible: [] },
      );
    if (path === LEARNING.settings)
      return served(
        learningContract.GetLearningSettingsResponse,
        learningConfigurationBody({
          settings: {
            enabled: true,
            defaultTarget: { containerId: "openbot" },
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
        [proposalBody({ id: PROPOSAL, title: "summarize-vendor-payments" })],
      );
    if (path === LEARNING.proposal(PROPOSAL))
      return served(
        learningContract.GetLearningProposalResponse,
        proposalDetailBody({
          id: PROPOSAL,
          title: "summarize-vendor-payments",
          insights: [
            {
              id: INSIGHT,
              statement: "Summarize vendor payments",
              impact: "Answers the weekly payments question at once.",
            },
          ],
        }),
      );
    if (path === LEARNING.evidence(INSIGHT))
      return served(learningContract.GetLearningEvidenceResponse, {
        evidence: [
          {
            kind: "conversation",
            threadId: "thread-1",
            threadName: "Weekly Vendor Payment Summary",
            threadPresent: true,
            unavailable: null,
            messageCount: 1,
            cited: [{ id: "message-1", role: "assistant", content: ANSWER }],
          },
        ],
      });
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

describe.skipIf(!asked)("a Bot's answer quoted in a proposed skill", () => {
  for (const engine of (process.env.OPENBOT_APP_ENGINES ?? "chromium")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean))
    for (const theme of THEMES)
      for (const width of [1440, 700])
        test(`is drawn as markdown and its table stays in the quote, in ${engine}, ${theme}, ${width}px`, async () => {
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
          try {
            await page.setViewportSize({ width, height: 900 });
            await page
              .getByRole("button", { name: /Summarize vendor payments/ })
              .first()
              .click();
            const dialog = page.getByRole("dialog");
            await dialog.getByText("Weekly Vendor Payment Summary").waitFor();
            await dialog
              .getByText("Weekly Vendor Payment Summary")
              .scrollIntoViewIfNeeded();
            await shoot(page, `learning-evidence-${engine}-${theme}-${width}`);
            const table = dialog.getByRole("table");
            await table.waitFor();
            expect(await table.getByRole("row").count()).toBe(4);
            expect(
              await dialog.getByText("Total due: $45,999.99").count(),
            ).toBe(1);
            expect(await dialog.getByText(/\|---|\*\*/).count()).toBe(0);
            // The quote's box holds the table: the table scrolls inside it, the dialog never sideways.
            const fits = await page.evaluate(() => {
              const quote = document
                .querySelector("[data-streamdown=table]")
                ?.closest("li");
              const body = quote?.closest("[data-slot=dialog-content]");
              if (!quote || !body) return null;
              const box = quote.getBoundingClientRect();
              const scroller = quote.querySelector(
                "[data-streamdown=table]",
              )?.parentElement;
              const inside = scroller?.getBoundingClientRect();
              return {
                tableInQuote:
                  !!inside &&
                  inside.left >= box.left - 0.5 &&
                  inside.right <= box.right + 0.5,
                quoteInDialog:
                  box.right <= body.getBoundingClientRect().right + 0.5,
                dialogSideways: body.scrollWidth > body.clientWidth + 1,
              };
            });
            expect(fits).toEqual({
              tableInQuote: true,
              quoteInDialog: true,
              dialogSideways: false,
            });
          } finally {
            server.releaseAll();
            await page.close();
          }
        });
});
