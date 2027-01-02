/**
 * The phone's app-access rules (src/app-access.ts) give the web app's answers, read against the web app's own functions
 * and words: a Team Bot's ask read from a refusal, an app on a Bot as the API answers it, the admins named in a
 * sentence and where a request went, the one way a shared Bot's apps are said, and the message sent when a task
 * carries on. tests/app-access-words.test.ts holds the card's sentences; this holds what they are built from.
 */
import { expect, test } from "bun:test";
import { appAccessOf as webAppAccessOf } from "../../app/src/lib/app-access/queries";
import * as restriction from "../../app/src/lib/app-access/restriction";
import { carryOnMessage as webCarryOnMessage } from "../../app/src/lib/copilot/carry-on-group";
import * as adminNames from "../../app/src/lib/organizations/admin-names";
import { readTeamBotConsent as webReadTeamBotConsent } from "../../app/src/lib/team-bots";
import type { BotApp } from "../src/api/generated/model";
import * as phone from "../src/app-access";

test("a Team Bot's ask reads the same from every refusal the server sends", () => {
  const texts = [
    '[team-bot-consent]{"botId":"bot_sales","serverId":"composio-gmail"} Sales would like to use your Gmail account to send the follow-up.',
    '[team-bot-consent]{"botId":"bot_sales","serverId":"composio-gmail"}',
    // The message names a JSON-looking thing of its own after the object.
    '[team-bot-consent]{"botId":"bot_ops","serverId":"slack"} It wants {the channel} list.',
    // Not a Team Bot's ask: another refusal, a broken object, ids that aren't text, nothing at all.
    "Gmail isn't connected yet.",
    '[team-bot-consent]{"botId":"bot_sales"',
    '[team-bot-consent]{"botId":7,"serverId":"slack"} Hi',
    '[team-bot-consent]{"botId":"bot_sales","serverId":null} Hi',
    "[team-bot-consent]not json} at all",
    ' [team-bot-consent]{"botId":"a","serverId":"b"}',
    "",
    undefined,
  ];
  for (const text of texts)
    expect(phone.readTeamBotConsent(text)).toEqual(webReadTeamBotConsent(text));
  expect(phone.readTeamBotConsent(texts[0])).toEqual({
    botId: "bot_sales",
    serverId: "composio-gmail",
    message:
      "Sales would like to use your Gmail account to send the follow-up.",
  });
});

/** An app on a Bot as listBotApps answers it. */
const app = (overrides: Partial<BotApp> = {}): BotApp => ({
  id: "composio-gmail",
  title: "Gmail",
  logo: "https://logos.composio.dev/api/gmail",
  source: "catalogue",
  account: "personal",
  connect: "consent",
  state: "not_granted",
  unavailable: null,
  accountHolder: "you",
  asksFirst: true,
  granted: false,
  ownerGrants: "any",
  givenByOwner: false,
  needsConnect: true,
  connectedAt: null,
  requestKind: "grant",
  pendingRequest: {
    id: "req_1",
    kind: "grant",
    createdAt: "2026-12-02T10:00:00.000Z",
  },
  restrictedBy: "bot_not_yours",
  ...overrides,
});

test("an app on a Bot is read into the same shape, from a current server and an older one", () => {
  const older = app();
  delete (older as Partial<BotApp>).restrictedBy;
  delete (older as Partial<BotApp>).cannotConnect;
  delete (older as Partial<BotApp>).teammatesUse;
  const apps: BotApp[] = [
    app(),
    app({ restrictedBy: null, teammatesUse: "own", cannotConnect: null }),
    app({
      state: "ready",
      accountHolder: "owner",
      connectedAt: "2026-12-01T10:00:00.000Z",
      pendingRequest: null,
      requestKind: null,
      teammatesUse: "owner",
    }),
    app({
      state: "disabled",
      unavailable: "directory_unavailable",
      cannotConnect: "Slack isn't available on this OpenBot yet.",
      source: "directory",
    }),
    older,
  ];
  for (const one of apps) {
    expect(phone.appAccessOf(one)).toEqual(webAppAccessOf(one));
    // Left out where the server left it out, never read as null.
    expect("restrictedBy" in phone.appAccessOf(one)).toBe(
      "restrictedBy" in webAppAccessOf(one),
    );
  }
});

test("the admins are named, and where a request went is said, as the web app says them", () => {
  const people = [
    { name: "Priya Raman", email: "priya@northwind.test" },
    { name: null, email: "ines@northwind.test" },
    { name: "  Morgan Reyes ", email: " morgan@northwind.test " },
    { name: "Lin Chen", email: "" },
    { name: "", email: "ada@northwind.test" },
  ];
  const lists = [
    [],
    people.slice(0, 1),
    people.slice(0, 2),
    people.slice(0, 3),
    people,
    [{ name: null, email: "  " }],
  ];
  const sentences = [
    "This Bot hasn't been given Gmail. Only an admin can give it.",
    "Only an admin can give it",
    "Gmail isn't turned on yet. Only an admin can turn it on. ",
  ];
  for (const admins of lists) {
    expect(phone.sentTo(admins)).toBe(adminNames.sentTo(admins));
    for (const sentence of sentences)
      expect(phone.withAdmins(sentence, admins)).toBe(
        adminNames.withAdmins(sentence, admins),
      );
  }
  expect(phone.withAdmins(sentences[1] as string, people)).toBe(
    "Only an admin can give it: Priya Raman (priya@northwind.test), ines@northwind.test, Morgan Reyes (morgan@northwind.test) and 2 more.",
  );
});

test("a shared Bot's apps are said in the web app's words", () => {
  expect(phone.SHARED_BOT_APPS).toBe(restriction.SHARED_BOT_APPS);
  expect(phone.YOUR_OWN_BOT_INSTEAD).toBe(restriction.YOUR_OWN_BOT_INSTEAD);
});

test("what is sent when a task carries on names the apps as the web app does", () => {
  for (const apps of [
    [],
    ["Gmail"],
    ["Gmail", "Slack"],
    ["Gmail", "Slack", "Google Calendar"],
  ])
    expect(phone.carryOnMessage(...apps)).toBe(webCarryOnMessage(...apps));
});
