/**
 * The decision dock's rules on the phone (src/dock): what it shows and in what order, as requests arrive, leave,
 * change and are put off, while the person pages, folds, types and replies. The phone reads the copy
 * scripts/generate-mobile-shared.ts writes of the web app's rules (shared/dock-order.ts), which
 * tests/ai-providers-copy.test.ts holds to the file word for word; every scenario here also runs through both and the
 * two must agree step by step. The phone kept a hand copy, which fell behind the web's rule each time it changed.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import * as web from "../../shared/dock-order";
import type { BotRequest } from "../src/api/generated/model";
import {
  createDockMemory,
  isReplyDraftKey,
  replyDraftKey,
} from "../src/dock/dock-memory";
import {
  approvalDecisions,
  countNews,
  partsAnswer,
  rowTitle,
  runChoices,
} from "../src/dock/dock-words";
import { clearOf, NO_EDGES, scrollEdges } from "../src/dock/scroll-edges";
import {
  type DockAction,
  type DockItem,
  type DockState,
  dockPaging,
  dockReducer,
  EMPTY_DOCK,
} from "../src/shared-copy/dock-order";

/** Requests as listRequests answers them for a Bot's main chat, trimmed to what the dock orders by. */
const item = (
  id: string,
  at: string,
  later = false,
  version = 1,
): DockItem => ({
  id,
  version: String(version),
  at: Date.parse(at),
  later,
});
const renewals = item("req_renewals", "2026-12-31T09:12:04Z");
const slackPost = item("req_slack_post", "2026-12-31T09:14:40Z");
const budget = item("req_budget_limit", "2026-12-31T09:02:11Z");
const invoice = item("req_invoice", "2026-12-31T09:20:00Z");
const offsiteCity = item("req_offsite_city", "2027-01-02T04:57:59.879Z");
const offsiteDay = item("req_offsite_day", "2027-01-02T04:57:59.881Z");
// One step's three questions, as the server lists them: raised at one moment, in the order asked, whatever the ids.
const stepCity = item("rq_zz_city", "2027-01-02T09:05:00.000Z");
const stepDay = item("rq_mm_day", "2027-01-02T09:05:00.000Z");
const stepTime = item("rq_aa_time", "2027-01-02T09:05:00.000Z");

