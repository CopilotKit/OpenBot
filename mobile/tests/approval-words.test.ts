/**
 * The phone's Questions and approvals screen says what a Bot wants to do in the words the web card
 * uses, shows a settings change's before, after and who it reaches, and never offers "Always allow"
 * on a change the organization set to ask every time.
 *
 * FOUND IN OPENBOT MOBILE (iOS simulator, local stack): an admin's organization change read
 * "general-assistant asks to use openbot-settings/update_organization_settings" over
 * `{"settings": {"proactiveDailyRuns": 22}}`, with "Always allow this scope", which the server
 * refuses for it. The approval below is that one, as the API sent it.
 *
 * The phone's copies are held to the web's originals (shared/tool-name.ts, shared/standing-rule.ts).
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DOCS_LAYOUT,
  DOCS_PAGE_BREAK,
  SHEETS_RULE,
} from "../../app/tests/approval-edit-payloads";
import {
  offeredChoices as webOfferedChoices,
  offersStandingRule as webOffersStandingRule,
  sharedChoices as webSharedChoices,
  standingChoices as webStandingChoices,
} from "../../shared/standing-rule";
import {
  approvalDetails as webApprovalDetails,
  approvalPhrase as webApprovalPhrase,
  ruleTitle as webRuleTitle,
  shareWords as webShareWords,
} from "../../shared/tool-name";
import {
  type ApprovalActionWords,
  approvalAsk,
  approvalCaption,
  approvalCard,
  approvalChange,
  approvalChoices,
  approvalDetails,
  approvalShareText,
  approvalTitle,
  decisionDescription,
  decisionLabel,
  isShare,
  offersStandingRule,
  ruleTitle,
  sharedApprovalChoices,
  standingChoices,
} from "../src/approval-words";

/*
 * FOUND IN DOGFOODING (9 Dec 2026): the phone asked "gmail send email on composio-gmail" and listed
 * rules as "composio-gmail/GMAIL_SEND_EMAIL · composio-gmail", where the web says "send email on
 * Gmail". An app's action reads in words on the app by its name, as the web reads it.
 */
test("an app's action and a rule for it read as the web names them", () => {
  const app = (scope: string, tool: string) => ({
    botId: "scout",
    toolRef: `${scope}/${tool}`,
    scope,
  });
  const actions = [
    app("composio-gmail", "GMAIL_SEND_EMAIL"),
    app("composio-slack", "SLACK_SEND_MESSAGE"),
    app("composio-github", "GITHUB_CREATE_AN_ISSUE"),
    app("composio-googledrive", "GOOGLEDRIVE_FIND_FILE"),
    app("notion", "notion-fetch"),
    app("linear", "create_issue"),
  ];
  for (const action of actions) {
    expect(approvalAsk(action)).toBe(webApprovalPhrase(action));
    expect(approvalAsk(action)).not.toMatch(/[A-Z]{2,}_|composio-/);
  }
  const rules = [
    { toolRef: "composio-gmail/GMAIL_SEND_EMAIL", scope: "composio-gmail" },
    { toolRef: "composio-gmail/*", scope: "*" },
    { toolRef: "*", scope: "*" },
    { toolRef: "openbot-settings/update_my_settings", scope: "*" },
  ];
  for (const rule of rules) expect(ruleTitle(rule)).toEqual(webRuleTitle(rule));
});

/** The organization change the phone showed, as listApprovals sent it. */
const organizationChange: ApprovalActionWords = {
  botId: "general-assistant",
  toolRef: "openbot-settings/update_organization_settings",
  scope: "openbot-settings",
  args: { settings: { proactiveDailyRuns: 22 } },
  target: {
    url: "builtin://openbot-settings",
    change: {
      after: { proactiveDailyRuns: 22 },
      before: { proactiveDailyRuns: 81 },
      changes: [
        {
          after: "Up to 22 check-ins a day per Bot for each person",
          label: "Daily limit",
          before: "Up to 81 check-ins a day per Bot for each person",
        },
      ],
      summary: "Daily limit: Up to 22 check-ins a day per Bot for each person",
      affected: {
        count: 2,
        people: [
          { name: "Priya Raman", email: "priya@northwind.test" },
          { name: "Marcus Bell", email: "marcus@northwind.test" },
        ],
        summary: "Everyone in OpenBot (2 people)",
      },
    },
    effect: "write",
    serverId: "openbot-settings",
    toolName: "update_organization_settings",
  },
  policy: {
    behaviour: "ask",
    source: "safety",
    reason: "Changes to your organization ask you every time.",
    closed: true,
  },
};

