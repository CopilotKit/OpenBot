/**
 * An app a Bot couldn't use is drawn in the conversation as its card, with the one press that fixes it, as the web
 * app's transcript draws it (src/app-access.ts). Reported in dogfooding: the Bot's reply pointed at a card the phone
 * folded into "Used a tool".
 */
import { expect, test } from "bun:test";
import type { BotApp } from "../src/api/generated/model";
import {
  appAccessOf,
  appAccessSentence,
  appPromptOf,
  asRefused,
  cardPress,
  cardSentence,
  carryOnMessage,
  refusedSentence,
} from "../src/app-access";
import { asMessages, type LiveRuns, reduce } from "../src/live-run";
import type { LiveEvent } from "../src/live-thread";

const gmail = (fields: Record<string, unknown> = {}) =>
  `[connect-app]${JSON.stringify({ serverId: "composio-gmail", title: "Gmail", agentId: "b1", ...fields })} Tell the person to connect Gmail. Do not browse to its website.`;

const app = (fields: Partial<BotApp>): BotApp => ({
  id: "composio-gmail",
  title: "Gmail",
  logo: null,
  source: "catalogue",
  account: "personal",
  connect: "consent",
  state: "ready",
  unavailable: null,
  accountHolder: "you",
  asksFirst: false,
  granted: true,
  ownerGrants: "any",
  givenByOwner: false,
  needsConnect: false,
  connectedAt: null,
  requestKind: null,
  pendingRequest: null,
  restrictedBy: null,
  ...fields,
});

const access = (fields: Partial<BotApp>) => appAccessOf(app(fields));
const person = {
  actions: undefined,
  admin: false,
  personal: false,
  open: null,
  ownerless: false,
  bot: "Chief of Staff",
};
const team = {
  bot: "Chief of Staff",
  edition: "team" as const,
  admin: false,
  admins: [],
  open: null,
  ownerless: false,
};
const prompted = (fields: Record<string, unknown>) => {
  const read = appPromptOf(gmail(fields));
  if (read?.kind !== "access") throw new Error("no prompt");
  return read.prompt;
};

test("show_app_access's answer, read back with no name, is Gmail's card", () => {
  expect(appPromptOf(gmail({ reason: "access", blocked: true }))).toMatchObject(
    {
      kind: "access",
      prompt: {
        serverId: "composio-gmail",
        title: "Gmail",
        agentId: "b1",
        reason: "access",
        blocked: true,
      },
    },
  );
});

test("an answer the run carried as JSON is read the same", () => {
  expect(appPromptOf(JSON.stringify(gmail()))?.kind).toBe("access");
});

test("a refusal names the app it needed, whatever the tool was", () => {
  expect(
    appPromptOf(
      `Refused. ${gmail({ reason: "reconnect" })}`,
      "mcp__composio-gmail__GMAIL_SEND_EMAIL",
    ),
  ).toMatchObject({ kind: "access", prompt: { reason: "reconnect" } });
});

test("another tool's ordinary answer is never taken for a card", () => {
  expect(appPromptOf(gmail(), "mcp__github__get_issue")).toBeNull();
  expect(appPromptOf("Searched the web")).toBeNull();
  expect(appPromptOf("")).toBeNull();
  expect(appPromptOf("[connect-app]{not json")).toBeNull();
});

test("one more account at an app is its own card", () => {
  const answer = `[connect-another-account]${JSON.stringify({ serverId: "composio-gmail", title: "Gmail", held: 1 })} Connect another.`;
  expect(appPromptOf(answer, "show_app_access")).toMatchObject({
    kind: "another",
    prompt: { serverId: "composio-gmail", title: "Gmail", held: 1 },
  });
});

test("the press is the web app's for each state", () => {
  expect(cardPress(access({ state: "not_connected" }), person)).toEqual({
    kind: "connect",
    label: "Connect",
    keyForm: false,
  });
  expect(
    cardPress(access({ state: "reconnect", connect: "key" }), person),
  ).toEqual({ kind: "connect", label: "Reconnect", keyForm: true });
  expect(
    cardPress(access({ state: "reconnect", accountHolder: "owner" }), person),
  ).toBeNull();
  expect(cardPress(access({ state: "owner_grantable" }), person)).toEqual({
    kind: "allow",
    label: "Allow",
  });
  expect(
    cardPress(access({ state: "owner_grantable", needsConnect: true }), person),
  ).toEqual({ kind: "allow", label: "Connect and allow" });
  const notGiven = access({
    state: "not_granted",
    requestKind: "grant",
    restrictedBy: "app_admins_only",
  });
  expect(cardPress(notGiven, { ...person, admin: true })).toEqual({
    kind: "give",
    label: "Give it to Chief of Staff",
  });
  expect(cardPress(notGiven, person)).toEqual({
    kind: "request",
    addsOwn: false,
  });
  expect(
    cardPress(
      access({ state: "disabled", unavailable: "absent", restrictedBy: null }),
      person,
    ),
  ).toEqual({ kind: "give", label: "Connect and give it to Chief of Staff" });
  expect(
    cardPress(access({ state: "disabled", unavailable: "token_missing" }), {
      ...person,
      admin: true,
    }),
  ).toEqual({ kind: "elsewhere", label: "Set it up" });
  expect(
    cardPress(access({ state: "shared_not_approved" }), person),
  ).toBeNull();
  expect(cardPress(access({}), person)).toBeNull();
});