/** Every scenario: the steps the person and the server take, from an empty dock. */
const SCENARIOS: Record<string, DockAction[]> = {
  "first list: newest first, the first waiting selected": [
    { type: "sync", items: [budget, renewals, slackPost] },
  ],
  "an arrival never jumps ahead of what is shown": [
    { type: "sync", items: [renewals, budget] },
    { type: "page", step: 1 },
    { type: "sync", items: [renewals, budget, invoice] },
  ],
  "the selected request leaves: the one now in its place": [
    { type: "sync", items: [renewals, slackPost, budget] },
    { type: "page", step: 1 },
    { type: "sync", items: [slackPost, budget] },
  ],
  "Later goes last and selects the first still waiting; Bring back returns it to the front":
    [
      { type: "sync", items: [renewals, slackPost, budget] },
      { type: "later", id: "req_slack_post" },
      {
        type: "sync",
        items: [
          renewals,
          item("req_slack_post", "2026-12-31T09:14:40Z", true),
          budget,
        ],
      },
      { type: "bringBack", id: "req_slack_post" },
    ],
  "only Later left folds to one line; a new request opens it again": [
    { type: "sync", items: [renewals] },
    { type: "later", id: "req_renewals" },
    {
      type: "sync",
      items: [item("req_renewals", "2026-12-31T09:12:04Z", true)],
    },
    {
      type: "sync",
      items: [item("req_renewals", "2026-12-31T09:12:04Z", true), invoice],
    },
  ],
  "the keyboard folds the dock and its going down opens it": [
    { type: "sync", items: [renewals, slackPost] },
    { type: "show", view: "list" },
    { type: "keyboard", open: true },
    { type: "keyboard", open: false },
  ],
  "a reply is never folded, and keeps its request whatever arrives": [
    { type: "sync", items: [renewals, slackPost] },
    { type: "reply", id: "req_renewals" },
    { type: "keyboard", open: true },
    { type: "sync", items: [renewals, slackPost, invoice] },
    { type: "closeReply" },
  ],
  "a short window starts folded and opens when it grows": [
    { type: "sync", items: [renewals, slackPost], short: true },
    { type: "short", short: false },
  ],
  "a remembered selection is opened on again": [
    {
      type: "sync",
      items: [renewals, slackPost, budget],
      remembered: "req_budget_limit",
    },
  ],
  "in a Bot's main chat, work its Bot drives leads, each group newest first": [
    {
      type: "sync",
      items: [
        invoice,
        { ...renewals, botDriven: true },
        { ...budget, botDriven: true },
      ],
    },
    {
      type: "sync",
      items: [
        invoice,
        { ...renewals, botDriven: true },
        { ...budget, botDriven: true },
        slackPost,
      ],
    },
  ],
  "what the chat you're in just asked joins after what is shown; a reply keeps its own":
    [
      {
        type: "sync",
        items: [
          { ...renewals, botDriven: true },
          { ...budget, botDriven: true },
        ],
      },
      { type: "page", step: 1 },
      {
        type: "sync",
        items: [
          { ...renewals, botDriven: true },
          { ...budget, botDriven: true },
          { ...invoice, here: true },
        ],
      },
      { type: "reply", id: "req_budget_limit" },
      {
        type: "sync",
        items: [
          { ...renewals, botDriven: true },
          { ...budget, botDriven: true },
          { ...invoice, here: true },
          { ...slackPost, here: true },
        ],
      },
      // The reply is sent: its request leaves, and the next takes its place.
      {
        type: "sync",
        items: [
          { ...renewals, botDriven: true },
          { ...invoice, here: true },
          { ...slackPost, here: true },
        ],
      },
    ],
  "opening a chat shows what it asks before a request remembered from elsewhere":
    [
      {
        type: "sync",
        items: [
          { ...renewals, botDriven: true },
          { ...budget, botDriven: true },
          { ...slackPost, botDriven: true },
          { ...invoice, here: true },
        ],
        remembered: "req_budget_limit",
      },
    ],
  "opening a chat again shows what it showed, when what the chat asked was counted then":
    [
      {
        type: "sync",
        items: [
          { ...renewals, botDriven: true },
          { ...budget, botDriven: true },
          { ...invoice, here: true },
        ],
        remembered: "req_budget_limit",
        rememberedSeen: Math.max(renewals.at, budget.at, invoice.at),
      },
    ],
  "everything answered empties the dock": [
    { type: "sync", items: [renewals] },
    { type: "sync", items: [] },
  ],
  // A Bot asked two questions in one step: both wait, raised a moment apart.
  "two questions of one step: 1 of 2, each answered brings the next into its place":
    [
      { type: "sync", items: [offsiteCity, offsiteDay] },
      // The one shown (the newer) is answered.
      { type: "sync", items: [offsiteCity] },
      { type: "sync", items: [] },
    ],
  /*
   * The server raises a step's requests at one moment and lists them in the order the model asked them: the dock keeps
   * that order and opens on the first. A card it chose that waits its turn gives way to the live one; one the person
   * paged to stays.
   */
  "a step's requests, raised together, keep the server's order": [
    { type: "sync", items: [stepCity, stepDay, stepTime] },
    {
      type: "sync",
      items: [
        stepCity,
        { ...stepDay, waitsItsTurn: true },
        { ...stepTime, waitsItsTurn: true },
      ],
    },
    { type: "page", step: 1 },
    {
      type: "sync",
      items: [
        stepCity,
        { ...stepDay, waitsItsTurn: true },
        { ...stepTime, waitsItsTurn: true },
      ],
    },
  ],
};

const run = (reducer: typeof dockReducer, steps: DockAction[]) => {
  const states: DockState[] = [];
  let state = EMPTY_DOCK;
  for (const step of steps) {
    state = reducer(state, step);
    states.push(state);
  }
  return states;
};