test("a command on the Bot's own computer says whose computer, never 'on workspace'", () => {
  const asked = approvalAsk({
    botId: "scout",
    toolRef: "computer_run_command",
    scope: "workspace",
  });
  expect(asked).toEndWith("on its computer");
  expect(asked).not.toContain("workspace");
});

test("an organization change reads as the web card says it, with the Bot by name", () => {
  expect(approvalTitle(organizationChange, "General Assistant")).toBe(
    "General Assistant wants to change your organization's settings",
  );
  // Never the ids the screen used to show.
  expect(approvalTitle(organizationChange, "General Assistant")).not.toContain(
    "openbot-settings",
  );
  expect(approvalTitle(organizationChange, undefined)).toBe(
    "Your Bot wants to change your organization's settings",
  );
});

test("its change shows before and after in the screens' words, and who it reaches", () => {
  expect(approvalChange(organizationChange.target)).toEqual({
    summary: "Daily limit: Up to 22 check-ins a day per Bot for each person",
    rows: [
      {
        label: "Daily limit",
        before: "Up to 81 check-ins a day per Bot for each person",
        after: "Up to 22 check-ins a day per Bot for each person",
      },
    ],
    affected: {
      summary: "Everyone in OpenBot (2 people)",
      people: ["Priya Raman", "Marcus Bell"],
      more: 0,
    },
  });
});

test("a change the organization set to ask every time offers only Allow once and Deny", () => {
  expect(approvalChoices(organizationChange)).toEqual(["allow_once", "deny"]);
  const open = {
    ...organizationChange,
    policy: { source: "default", behaviour: "ask" },
  };
  expect(approvalChoices(open)).toEqual([
    "allow_once",
    "allow_conversation",
    "allow_always",
    "deny",
  ]);
});

test("a change with no rows lists the values that differ", () => {
  expect(
    approvalChange({
      change: {
        summary: "Narration on",
        before: { narration: false, skin: "classic" },
        after: { narration: true, skin: "classic" },
      },
    }),
  ).toEqual({
    summary: "Narration on",
    rows: [{ label: "Narration", before: "Off", after: "On" }],
  });
  expect(approvalChange({ url: "https://example.test" })).toBeNull();
  expect(approvalChange(undefined)).toBeNull();
});

test("every settings tool reads exactly as the web names it", () => {
  const settings = (tool: string, args?: unknown, target?: unknown) => ({
    botId: "scout",
    toolRef: `openbot-settings/${tool}`,
    scope: "openbot-settings",
    args,
    target,
  });
  const cases = [
    settings("update_my_settings"),
    settings("update_my_bot", {}, { change: { bot: { name: "Scout" } } }),
    settings("update_my_bot"),
    settings("update_organization_settings"),
    settings("manage_people", { action: "invite" }),
    settings("manage_people", { action: "change_role" }),
    settings("manage_people", { action: "remove" }),
    settings("manage_people"),
    settings("manage_teams", { action: "create" }),
    settings("manage_teams", { action: "rename" }),
    settings("manage_teams", { action: "move" }),
    settings("manage_teams", { action: "add_member" }),
    settings("manage_teams", { action: "remove_member" }),
    settings("manage_teams"),
    settings("manage_people", { action: "cancel_invitation" }),
    settings("manage_teams", { action: "leave" }),
    settings("manage_teams", { action: "delete" }),
    ...[
      "approve_request",
      "dismiss_request",
      "withdraw_request",
      "owner_grants",
      "every_bot",
      "account_mode",
      "turn_off",
      "component_bots",
      "save_component",
      "publish_component",
      "team_grants",
    ].map((action) => settings("manage_app_for_org", { action })),
    settings("manage_app_for_org"),
    ...[
      "rename",
      "default_ai",
      "revoke_key",
      "reset_computer",
      "update_computer",
      "stop_person_computers",
    ].map((action) => settings("manage_organization", { action })),
    settings("manage_organization"),
    settings(
      "create_bot",
      { name: "CEO talks" },
      { change: { after: { bot: { name: "CEO talks" } } } },
    ),
    settings("create_bot", { name: "CEO talks" }),
    settings("create_bot"),
    settings(
      "write_skill",
      { slug: "weekly-report" },
      {
        change: {
          before: { skill: null },
          after: { skill: { slug: "weekly-report" } },
        },
      },
    ),
    settings(
      "write_skill",
      { slug: "weekly-report" },
      {
        change: {
          before: { skill: { slug: "weekly-report" } },
          after: { skill: { slug: "weekly-report" } },
        },
      },
    ),
    settings("write_skill"),
    settings(
      "save_code_to_github",
      { folder: "openbot.co", replaceHistory: true },
      {
        change: {
          after: {
            branch: "sam/retarget",
            replaces: { commits: 3, titles: ["Fix nav"] },
          },
        },
      },
    ),
    settings(
      "save_code_to_github",
      { folder: "openbot.co", branch: "sam/retarget" },
      { change: { after: { branch: "sam/retarget" } } },
    ),
    settings("save_code_to_github", {
      folder: "openbot.co",
      branch: "fix/login",
      replaceHistory: true,
    }),
    settings("save_code_to_github", { folder: "openbot.co" }),
    settings("save_code_to_github"),
    settings("get_code_from_github", { repository: "acme/site" }),
  ];
  for (const action of cases)
    expect(approvalAsk(action)).toBe(webApprovalPhrase(action));
});

