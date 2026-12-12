import { afterAll, beforeAll, describe } from "bun:test";
import type { Browser, Page } from "playwright-core";
import type {
  LearningEvidence,
  LearningProposalDetail,
} from "@/lib/api/generated/model";
import { expectSettled } from "../../tests/support/settled-read";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { LEARNING, learningContract, served } from "./learning-api";
import { still } from "./page-still";
import {
  engines,
  HeldServer,
  openScreen,
  shoot,
  style,
  THEMES,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * What a proposed skill was learned from reads as a quoted exchange: each message the evidence cites
 * is one group, named by who said it, with the speaker heading the message and the message under it.
 *
 * FOUND IN THE LEARNING JOURNEY, 2026-12-11 (run 48933528277): Admin → Automatic learning, a
 * proposal's "Learned from" showed "Bot:" alone on a line, and the Bot's answer (a bold title, then a
 * table) started on the line after it, so the label read as a stray word rather than whose message
 * it was. On main the same evidence drew the Bot's markdown as raw text after an inline "Bot: ".
 *
 * The app's own proposal dialog, read through the query the Learning page opens it with, from a
 * server that answers at the API's addresses and shapes. Messages that start with block content (a
 * bold title and a table, a heading and a list) and a person's message on two lines.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/learning-evidence-browser.test.tsx
 *
 * Chromium by default. With OPENBOT_APP_SHOTS=<dir> the evidence is saved in light and dark, 1440
 * and 700 wide, as learning-evidence-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const PROPOSAL = "0198a012-a20f-77c0-9e33-8992f18e75d1";
const INSIGHT = "0198a012-a20f-77c0-9e33-8992f18e75a9";
const STATEMENT =
  "People ask for the week's vendor payments as a table with the total outstanding.";

const VENDOR_TABLE = [
  "**Vendor payments, week of Nov 24**",
  "",
  "| Vendor | Amount (USD) | Due date | Status |",
  "| --- | ---: | --- | --- |",
  "| Umbrella Ltd | $45,000.00 | Nov 21 | Pending (OVERDUE) |",
  "| Hooli | $999.99 | Nov 25 | Pending |",
  "| Stark | $15,250.00 | Nov 26 | Paid |",
  "",
  "Total outstanding: **$46,249.99**.",
].join("\n");

const NEXT_STEPS = [
  "### Next steps",
  "",
  "1. Pay Umbrella Ltd today; it is overdue.",
  "2. Confirm Hooli's invoice before Nov 25.",
].join("\n");

const evidence: LearningEvidence[] = [
  {
    kind: "conversation",
    threadId: "thread-vendors",
    threadName: "Weekly Vendor Payment Summary",
    threadPresent: true,
    unavailable: null,
    messageCount: 2,
    cited: [
      {
        id: "message-ask",
        role: "user",
        content: "What do we owe vendors this week?\nOnly the unpaid ones.",
      },
      { id: "message-table", role: "assistant", content: VENDOR_TABLE },
    ],
  },
  {
    kind: "conversation",
    threadId: "thread-follow-up",
    threadName: "Vendor follow-up",
    threadPresent: true,
    unavailable: null,
    messageCount: 2,
    cited: [
      {
        id: "message-tool",
        role: "tool",
        content: '{"vendor":"Hooli","amount":999.99,"due":"2026-11-25"}',
      },
      { id: "message-steps", role: "assistant", content: NEXT_STEPS },
    ],
  },
];

const detail: LearningProposalDetail = {
  id: PROPOSAL,
  runId: "0198a012-a20f-77c0-9e33-8992f18e75c0",
  title: "Vendor payment summary",
  description: "Summarize vendor payment obligations",
  reason: "Two conversations asked for the same vendor table.",
  operation: "add",
  status: "pending_review",
  createdAt: "2026-11-24T12:00:00.000Z",
  reviewedAt: null,
  publishedSkillId: null,
  files: [
    {
      path: "SKILL.md",
      content:
        "---\nname: vendor-payment-summary\ndescription: Summarize vendor payment obligations\n---\n\n# Vendor Payment Obligation Summary\n\n1. List each obligation with its amount, due date and status.\n",
    },
  ],
  insights: [{ id: INSIGHT, statement: STATEMENT, impact: "Saves a lookup." }],
};

/** The Learning API, as the proposal dialog reads it. */
class Server extends HeldServer {
  write() {
    return undefined;
  }
  read(url: URL) {
    if (url.pathname === LEARNING.proposal(PROPOSAL))
      return served(learningContract.GetLearningProposalResponse, detail);
    if (url.pathname === LEARNING.evidence(INSIGHT))
      return served(learningContract.GetLearningEvidenceResponse, {
        evidence,
      });
    return undefined;
  }
}