describe("the dock's order", () => {
  test("a step's requests keep the server's order and open on the first; what the person paged to stays", () => {
    const [read, live, paged, after] = run(
      dockReducer,
      SCENARIOS[
        "a step's requests, raised together, keep the server's order"
      ] ?? [],
    );
    const ids = [stepCity.id, stepDay.id, stepTime.id];
    expect(read?.order).toEqual(ids);
    expect(read?.selectedId).toBe(stepCity.id);
    expect(live?.order).toEqual(ids);
    expect(live?.selectedId).toBe(stepCity.id);
    expect(paged?.selectedId).toBe(stepDay.id);
    expect(after?.selectedId).toBe(stepDay.id);
  });

  test("arrivals newest first, the first waiting selected", () => {
    const [state] = run(
      dockReducer,
      SCENARIOS["first list: newest first, the first waiting selected"] ?? [],
    );
    expect(state?.order).toEqual([
      "req_slack_post",
      "req_renewals",
      "req_budget_limit",
    ]);
    expect(state?.selectedId).toBe("req_slack_post");
    expect(state && dockPaging(state)).toEqual({
      position: 1,
      total: 3,
      inLater: false,
      others: 0,
    });
  });

  test("work a Bot drives leads, with Take over on the first card; what is shown never moves", () => {
    const [first, next] = run(
      dockReducer,
      SCENARIOS[
        "in a Bot's main chat, work its Bot drives leads, each group newest first"
      ] ?? [],
    );
    expect(first?.order).toEqual([
      "req_renewals",
      "req_budget_limit",
      "req_invoice",
    ]);
    expect(first?.selectedId).toBe("req_renewals");
    expect(next?.order).toEqual([
      "req_renewals",
      "req_budget_limit",
      "req_invoice",
      "req_slack_post",
    ]);
  });

  // The orchestrator design's R46: a new request never takes what the person is on.
  test("what the chat you're in just asked is counted, not shown; a reply being written keeps its own", () => {
    const [, paged, arrived, replying, whileReplying, sent] = run(
      dockReducer,
      SCENARIOS[
        "what the chat you're in just asked joins after what is shown; a reply keeps its own"
      ] ?? [],
    );
    expect(paged?.selectedId).toBe("req_budget_limit");
    expect(arrived?.order).toEqual([
      "req_renewals",
      "req_budget_limit",
      "req_invoice",
    ]);
    expect(arrived?.selectedId).toBe("req_budget_limit");
    expect(arrived && dockPaging(arrived)).toMatchObject({
      position: 2,
      total: 3,
    });
    expect(replying?.replyId).toBe("req_budget_limit");
    expect(whileReplying?.selectedId).toBe("req_budget_limit");
    expect(whileReplying?.view).toBe("reply");
    expect(whileReplying?.heldHere).toBe("req_slack_post");
    expect(whileReplying?.order.at(-1)).toBe("req_slack_post");
    expect([sent?.view, sent?.selectedId]).toEqual(["focus", "req_invoice"]);
  });

  // Seen in real use: the dock opened on the request remembered from last time, 3 of 9, and the
  // reply typed for the chat's own question answered that one.
  test("opening a chat shows what it asks first, 1 of all, over a remembered request", () => {
    const [opened] = run(
      dockReducer,
      SCENARIOS[
        "opening a chat shows what it asks before a request remembered from elsewhere"
      ] ?? [],
    );
    expect(opened?.selectedId).toBe("req_invoice");
    expect(opened && dockPaging(opened)).toMatchObject({
      position: 1,
      total: 4,
    });
  });

  // Seen in real use: the dock opened, after a reload, on something other than what it showed.
  test("opening a chat again shows what it showed, when what the chat asked was counted then", () => {
    const [opened] = run(
      dockReducer,
      SCENARIOS[
        "opening a chat again shows what it showed, when what the chat asked was counted then"
      ] ?? [],
    );
    expect(opened?.selectedId).toBe("req_budget_limit");
  });

  // The dock draws its counter ("1 / 2, show all requests") while more than one waits.
  test("two questions of one step read 1 of 2; answered, the other takes its place and the counter goes", () => {
    const [both, one, none] = run(
      dockReducer,
      SCENARIOS[
        "two questions of one step: 1 of 2, each answered brings the next into its place"
      ] ?? [],
    );
    expect(both?.order).toEqual(["req_offsite_day", "req_offsite_city"]);
    expect(both?.selectedId).toBe("req_offsite_day");
    expect(both && dockPaging(both)).toMatchObject({ position: 1, total: 2 });
    expect(one?.order).toEqual(["req_offsite_city"]);
    expect(one?.selectedId).toBe("req_offsite_city");
    expect(one && dockPaging(one)).toMatchObject({ position: 1, total: 1 });
    expect(none?.order).toEqual([]);
    expect(countNews(0, 2, "Which day should the offsite start?")).toBe(
      "2 requests pending. Which day should the offsite start?",
    );
  });

  test("what is shown keeps its place; a new request joins after, never taking the selection", () => {
    const states = run(
      dockReducer,
      SCENARIOS["an arrival never jumps ahead of what is shown"] ?? [],
    );
    const last = states.at(-1);
    expect(last?.order).toEqual([
      "req_renewals",
      "req_budget_limit",
      "req_invoice",
    ]);
    expect(last?.selectedId).toBe("req_budget_limit");
  });

  test("when the selected request goes, the one in its place is selected", () => {
    const last = run(
      dockReducer,
      SCENARIOS["the selected request leaves: the one now in its place"] ?? [],
    ).at(-1);
    expect(last?.selectedId).toBe("req_budget_limit");
  });

  test("Later goes last and is paged apart; Bring back returns it to the front, selected", () => {
    const states = run(
      dockReducer,
      SCENARIOS[
        "Later goes last and selects the first still waiting; Bring back returns it to the front"
      ] ?? [],
    );
    expect(states[0]?.order).toEqual([
      "req_slack_post",
      "req_renewals",
      "req_budget_limit",
    ]);
    expect(states[1]?.order).toEqual([
      "req_renewals",
      "req_budget_limit",
      "req_slack_post",
    ]);
    expect(states[1]?.later).toEqual(["req_slack_post"]);
    expect(states[1]?.selectedId).toBe("req_renewals");
    expect(states[2] && dockPaging(states[2])).toEqual({
      position: 1,
      total: 2,
      inLater: false,
      others: 1,
    });
    expect(states[3]?.order[0]).toBe("req_slack_post");
    expect(states[3]?.selectedId).toBe("req_slack_post");
  });

  test("only Later left folds; something needing the person opens it on that", () => {
    const states = run(
      dockReducer,
      SCENARIOS[
        "only Later left folds to one line; a new request opens it again"
      ] ?? [],
    );
    expect(states[2]?.view).toBe("folded");
    expect(states[3]?.view).toBe("focus");
    expect(states[3]?.selectedId).toBe("req_invoice");
  });

  test("the keyboard folds the list, and its going down opens the list again", () => {
    const states = run(
      dockReducer,
      SCENARIOS["the keyboard folds the dock and its going down opens it"] ??
        [],
    );
    expect(states[2]).toMatchObject({ view: "folded", autoFold: "keyboard" });
    expect(states[3]).toMatchObject({ view: "list", autoFold: "none" });
  });

  test("a reply stays open over the keyboard and over arrivals; closed, it goes back to its request", () => {
    const states = run(
      dockReducer,
      SCENARIOS[
        "a reply is never folded, and keeps its request whatever arrives"
      ] ?? [],
    );
    expect(states[2]?.view).toBe("reply");
    expect(states[3]).toMatchObject({
      view: "reply",
      selectedId: "req_renewals",
    });
    expect(states[4]).toMatchObject({
      view: "focus",
      selectedId: "req_renewals",
      replyId: null,
    });
  });

  test("a short window starts folded, and opens once it is tall enough", () => {
    const states = run(
      dockReducer,
      SCENARIOS["a short window starts folded and opens when it grows"] ?? [],
    );
    expect(states[0]).toMatchObject({ view: "folded", autoFold: "short" });
    expect(states[1]).toMatchObject({ view: "focus", autoFold: "none" });
  });

  test("a conversation opens on the request it had selected", () => {
    const [state] = run(
      dockReducer,
      SCENARIOS["a remembered selection is opened on again"] ?? [],
    );
    expect(state?.selectedId).toBe("req_budget_limit");
  });
});