/*
 * FOUND BUILDING SHARED CONVERSATIONS FOR THE PHONE (16 Dec 2026): the phone kept its own list of the settings tools'
 * words, and every tool added after it read as its raw name. A Bot adding someone to a shared conversation asked
 * "Scout wants to manage shared conversation on OpenBot settings", where the web asks "add someone to a shared
 * conversation"; `manage_conversation`, `manage_bot`, `share_bot` and a dozen more read the same way. The phone reads
 * these words from its written copy of shared/tool-name.ts now, and every tool and every action that file names is
 * held here, read out of the file itself, so a tool added later is held too.
 */
const sharedToolName = readFileSync(
  join(import.meta.dir, "..", "..", "shared", "tool-name.ts"),
  "utf8",
);

/** The body of one top-level function in shared/tool-name.ts, by its name. */
function functionBody(name: string): string {
  const start = sharedToolName.search(
    new RegExp(`^(?:export )?function ${name}\\(`, "m"),
  );
  const end = sharedToolName.indexOf("\n}\n", start);
  if (start < 0 || end < 0)
    throw new Error(`No ${name} in shared/tool-name.ts`);
  return sharedToolName.slice(start, end);
}

/**
 * Each tool a `switch (tool)` names, with every action it names: the keys of its table (`add_person: "…"`), and the
 * cases of the function it hands the action to (`manageBotAsk(asked, …)`).
 */
