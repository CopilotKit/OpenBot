/**
 * The Chief of Staff and proactivity on the phone (src/proactivity.ts) read and say what the web app's do, against the
 * web app's own functions and words: the item a `suggest_next_step` call raised and its kind, the Bots it came from,
 * Not useful's reasons, where a covered Bot's items go, the default schedule and what it reaches, whether a Bot looks
 * on the Chief of Staff's schedule, whether OpenBot stopped a check, and an event that wakes a check.
 */
import { expect, test } from "bun:test";
import { wakeUpLine as webWakeUpLine } from "../../app/src/components/bot-proactivity/wake-up-line";
import * as coverage from "../../app/src/components/chief-of-staff/coverage-rows";
import { SCHEDULE_REACHES as WEB_SCHEDULE_REACHES } from "../../app/src/components/chief-of-staff/schedule";
import { originWords as webOriginWords } from "../../app/src/components/suggestions/origin-bots";
import { followsChiefOfStaff as webFollowsChiefOfStaff } from "../../app/src/lib/bot-proactivity/queries";
import { DEFAULT_SCHEDULE_MINUTES as WEB_DEFAULT_SCHEDULE_MINUTES } from "../../app/src/lib/chief-of-staff/mutations";
import * as nextStep from "../../app/src/lib/copilot/next-step-tool";
import { NOT_USEFUL_REASONS as WEB_NOT_USEFUL_REASONS } from "../../app/src/lib/proactive";
import { checkStopped as webCheckStopped } from "../../app/src/lib/run-stop";
import * as phone from "../src/proactivity";

const ITEM = "item_01JH8Q2ZB7W4";

test("the item a suggest_next_step call raised is read the same from every answer the server gives", () => {
  expect(phone.SUGGEST_NEXT_STEP_TOOL).toBe(nextStep.SUGGEST_NEXT_STEP_TOOL);
  const answers: unknown[] = [
    `{"suggested":"${ITEM}"}`,
    JSON.stringify(`{"suggested":"${ITEM}"}`),
    JSON.stringify(JSON.stringify(`{"suggested":"${ITEM}"}`)),
    { suggested: ITEM },
    `{"suggested":"${ITEM}","openbot_note":"Shown to the person as a card above your reply."}`,
    "Refused. The Chief of Staff already raised this today.",
    '{"suggested":""}',
    '{"suggested":42}',
    '{"other":"item_1"}',
    "[]",
    "not json",
    "",
    null,
    undefined,
  ];
  for (const answer of answers)
    expect(phone.suggestedItemOf(answer)).toBe(
      nextStep.suggestedItemOf(answer),
    );
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("an answer with OpenBot's note after it, or an id of spaces or over 200 characters, reads as the web app reads it", () => {
  for (const answer of [
    `{"suggested":"${ITEM}"}\n\n[OpenBot: you are repeating yourself] Stop and answer.`,
    '{"suggested":"   "}',
    `{"suggested":"${"x".repeat(201)}"}`,
  ])
    expect(phone.suggestedItemOf(answer)).toBe(
      nextStep.suggestedItemOf(answer),
    );
});

test("an item's kind, and the detail after it, read the same", () => {
  for (const detail of [
    "Decision: approve the Q3 pricing change before Friday.",
    "**Action:** send Grace the renewal terms.",
    "For information — the Acme contract renews on 1 Feb.",
    "action - book the room",
    "  Decision. Pick a venue",
    "**Decision**: which vendor?",
    "Decisions to make later",
    "Reply to Lin about the offsite.",
    "",
  ])
    expect(phone.kindOf(detail)).toEqual(nextStep.kindOf(detail));
});

test("the Bots an item came from are named the same", () => {
  for (const bots of [
    [{ name: "Sales" }],
    [{ name: "Sales" }, { name: "Support" }],
    [{ name: "Research" }, { name: "Sales" }, { name: "Finance" }],
  ])
    expect(phone.originWords(bots)).toBe(webOriginWords(bots));
});

test("Not useful offers the same reasons, in the same order", () => {
  expect(phone.NOT_USEFUL_REASONS.map((reason) => reason.value)).toEqual(
    WEB_NOT_USEFUL_REASONS.map((reason) => reason.value),
  );
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("Not useful's reasons are said in the web app's words", () => {
  expect(phone.NOT_USEFUL_REASONS.map((reason) => reason.label)).toEqual(
    WEB_NOT_USEFUL_REASONS.map((reason) => reason.label),
  );
});

test("where a covered Bot's items go is read the same for the routes both know", () => {
  for (const route of ["reports", "direct"])
    expect(phone.routeOf(route)).toBe(coverage.routeOf(route));
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a route neither app knows is read as the web app reads it", () => {
  expect(phone.routeOf("team_channel")).toBe(coverage.routeOf("team_channel"));
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("the Bots section says what Bots joining does in the web app's words", () => {
  expect(phone.NEW_BOTS_JOIN).toBe(coverage.NEW_BOTS_JOIN);
});

test("the default schedule, and what it reaches, are the web app's", () => {
  expect(phone.DEFAULT_SCHEDULE_MINUTES).toBe(WEB_DEFAULT_SCHEDULE_MINUTES);
  expect(phone.SCHEDULE_REACHES).toBe(WEB_SCHEDULE_REACHES);
});

test("whether a Bot looks on the Chief of Staff's schedule is read the same", () => {
  const checkIns = [
    { botId: "bot_sales", followsChiefOfStaff: true },
    { botId: "bot_sales", followsChiefOfStaff: false },
    { botId: "bot_research", followsChiefOfStaff: false },
    // A server from before sends no followsChiefOfStaff.
    { botId: "bot_finance" },
  ];
  for (const botId of ["bot_sales", "bot_research", "bot_finance", "bot_ops"]) {
    const own = checkIns.filter((checkIn) => checkIn.botId === botId);
    expect(phone.followsChiefOfStaff(checkIns, botId)).toBe(
      webFollowsChiefOfStaff(
        own as unknown as Parameters<typeof webFollowsChiefOfStaff>[0],
      ),
    );
  }
});

test("whether OpenBot stopped a check's last run is read the same", () => {
  for (const run of [
    { outcome: "failed", stopReason: "step_limit" },
    { outcome: "failed", stopReason: "no_progress" },
    { outcome: "failed", stopReason: null },
    { outcome: "failed" },
    { outcome: "raised", stopReason: "repeating" },
    { outcome: "quiet", stopReason: null },
    null,
    undefined,
  ])
    expect(
      phone.checkStopped(run as Parameters<typeof phone.checkStopped>[0]),
    ).toBe(webCheckStopped(run as Parameters<typeof webCheckStopped>[0]));
});

const wakeUp = (eventName: string, condition: string | null) => ({
  eventName,
  condition,
  enabled: true,
  waitingForSecret: false,
});

test("an event that wakes a check every time is named as the web app names it", () => {
  for (const name of ["A new email arrives in Gmail", "A pull request opens"])
    for (const condition of [null, "", "  "])
      expect(phone.wakeUpLine(wakeUp(name, condition)).title).toBe(
        webWakeUpLine(wakeUp(name, condition)),
      );
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("an event with the person's condition is named as the web app names it", () => {
  const one = wakeUp("A new email arrives in Gmail", "It's from my manager.");
  expect(phone.wakeUpLine(one).title).toBe(webWakeUpLine(one));
});