/*
 * The web app's rules, which every app reads. Never skipped: this block skipped itself wherever the web's file was
 * missing, so a move of that file would have hidden a phone copy that fell behind.
 */
const WEB_MEMORY = join(
  import.meta.dir,
  "../../app/src/lib/requests/dock-memory.ts",
);

describe("the phone's rules are the web app's", () => {
  for (const [name, steps] of Object.entries(SCENARIOS))
    test(name, () => {
      const phone = run(dockReducer, steps);
      const theirs = run(web.dockReducer, steps);
      expect(phone).toEqual(theirs);
      expect(phone.map(dockPaging)).toEqual(theirs.map(web.dockPaging));
    });
});

/*
 * A reply's key, as the web app writes it. Its dock-memory.ts reads the browser's storage, which the phone's tests
 * can't load, so the key is held to the web file's own words instead.
 */
test("a reply's key is the web app's", async () => {
  const key = replyDraftKey("bot_research", "req_renewals", 3);
  expect(key).toBe("request-reply:bot_research:req_renewals@3");
  const source = await Bun.file(WEB_MEMORY)
    .text()
    .catch(() => {
      throw new Error(
        `${WEB_MEMORY} is missing. The web's reply key moved: point this test at its new file.`,
      );
    });
  expect(source).toContain('const REPLY = "request-reply:";');
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the web source's own template literal, matched as text.
  expect(source).toContain("`${REPLY}${botId}:${requestId}@${version}`");
});