function toolsAndActions(body: string): { tool: string; actions: string[] }[] {
  const cases = [...body.matchAll(/^ {4}case "([a-z_]+)":/gm)];
  return cases.map((match, index) => {
    const block = body.slice(match.index, cases[index + 1]?.index);
    const handedTo = /return (\w+Ask)\(asked/.exec(block)?.[1];
    const actions = [
      ...[...block.matchAll(/^ {10}([a-z_]+):/gm)],
      ...(handedTo
        ? [...functionBody(handedTo).matchAll(/^ {4}case "([a-z_]+)":/gm)]
        : []),
    ].map((action) => action[1] as string);
    return { tool: match[1] as string, actions: [...new Set(actions)] };
  });
}

test("the settings tools' table was found, so every tool in it is held", () => {
  const tools = toolsAndActions(functionBody("settingsAsk")).map(
    (each) => each.tool,
  );
  expect(tools.length).toBeGreaterThan(25);
  expect(tools).toContain("manage_shared_conversation");
  expect(tools).toContain("manage_conversation");
});

test("every settings tool and every action it names reads on the phone as on the web, and its rule's title too", () => {
  const named = { change: { bot: { name: "Scout" } } };
  for (const { tool, actions } of toolsAndActions(
    functionBody("settingsAsk"),
  )) {
    for (const action of [undefined, ...actions])
      for (const target of [undefined, named]) {
        const asked: ApprovalActionWords = {
          botId: "scout",
          toolRef: `openbot-settings/${tool}`,
          scope: "openbot-settings",
          args: action ? { action } : {},
          target,
        };
        expect({ tool, action, said: approvalAsk(asked) }).toEqual({
          tool,
          action,
          said: webApprovalPhrase(asked),
        });
      }
    const rule = { toolRef: `openbot-settings/${tool}`, scope: "*" };
    expect({ tool, title: ruleTitle(rule) }).toEqual({
      tool,
      title: webRuleTitle(rule),
    });
  }
});

test("every Routines screen tool the web names reads on the phone as on the web", () => {
  for (const { tool } of toolsAndActions(functionBody("routinesAsk")))
    for (const target of [
      undefined,
      { change: { subject: { name: "Ship 1.3" } } },
    ]) {
      const asked = {
        botId: "scout",
        toolRef: `routines/${tool}`,
        scope: "routines",
        target,
      };
      expect({ tool, said: approvalAsk(asked) }).toEqual({
        tool,
        said: webApprovalPhrase(asked),
      });
    }
});

test("a Bot's change to a shared conversation asks in the People list's words, never the tool's name", () => {
  const asked = (tool: string, action?: string) =>
    approvalTitle(
      {
        botId: "scout",
        toolRef: `openbot-settings/${tool}`,
        scope: "openbot-settings",
        args: action ? { action } : {},
      },
      "Scout",
    );
  expect(asked("manage_shared_conversation", "start")).toBe(
    "Scout wants to start a shared conversation",
  );
  expect(asked("manage_shared_conversation", "add_person")).toBe(
    "Scout wants to add someone to a shared conversation",
  );
  expect(asked("manage_shared_conversation", "approve")).toBe(
    "Scout wants to decide what a Bot asked to do",
  );
  expect(asked("manage_shared_conversation")).toBe(
    "Scout wants to change a shared conversation",
  );
  expect(asked("manage_conversation", "leave")).toBe(
    "Scout wants to leave a group conversation",
  );
  expect(asked("manage_conversation")).toBe(
    "Scout wants to change your conversations",
  );
});

/** A routine's Run now, waiting, as `prepareRoutineOperationCall` on the server works it out. */
const runNow: ApprovalActionWords = {
  botId: "scout",
  toolRef: "routines/run_routine",
  scope: "routines",
  args: { id: "routine-brief" },
  target: {
    serverId: "routines",
    toolName: "run_routine",
    effect: "write",
    change: {
      subject: { kind: "routine", name: "Morning brief" },
      before: { routine: "routine-brief" },
      after: { routine: "routine-brief", run: "now" },
      summary:
        'Run "Morning brief" now, for real. Scout does the work and can post and take actions.',
      changes: [
        {
          label: "What it does",
          before: null,
          after:
            "Summarize my unread mail and the meetings on my calendar today.",
        },
        { label: "Where it posts", before: null, after: "Morning briefings" },
      ],
    },
  },
  policy: { behaviour: "ask", source: "default" },
};

/*
 * FOUND AFTER THE COPY FOLLOW-UP (OpenBot #3124): approving a routine's Run now on the phone read
 * "Scout wants to run routine on routines" over "Not set ↓ Summarize my unread mail…" and "Not set ↓
 * Morning briefings", as if running the routine made it. The web card says what the run does and
 * where it posts, as values; the phone now says the same.
 */
test("a routine's Run now says what the run does and where it posts, as values, as on the web", () => {
  expect(approvalTitle(runNow, "Scout")).toBe(
    "Scout wants to run “Morning brief” now",
  );
  expect(approvalChange(runNow.target, runNow.toolRef)).toEqual({
    summary:
      'Run "Morning brief" now, for real. Scout does the work and can post and take actions.',
    rows: [
      {
        label: "What it does",
        before: null,
        after:
          "Summarize my unread mail and the meetings on my calendar today.",
      },
      { label: "Where it posts", before: null, after: "Morning briefings" },
    ],
    values: true,
  });
  // A settings change keeps its before and after.
  expect(
    approvalChange(organizationChange.target, organizationChange.toolRef)
      ?.values,
  ).toBeUndefined();
});

/*
 * FOUND IN THE PHONE SCREENSHOTS (7 Dec 2026): the chat's card showed why it asks in place of the
 * summary, so 'Run "Morning brief" now, for real' never showed, and its 80-point label column broke
 * "Where it posts" over two lines. It keeps the summary under the reason now, and stacks each label
 * over its value, as Needs you does.
 */
test("the chat's Run now card keeps 'now, for real' under why it asks, each label over its value", () => {
  const summary =
    'Run "Morning brief" now, for real. Scout does the work and can post and take actions.';
  const lines = [
    {
      label: "What it does",
      value: "Summarize my unread mail and the meetings on my calendar today.",
    },
    { label: "Where it posts", value: "Morning briefings" },
  ];
  const why = "You asked to review changes before they happen.";
  expect(
    approvalCard({
      ...runNow,
      policy: { behaviour: "ask", source: "default", reason: why },
    }),
  ).toEqual({ caption: why, lead: summary, lines, stacked: true });
  // With nothing to say why, the summary is the caption, and isn't said twice.
  expect(approvalCard(runNow)).toEqual({
    caption: summary,
    lines,
    stacked: true,
  });
  // A settings change says its summary and no lines; anything else lists what it sends, side by side.
  expect(approvalCard(organizationChange)).toEqual({
    caption: "Changes to your organization ask you every time.",
    lines: [],
  });
  expect(
    approvalCard({
      botId: "scout",
      toolRef: "gmail/send_email",
      scope: "gmail",
      args: { to: "sam@example.test" },
    }).stacked,
  ).toBeUndefined();
});

test("every Routines screen tool reads exactly as the web names it", () => {
  const routines = (tool: string, target?: unknown) => ({
    botId: "scout",
    toolRef: `routines/${tool}`,
    scope: "routines",
    target,
  });
  const named = (name: string) => ({ change: { subject: { name } } });
  const cases = [
    routines("run_routine", runNow.target),
    routines("run_routine"),
    routines("delete_goal", named("Ship 1.3")),
    routines("delete_goal"),
    routines("update_check_in", named("Vendor renewal")),
    routines("update_check_in"),
    routines("delete_check_in", named("Vendor renewal")),
    routines("delete_check_in"),
    routines("update_trigger", named("Triage new issues")),
    routines("update_trigger"),
    routines("disconnect_github_events", named("acme/storefront")),
    routines("disconnect_github_events"),
  ];
  for (const action of cases)
    expect(approvalAsk(action)).toBe(webApprovalPhrase(action));
});

test("the standing-answer rule is the web's", () => {
  const policies = [
    undefined,
    { source: "default", behaviour: "ask" },
    { source: "task", behaviour: "ask" },
    { source: "safety", behaviour: "ask", closed: true },
    { source: "team_rule", behaviour: "hand_off" },
  ];
  for (const policy of policies) {
    const action = { ...organizationChange, policy };
    expect(offersStandingRule(action)).toBe(webOffersStandingRule(action));
  }
});

/*
 * A link the Bot found allows its website for the conversation, never the whole tool and never always,
 * as Claude Cowork's "Allow all for this website" (read 15 Dec 2026). The phone offered "Allow for
 * this conversation" and "Always allow" on one, which let the Bot open any link without asking.
 */
test("a found link offers its website for the conversation, as the web card does, and never always", () => {
  const link = (site?: string) => ({
    ...organizationChange,
    toolRef: "fetch_url",
    policy: {
      source: "link",
      behaviour: "ask",
      ...(site ? { site } : {}),
    },
  });
  expect(approvalChoices(link("docs.example.com"))).toEqual([
    "allow_once",
    "allow_conversation",
    "deny",
  ]);
  expect(decisionLabel(link("docs.example.com"), "allow_conversation")).toBe(
    "Allow all for this website",
  );
  // No website named: the tool asks every time.
  expect(approvalChoices(link())).toEqual(["allow_once", "deny"]);
  for (const action of [
    link("docs.example.com"),
    link(),
    organizationChange,
    { ...organizationChange, policy: { source: "default", behaviour: "ask" } },
  ])
    expect(standingChoices(action)).toEqual(webStandingChoices(action));
});

/*
 * FOUND IN REVIEW (22 Dec 2026): the card that turns Skip approvals on said "You're asked again next
 * time" under Allow once, and allowing it is what stops the asking.
 */
test("the card that turns Skip approvals on says it stays on; every other card still asks again", () => {
  const card = (args: Record<string, unknown>) => ({
    ...organizationChange,
    toolRef: "openbot-settings/manage_approval_rules",
    args,
  });
  const on = card({ action: "skip_approvals", skip: { on: true } });
  expect(decisionDescription(on, "allow_once")).toContain("stays on");
  expect(decisionLabel(on, "allow_once")).toBe("Allow once");
  for (const other of [
    card({ action: "skip_approvals", skip: { on: false } }),
    card({ action: "list" }),
    organizationChange,
  ])
    expect(decisionDescription(other, "allow_once")).toContain(
      "asked again next time",
    );
});

/*
 * The phone offers exactly the answers the server takes (`allowedDecisions`), as the web card does
 * (dogfooding, 18 Dec 2026): a link's card offered Always allow, which the server refused. A rule the
 * phone has never heard of is the server's to say; a value it doesn't know is left off.
 */
test("the answers offered are the server's own list, as the web's, and worked out only without one", () => {
  const cases: [ApprovalActionWords, string[] | undefined][] = [
    [
      {
        ...organizationChange,
        policy: { source: "link", behaviour: "ask", site: "clerk.com" },
      },
      ["allow_once", "allow_conversation", "deny"],
    ],
    [
      {
        ...organizationChange,
        policy: { source: "a_rule_added_later", behaviour: "ask" },
      },
      ["allow_once", "allow_for_a_week", "deny"],
    ],
    [organizationChange, ["allow_once", "deny"]],
    [{ ...organizationChange, policy: { source: "default" } }, undefined],
    [
      {
        ...organizationChange,
        policy: { source: "team_rule", behaviour: "hand_off" },
      },
      undefined,
    ],
  ];
  for (const [action, allowedDecisions] of cases)
    expect(approvalChoices(action, allowedDecisions)).toEqual(
      webOfferedChoices({ action, allowedDecisions }),
    );
  expect(approvalChoices(cases[0][0], cases[0][1])).not.toContain(
    "allow_always",
  );
  expect(approvalChoices(cases[1][0], cases[1][1])).toEqual([
    "allow_once",
    "deny",
  ]);
});

/*
 * FOUND WITH TRAVIS'S P2 (18 Dec 2026): a shared conversation's card offered Allow once to a member
 * who may only read it, which the server refused. Its answers are the server's list for that reader.
 */
test("a shared conversation's card offers what the server takes from this reader, as the web's", () => {
  const lists: (string[] | undefined)[] = [
    ["allow_once", "deny"],
    ["deny"],
    [],
    ["allow_once", "allow_conversation", "allow_always", "deny"],
    undefined,
  ];
  for (const allowedDecisions of lists)
    expect(sharedApprovalChoices(allowedDecisions)).toEqual(
      webSharedChoices({ allowedDecisions }),
    );
  expect(sharedApprovalChoices(["deny"])).toEqual(["deny"]);
  expect(sharedApprovalChoices([])).toEqual([]);
});

test("another action's arguments read as labelled lines, as on the web", () => {
  const args = [
    { to: "sam@example.test", subject: "Hello", urgent: true, count: 3 },
    { ref: "f3e43", snapshotId: 4 },
    { recipientIds: ["a", "b"], url: "https://example.test", nested: { a: 1 } },
    null,
    ["not", "an", "object"],
    // A placeholder for the signed-in account or main calendar, and a message by its timestamp.
    { user_id: "me", draft_id: "r-1" },
    { calendar_id: "primary", event_id: "e-4kq9c1" },
    { channel: "#bot-parity-testing", thread_ts: "1797096216.707399" },
    // Google Docs and Sheets edits as the parity runs' cards were given them (PX-22, PX-28).
    DOCS_LAYOUT,
    DOCS_PAGE_BREAK,
    SHEETS_RULE,
    {
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "Thanks" } }],
      requests: [
        { insertText: { location: { index: 12 }, text: "3. Risks" } },
        {
          repeatCell: {
            fields: "userEnteredFormat(backgroundColor,textFormat.bold)",
          },
        },
      ],
    },
  ];
  for (const each of args)
    expect(approvalDetails(each)).toEqual(webApprovalDetails(each));
});

