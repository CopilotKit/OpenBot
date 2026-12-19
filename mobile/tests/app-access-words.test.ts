/**
 * The phone's app-access card says exactly what the web app's says (src/app-access.ts): the same sentence for every
 * state of an app on a Bot, to every person, and the same choice of whether to name the admins. Read against the web
 * app's own functions, so a change to either side's words fails here until the other says the same.
 */
import { expect, test } from "bun:test";
import * as notice from "../../app/src/components/bot-profile/own-accounts-notice";
import * as web from "../../app/src/components/plugins/app-access-action";
import type { AppAccess } from "../src/app-access";
import * as phone from "../src/app-access";

/** The web app's AppAccess: the same shape, typed from its own client. */
type WebAccess = Parameters<typeof web.appAccessSentence>[0];

const STATES: AppAccess["state"][] = [
  "ready",
  "not_connected",
  "reconnect",
  "shared_not_connected",
  "shared_not_approved",
  "disabled",
  "not_granted",
  "owner_grantable",
];
const RESTRICTIONS = [
  undefined,
  null,
  "bot_ownerless",
  "bot_not_yours",
  "owner_apps_off",
  "app_admins_only",
  "apps_locked_down",
  "admin_setup",
] as const;

function* apps(): Generator<AppAccess> {
  for (const state of STATES)
    for (const restrictedBy of RESTRICTIONS)
      for (const accountHolder of ["you", "owner", null] as const)
        for (const unavailable of [
          null,
          "absent",
          "directory_unavailable",
          "token_missing",
        ] as const)
          for (const asked of [false, true])
            for (const ownerGrants of ["any", "admin"] as const)
              for (const needsConnect of [false, true])
                for (const connectedAt of [null, "2026-12-01T10:00:00.000Z"])
                  yield {
                    key: "composio-gmail",
                    displayName: "Gmail",
                    logo: null,
                    source: "catalogue",
                    account: accountHolder === null ? "shared" : "personal",
                    connect: "consent",
                    state,
                    unavailable,
                    accountHolder,
                    asksFirst: needsConnect,
                    granted: false,
                    ownerGrants,
                    givenByOwner: false,
                    needsConnect,
                    connectedAt,
                    requestKind: asked ? "grant" : null,
                    request: asked
                      ? {
                          id: "q1",
                          kind: "grant",
                          createdAt: "2026-12-02T10:00:00.000Z",
                        }
                      : null,
                    ...(restrictedBy !== undefined ? { restrictedBy } : {}),
                  };
}

const ADMINS = [
  { name: "Priya Raman", email: "priya@northwind.test" },
  { name: null, email: "ines@northwind.test" },
];
const SETTINGS = [
  {
    bot: "Chief of Staff",
    edition: "team",
    admin: false,
    admins: [],
    open: null,
    ownerless: false,
  },
  {
    bot: "Chief of Staff",
    edition: "team",
    admin: false,
    admins: ADMINS,
    open: null,
    ownerless: true,
  },
  {
    bot: undefined,
    edition: "team",
    admin: false,
    admins: ADMINS,
    open: { owner: true },
    ownerless: false,
  },
  {
    bot: "Chief of Staff",
    edition: "team",
    admin: false,
    admins: [],
    open: { owner: false },
    ownerless: false,
  },
  {
    bot: "Chief of Staff",
    edition: "team",
    admin: false,
    admins: ADMINS,
    open: { owner: false },
    ownerless: true,
  },
  {
    bot: "Chief of Staff",
    edition: "team",
    admin: true,
    admins: [],
    open: null,
    ownerless: false,
  },
  {
    bot: undefined,
    edition: "personal",
    admin: false,
    admins: [],
    open: { owner: true },
    ownerless: false,
  },
] as const;

test("every state reads on the phone as it reads on the web, to every person", () => {
  const differ: unknown[] = [];
  let read = 0;
  for (const access of apps())
    for (const setting of SETTINGS) {
      const args = [
        access,
        setting.bot,
        setting.edition,
        setting.admin,
        setting.admins,
        setting.open,
        setting.ownerless,
      ] as const;
      const said = phone.appAccessSentence(...args);
      const expected = web.appAccessSentence(
        ...(args as unknown as Parameters<typeof web.appAccessSentence>),
      );
      read += 1;
      if (said !== expected && differ.length < 5)
        differ.push({ access, setting, said, expected });
      const names = phone.namesAnAdmin(
        access,
        setting.edition,
        setting.admin,
        setting.open,
        setting.ownerless,
      );
      const webNames = web.namesAnAdmin(
        access as unknown as WebAccess,
        setting.edition,
        setting.admin,
        setting.open,
        setting.ownerless,
      );
      if (names !== webNames && differ.length < 5)
        differ.push({ access, setting, names, webNames });
    }
  expect(read).toBeGreaterThan(10_000);
  expect(differ).toEqual([]);
});

test("the Sharing screen says which apps people use on their own accounts, as the web app says it", () => {
  const gmail = { displayName: "Gmail" };
  const drive = { displayName: "Google Drive" };
  const calendar = { displayName: "Google Calendar" };
  const lists = [
    [],
    [{ ...gmail }],
    [{ ...gmail, teammatesUse: null }],
    [{ ...gmail, teammatesUse: "owner" }],
    [{ ...gmail, teammatesUse: "own" }],
    [
      { ...gmail, teammatesUse: "own" },
      { ...drive, teammatesUse: "own" },
      { ...calendar, teammatesUse: "own" },
    ],
    [
      { ...gmail, teammatesUse: "own" },
      { ...drive, teammatesUse: null },
      { ...calendar, teammatesUse: "something-new" },
    ],
  ];
  for (const apps of lists)
    expect(phone.ownAccountsWords(apps)).toBe(notice.ownAccountsWords(apps));
  // Said only for an app on each person's own account, never where the server doesn't say.
  expect(phone.ownAccountsWords(lists[1] ?? [])).toBeNull();
  expect(phone.ownAccountsWords(lists[3] ?? [])).toBeNull();
  expect(phone.ownAccountsWords(lists[4] ?? [])).not.toBeNull();
});

test("somebody else's Bot reads as the web app says it", () => {
  for (const access of apps()) {
    if (access.state !== "not_granted" && access.state !== "disabled") continue;
    expect(phone.notYoursToGive(access, "Chief of Staff")).toBe(
      web.notYoursToGive(access as unknown as WebAccess, "Chief of Staff"),
    );
    expect(phone.notYoursToGive(access, undefined, ADMINS)).toBe(
      web.notYoursToGive(access as unknown as WebAccess, undefined, ADMINS),
    );
  }
});