test("an app nobody can connect here offers no press to anybody, and says why", () => {
  const said =
    "DocuSign only allows sign-ins through apps registered with DocuSign. That's DocuSign's rule, not OpenBot's. To use DocuSign here, OpenBot has to be registered with DocuSign first.";
  const docusign = access({
    id: "composio-docusign",
    title: "DocuSign",
    state: "disabled",
    unavailable: "absent",
    cannotConnect: said,
    requestKind: null,
    restrictedBy: null,
  });
  for (const who of [
    person,
    { ...person, admin: true },
    { ...person, personal: true },
    { ...person, open: { owner: true } },
  ])
    expect(cardPress(docusign, who)).toBeNull();
  expect(appAccessSentence(docusign, "E-Signature Bot")).toBe(said);
  expect(appAccessSentence(docusign, "E-Signature Bot", "team", true)).toBe(
    said,
  );
});

test("on somebody else's Bot, connecting their own account sits beside the request", () => {
  expect(
    cardPress(
      access({
        state: "not_granted",
        requestKind: "grant",
        restrictedBy: "bot_not_yours",
      }),
      person,
    ),
  ).toEqual({ kind: "request", addsOwn: true });
});

test("ready since the Bot asked, the card says so, and says less once it carries the task on", () => {
  const refused = prompted({ reason: "connect" });
  const seen = { sawBlocked: false, carrying: false };
  expect(cardSentence(access({}), refused, team, seen)).toBe(
    "Gmail is ready now. Ask again and the Bot can use it.",
  );
  expect(
    cardSentence(access({}), refused, team, { ...seen, carrying: true }),
  ).toBe("Gmail is ready now.");
  expect(
    cardSentence(
      access({}),
      prompted({ reason: "access", blocked: false }),
      team,
      seen,
    ),
  ).toBe("Ready to use.");
});

test("an account the vendor lost reads as the refusal says until it is connected again", () => {
  const refused = prompted({
    reason: "reconnect",
    at: "2026-12-02T10:00:00.000Z",
  });
  const before = asRefused(
    access({ connectedAt: "2026-12-01T10:00:00.000Z" }),
    refused,
  );
  expect(before.state).toBe("reconnect");
  const after = asRefused(
    access({ connectedAt: "2026-12-02T11:00:00.000Z" }),
    refused,
  );
  expect(after.state).toBe("ready");
});

test("actions the Bot wasn't given are said in its own words", () => {
  const tools = prompted({
    reason: "tools",
    actions: ["composio-gmail/GMAIL_SEND_EMAIL"],
    need: "Send an email",
  });
  expect(
    refusedSentence(access({ state: "owner_grantable" }), tools, team),
  ).toBe("Chief of Staff can't send an email yet.");
});

test("the task carries on in the web app's words", () => {
  expect(carryOnMessage("Notion")).toBe(
    "Notion is ready now. Please carry on.",
  );
  expect(carryOnMessage("Notion", "Slack", "Granola")).toBe(
    "Notion, Slack and Granola are ready now. Please carry on.",
  );
});

const play = (events: LiveEvent[], from: LiveRuns = []) =>
  events.reduce(reduce, from);

test("live, show_app_access's step carries its answer, so the card is drawn while the run goes on", () => {
  const runs = play([
    { type: "RUN_STARTED", runId: "r1" },
    {
      type: "TOOL_CALL_START",
      toolCallId: "s1",
      toolCallName: "show_app_access",
      parentMessageId: "m1",
    },
    { type: "TOOL_CALL_END", toolCallId: "s1" },
    {
      type: "TOOL_CALL_RESULT",
      toolCallId: "s1",
      content: gmail({ reason: "access", blocked: true }),
    },
    {
      type: "TOOL_CALL_START",
      toolCallId: "s2",
      toolCallName: "mcp__github__get_issue",
      parentMessageId: "m1",
    },
    { type: "TOOL_CALL_RESULT", toolCallId: "s2", content: gmail() },
  ]);
  const steps = asMessages(runs, []).filter(
    (message) => message.role === "tool",
  );
  const card = steps.find((message) => message.id === "step:s1");
  expect(appPromptOf(card?.text)?.kind).toBe("access");
  // Another tool's answer is that tool's, and its step is a line.
  const line = steps.find((message) => message.id === "step:s2");
  expect(appPromptOf(line?.text)).toBeNull();
});