/*
 * FOUND ON STAGING 349 (1 Jan 2027): a Gmail draft's card showed a bare "No" under its body. A flag is a
 * labelled line, and a message's structure reads as its words, never its flags or numbers bare; the phone
 * as the web (app/tests/request-one-state.test.tsx holds the web card).
 */
test("no card line carries a bare yes, no or number: a flag is labelled, and a message's words come without its flags", () => {
  const draft = {
    recipient_email: "proof-yes2@example.com",
    subject: "Proof yes2",
    body: "Hello, proof note.",
    is_html: false,
    include_signature: false,
  };
  const slack = {
    channel: "#sales",
    blocks: [
      {
        type: "rich_text",
        elements: [
          {
            type: "rich_text_list",
            indent: 0,
            border: 0,
            elements: [{ type: "text", text: "EMEA first" }],
          },
        ],
        unfurl: false,
      },
    ],
  };
  for (const each of [draft, slack]) {
    const lines = approvalDetails(each);
    expect(lines).toEqual(webApprovalDetails(each));
    // A value of several lines is words: none of its lines is a bare value without its label.
    for (const line of lines.filter((one) => one.value.includes("\n")))
      for (const part of line.value.split("\n"))
        expect(part.trim()).not.toMatch(/^(Yes|No|true|false|null|\d+)$/);
  }
  expect(approvalDetails(draft)).toContainEqual({
    label: "Is HTML",
    value: "No",
  });
  expect(approvalDetails(slack)).toContainEqual({
    label: "Blocks",
    value: "EMEA first",
  });
});