test("a reply begun to one version is never the reply to the next", () => {
  const memory = createDockMemory();
  const v1 = replyDraftKey("bot_research", "req_renewals", 1);
  const v2 = replyDraftKey("bot_research", "req_renewals", 2);
  memory.setReplyText(v1, "Yes, include renewals.");
  expect(memory.replyText(v1)).toBe("Yes, include renewals.");
  expect(memory.replyText(v2)).toBe("");
  expect(isReplyDraftKey(v1)).toBe(true);
  expect(isReplyDraftKey("conversation:c_launch")).toBe(false);
  memory.rememberSelection("c_launch", "req_renewals");
  memory.forgetAll();
  expect(memory.replyText(v1)).toBe("");
  expect(memory.rememberedSelection("c_launch")).toBeNull();
});

// A stop-all card's list of jobs, 412 tall, in a dock giving it 236 on a 390-wide phone.
test("a card's body fades at an edge with more beyond it, and not once it fits or is scrolled to its end", () => {
  expect(scrollEdges({ offset: 0, viewport: 236, content: 412 })).toEqual({
    above: false,
    below: true,
  });
  expect(scrollEdges({ offset: 90, viewport: 236, content: 412 })).toEqual({
    above: true,
    below: true,
  });
  expect(scrollEdges({ offset: 176, viewport: 236, content: 412 })).toEqual({
    above: true,
    below: false,
  });
  // A card that fits, to the pixel or with a fraction of one to spare, has no fade.
  expect(scrollEdges({ offset: 0, viewport: 120, content: 120.5 })).toEqual(
    NO_EDGES,
  );
  expect(clearOf("#242426")).toBe("#24242600");
  expect(clearOf("rgb(36, 36, 38)")).toBe("transparent");
});

test("a change in how many wait is said once, with what is selected", () => {
  expect(countNews(0, 2, "Include renewals?")).toBe(
    "2 requests pending. Include renewals?",
  );
  expect(countNews(2, 2, "Include renewals?")).toBeNull();
  expect(countNews(1, 0, undefined)).toBe("No more requests.");
  expect(countNews(0, 0, undefined)).toBeNull();
});

/** An approval as listRequests sends one, for Slack. */
const slackApproval = {
  kind: "approval",
  allowedDecisions: [
    "allow_once",
    "allow_conversation",
    "allow_always",
    "deny",
  ],
  approval: {
    action: {
      botId: "bot_research",
      toolRef: "composio/SLACK_SEND_MESSAGE",
      effect: "write",
      scope: "conversation",
      account: "Work account",
    },
  },
} as unknown as BotRequest;

test("an approval offers Allow once first, Deny beside it, and the remembered allowances behind More", () => {
  const { primary, deny, more } = approvalDecisions(slackApproval);
  expect(primary?.decision).toBe("allow_once");
  expect(deny?.decision).toBe("deny");
  expect(more.map((one) => one.decision)).toEqual([
    "allow_conversation",
    "allow_always",
  ]);
  // A decision this app doesn't know is never offered.
  expect(
    approvalDecisions({
      ...slackApproval,
      allowedDecisions: ["allow_once", "ask_a_friend"],
    } as unknown as BotRequest).more,
  ).toEqual([]);
});

test("a paused run's answers in the order its verdict puts them", () => {
  expect(
    runChoices({
      allowedChoices: ["keep_going", "stop"],
      pausedRun: { verdict: "looping" },
    } as unknown as BotRequest).map((one) => one.choice),
  ).toEqual(["stop", "keep_going"]);
  expect(
    runChoices({
      allowedChoices: ["keep_going", "stop"],
      pausedRun: { verdict: "progressing" },
    } as unknown as BotRequest)[0]?.label,
  ).toBe("Keep going");
});

test("a question in parts is one answer, a line per part, as the web app sends it", () => {
  expect(
    partsAnswer(
      [{ header: "Region" }, { header: "Period" }],
      [["EMEA ", "APAC"], ["Q4"]],
    ),
  ).toBe("Region: EMEA, APAC\nPeriod: Q4");
});

test("two rows with one subject say whose work each is", () => {
  const subjects = ["Pipeline impact", "Pipeline impact", "Post to #marketing"];
  expect(
    rowTitle(
      { subject: "Pipeline impact", job: { title: "Q4 review" } } as BotRequest,
      subjects,
    ),
  ).toBe("Pipeline impact · Q4 review");
  expect(
    rowTitle(
      { subject: "Post to #marketing", job: null } as BotRequest,
      subjects,
    ),
  ).toBe("Post to #marketing");
});