/** Every message the evidence cites, in order, as the dialog draws it. */
const CITED = evidence.flatMap((entry) =>
  entry.kind === "conversation" ? entry.cited : [],
);

/**
 * The evidence as the page lays it out, read in the page: per piece of evidence, each group and
 * whether it carries its speaker, any speaker drawn outside the group it names, and whether the
 * Bot's markdown is drawn as markdown.
 */
function layout(page: Page) {
  return page.getByRole("dialog").evaluate((dialog) => {
    const items = [...dialog.querySelectorAll("li")];
    const words = (element: Element | null) =>
      (element?.textContent ?? "").trim().replace(/:$/, "").trim();
    const groups = items.flatMap((item) => [
      ...item.querySelectorAll('[role="group"]'),
    ]);
    const labels = groups.map((group) =>
      document.getElementById(group.getAttribute("aria-labelledby") ?? ""),
    );
    const said = new Set(labels.map(words).filter(Boolean));
    /*
     * A speaker drawn as a row or a word of its own, outside the group it names: any element whose
     * whole text is a speaker's name and that is not, or is not inside, the label of a group.
     */
    const stray = items.flatMap((item) =>
      [...item.querySelectorAll("*")].filter(
        (element) =>
          said.has(words(element)) &&
          !labels.some((label) => label?.contains(element)),
      ),
    );
    return {
      groups: groups.map((group, index) => {
        const label = labels[index] ?? null;
        const top = (element: Element | null | undefined) =>
          element?.getBoundingClientRect().top ?? 0;
        const message = [...group.querySelectorAll("*")].find(
          (element) =>
            !label?.contains(element) &&
            !element.contains(label) &&
            words(element) !== "",
        );
        return {
          // Named by a label of its own, inside the group.
          labelled:
            label !== null && group.contains(label) && words(label) !== "",
          // The speaker heads the message: above it, not beside it or after it.
          heads:
            message !== undefined &&
            (label?.getBoundingClientRect().bottom ?? Infinity) <=
              top(message) + 1,
          // The message itself is in the group, beyond its speaker.
          speaks: words(group).length > words(label).length,
        };
      }),
      stray: stray.length,
      tables: groups.filter((group) => group.querySelector("table")).length,
      lists: groups.filter((group) => group.querySelector("ol")).length,
      rawMarkdown: groups.some((group) =>
        /\| ---|\*\*|^#+ /m.test(group.textContent ?? ""),
      ),
      // A wide table scrolls inside the quote; the dialog itself never scrolls sideways.
      dialogFits: dialog.scrollWidth <= dialog.clientWidth + 1,
    };
  });
}

const EXPECTED = {
  groups: CITED.map(() => ({ labelled: true, heads: true, speaks: true })),
  stray: 0,
  tables: 1,
  lists: 1,
  rawMarkdown: false,
  dialogFits: true,
};

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("learning-evidence.fixture.tsx");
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

const browserOf = (engine: string) => {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  return browser;
};

/** The dialog for the proposal, once its evidence is drawn and styled. */
async function openDialog(
  engine: string,
  theme: (typeof THEMES)[number],
  width: number,
) {
  const page = await openScreen({
    browser: browserOf(engine),
    script,
    server: new Server(),
    path: `/admin/learning/${PROPOSAL}`,
    ready: STATEMENT,
    theme,
  });
  await page.setViewportSize({ width, height: 900 });
  await style(page);
  await still(page);
  return page;
}

describe.skipIf(!asked)("what a proposed skill was learned from", () => {
  for (const engine of engines) {
    for (const width of [1440, 700])
      test(`each cited message is one group headed by its speaker, the Bot's as markdown, ${width} wide, in ${engine}`, async () => {
        const page = await openDialog(engine, "light", width);
        try {
          await expectSettled(() => layout(page)).toEqual(EXPECTED);
        } finally {
          await page.close();
        }
      }, 60_000);

    test.skipIf(!process.env.OPENBOT_APP_SHOTS)(
      `screenshots: the evidence in light and dark, 1440 and 700 wide, in ${engine}`,
      async () => {
        for (const theme of THEMES)
          for (const width of [1440, 700]) {
            const page = await openDialog(engine, theme, width);
            try {
              await page
                .getByRole("dialog")
                .locator("li")
                .first()
                .evaluate((item) => item.scrollIntoView({ block: "start" }));
              await shoot(
                page,
                `learning-evidence-${engine}-${theme}-${width}`,
              );
              await page
                .getByRole("dialog")
                .locator("li")
                .last()
                .evaluate((item) => item.scrollIntoView({ block: "end" }));
              await shoot(
                page,
                `learning-evidence-${engine}-${theme}-${width}-end`,
              );
            } finally {
              await page.close();
            }
          }
      },
      180_000,
    );
  }
});