/*
 * FOUND ON STAGING (12 Dec 2026): a "Send draft on Gmail" card showed only the draft's id. The
 * server describes what the id names (`target.item`), and the phone shows it first, as the web does.
 */
test("an action on something named by its id shows what the server says it is, before the id", () => {
  const card = approvalCard({
    botId: "scout",
    toolRef: "composio-gmail/GMAIL_SEND_DRAFT",
    scope: "composio-gmail",
    args: { draft_id: "r-3635166802825465024" },
    target: {
      serverId: "composio-gmail",
      item: { to: "sam@example.test", subject: "Q4 numbers" },
    },
  });
  expect(card.lines.map((line) => line.value)).toEqual([
    "sam@example.test",
    "Q4 numbers",
    "r-3635166802825465024",
  ]);
  expect(card.lines.map((line) => line.label)).toEqual([
    ...webApprovalDetails({ to: "a", subject: "b" }).map((line) => line.label),
    ...webApprovalDetails({ draft_id: "x" }).map((line) => line.label),
  ]);
});

test("a card that draws the screenshots it sends never lists the Bot's handle for them", () => {
  const pictures = [
    { id: "screenshot-3fa94c1e07b2" },
    { id: "screenshot-9b1d20c4a6f8" },
  ];
  const card = approvalCard({
    botId: "scout",
    toolRef: "composio-slack/SLACK_UPLOAD_OR_CREATE_A_FILE_IN_SLACK",
    scope: "composio-slack",
    args: {
      channels: "#ops",
      file: pictures[0]?.id,
      attachments: pictures.map(({ id }) => id),
      initial_comment: `Two of the status page (${pictures[1]?.id}).`,
    },
    target: {},
    pictures,
  });
  expect(card.lines.map((line) => line.value)).toEqual([
    "#ops",
    `Two of the status page (${pictures[1]?.id}).`,
  ]);
});

/*
 * FOUND IN DOGFOODING (18 Dec 2026, OpenBot Mobile, Notifications): a Chief of Staff's share with a
 * colleague's Bot read "Chief of Staff wants to share private information on
 * handoff:1Mt7tF67ptV6GXI3SaG6ZWuKXJ8TZ4si", over "Preview", "Audience: LangGraph (TypeScript)" and
 * "Recipients: 1". The phone named it from a copy of its own and listed the server's fields. The
 * request below is that one's shape, as listApprovals sends it; the text is shortened.
 */
const LOOK_TEXT =
  'Read-only check for Travis, time zone America/Los_Angeles. Look only at what is new since 2026-12-13T13:42:10Z.\n\nA short list of new items only, or "nothing new" if none.';
const chiefOfStaffShare: ApprovalActionWords = {
  botId: "chief-of-staff",
  toolRef: "openbot/share_private_information",
  scope: "handoff:1Mt7tF67ptV6GXI3SaG6ZWuKXJ8TZ4si",
  args: {
    audience: "LangGraph (TypeScript)",
    recipients: 1,
    contentDigest: "9f2c41",
    preview: LOOK_TEXT,
  },
  target: { kind: "handoff", id: "1Mt7tF67ptV6GXI3SaG6ZWuKXJ8TZ4si" },
};

test("a share with another person's Bot reads as the web card does: who reads it and the text, never its fields or ids", () => {
  const title = approvalTitle(chiefOfStaffShare, "Chief of Staff");
  expect(title).toBe(
    `Chief of Staff wants to ${webApprovalPhrase(chiefOfStaffShare)}`,
  );
  expect(title).not.toContain("handoff");
  expect(title).not.toContain("1Mt7tF67");
  // A Bot named after a framework reads as someone's Bot, never as if it were OpenBot's engine.
  expect(title).toContain("someone else's Bot “LangGraph (TypeScript)”");
  const card = approvalCard(chiefOfStaffShare);
  // What it shares, who reads it and why: the web card's own sentence (shared/tool-name.ts `shareWords`).
  expect(card.caption).toBe(webShareWords(chiefOfStaffShare)?.caption);
  expect(card.caption).toBeTruthy();
  // The instructions for the other Bot are kept whole, shown only when asked, never as rows.
  expect(card.text).toBe(LOOK_TEXT);
  expect(card.forBot).toBe(true);
  expect(card.lines).toEqual([]);
  // The same on the Notifications screen, which draws its rows from these.
  expect(approvalCaption(chiefOfStaffShare)).toBe(card.caption);
  expect(approvalShareText(chiefOfStaffShare)).toBe(LOOK_TEXT);
  expect(isShare(chiefOfStaffShare)).toBe(true);
  // From a server that names whose Bot it is, the title names them.
  const named = {
    ...chiefOfStaffShare,
    args: {
      ...(chiefOfStaffShare.args as object),
      audience: "Sam Rivera's Bot “LangGraph (TypeScript)”",
    },
  };
  expect(approvalTitle(named, "Chief of Staff")).toBe(
    "Chief of Staff wants to share your private information with Sam Rivera's Bot “LangGraph (TypeScript)”",
  );
  // The sentence names who reads it.
  expect(approvalCaption(named)).toContain("Sam Rivera can read");
  // A post to a group is what its people will read, so it shows as it is.
  const group = {
    botId: "scout",
    toolRef: "openbot/share_private_information",
    scope: "group:g-1:members:abc",
    args: { audience: "Launch planning", recipients: 3, preview: "Hi all" },
    target: { kind: "group", id: "g-1" },
  };
  expect(approvalCard(group).forBot).toBeUndefined();
  expect(approvalCard(group).text).toBe("Hi all");
});

/*
 * THE CLASS: every approval's title on the phone is the web's, whatever it acts on, so nothing the
 * web names in words (a folder, a page's control, a hand-off, a share, an artifact) reads on the
 * phone by its ref, its key or an id.
 */
test("every kind of approval reads on the phone exactly as the web names it", () => {
  const actions: ApprovalActionWords[] = [
    chiefOfStaffShare,
    // A share to a Slack channel, by its name, and to a group.
    {
      botId: "scout",
      toolRef: "openbot/share_private_information",
      scope: "slack_channel:C0CPQKJ2HTN",
      args: { audience: "composio-slack: #design", recipients: 4 },
      target: { kind: "slack_channel", id: "C0CPQKJ2HTN" },
    },
    {
      botId: "scout",
      toolRef: "openbot/share_private_information",
      scope: "group:g-1:members:abc",
      args: { audience: "Launch planning", recipients: 3 },
      target: { kind: "group", id: "g-1" },
    },
    // A share that also hands the work over.
    {
      botId: "dana-desk",
      toolRef: "openbot/share_private_information",
      scope: "handoff:noor",
      args: { audience: "Ledger Bot", recipients: 1, handOff: "Ledger Bot" },
      target: { kind: "handoff", id: "noor" },
    },
    // A hand-off to another Bot.
    { botId: "scout", toolRef: "bot/message_bot", scope: "Pipeline Bot" },
    // A file in a folder on the person's computer, by the folder's name, never its grant's id.
    {
      botId: "scout",
      toolRef: "host/write_file",
      scope: "host-grant-15407-1794112361547002000",
      target: { relativePath: "todo.txt", displayName: "share" },
    },
    // A click in the Bot's browser, by the control it presses.
    {
      botId: "scout",
      toolRef: "computer_click",
      scope: "en.wikipedia.org",
      target: { element: { role: "link", name: "Python" } },
    },
    { botId: "scout", toolRef: "computer_run_command", scope: "workspace" },
    // Settings and an app's own tool, which the phone already named.
    organizationChange,
    {
      botId: "scout",
      toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
      scope: "composio-gmail",
      account: "dana@work.example",
    },
  ];
  for (const action of actions) {
    expect(approvalAsk(action)).toBe(webApprovalPhrase(action));
    expect(approvalAsk(action)).not.toMatch(/handoff:|host-grant-|composio-/);
  }
});

/**
 * The line under an approval's title never says the title again, on the phone as on the web (the
 * shared rule, shared/title-once.ts). FOUND IN THE END-TO-END TEST (1 Jan 2027): the stop-all card
 * read "Stop 2 jobs in this conversation" over "Stop 2 jobs in this conversation. What each finished
 * stays done". Two kinds, each with the summary the server writes for it, read by the card in a chat
 * (`approvalCard`) and the card on Tasks and in Inbox (`approvalChange` with the action it heads).
 */
test("an approval's summary never says its title again, for every kind", () => {
  const stopAll: ApprovalActionWords = {
    botId: "bot-lead",
    toolRef: "openbot-settings/stop_jobs",
    scope: "openbot-settings",
    args: { tasks: ["task-signup", "task-billing"] },
    target: {
      change: {
        summary:
          "Stop 2 jobs in this conversation. Work they already finished stays done",
        changes: [
          {
            label: "Review the signup flow",
            before: "Working",
            after: "Stopped",
          },
        ],
      },
    },
  };
  const checksSetUp: ApprovalActionWords = {
    botId: "bot-lead",
    toolRef: "openbot-settings/manage_chief_of_staff",
    scope: "openbot-settings",
    args: { action: "set_up" },
    target: {
      change: {
        summary:
          "Set up your checks across Bots: a new Bot of yours that hears from 2 of your Bots and can ask each of them what they found.",
        changes: [{ label: "How often", before: null, after: "Every hour" }],
      },
    },
  };
  const adds = new Map([
    [stopAll, "Work they already finished stays done"],
    [
      checksSetUp,
      "A new Bot of yours that hears from 2 of your Bots and can ask each of them what they found.",
    ],
  ]);
  for (const [action, added] of adds) {
    const title = approvalTitle(action, "Launch Lead");
    expect(title).toContain(approvalAsk(action));
    expect(approvalChange(action.target, action.toolRef, action)?.summary).toBe(
      added,
    );
    // With nothing saying why, the chat card's caption is the summary: never the title again.
    expect(approvalCard(action).caption).toBe(added);
  }
});
