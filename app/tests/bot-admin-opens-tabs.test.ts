/**
 * Where a Bot's own pages open, with Bot Admin. Only where the server offers Bot Admin to the
 * organization in use, and only for whoever sets the Bot up (the server's `canManage`), a link to
 * one of the Bot's pages opens the matching tab of the Bot in Bot Admin. Everybody else, and every
 * organization outside the test group, keeps today's page: no redirect. So does a Bot that can't
 * be read, and somebody else's private Bot an admin only sees listed (`withheld`).
 *
 * Bot Admin's own entry in the sidebar follows the same answer.
 *
 * The reads leave through the app's real transport and reach a real HTTP server on this computer,
 * which answers getDeployment and getBot as a server would.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { isRedirect } from "@tanstack/react-router";
import {
  ADMIN_SECTIONS,
  withBotAdministration,
} from "@/components/admin/admin-sections";
import { type BotAdminTabPath, openInBotAdmin } from "@/lib/bot-admin/redirect";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

let openbot: ReturnType<typeof Bun.serve>;
const NativeResponse = globalThis.Response;

/** What each organization's getDeployment says about Bot Admin. */
const OFFERED: Record<string, boolean | undefined> = {
  "in-test-group": true,
  "not-in-test-group": false,
  "older-server": undefined,
};

/** The Bots getBot answers, by id: whether the caller sets each up, and whether it is withheld. */
const BOTS: Record<string, { canManage: boolean; withheld?: boolean }> = {
  mine: { canManage: true },
  "shared-with-me": { canManage: false },
  "someone-elses-private": { canManage: false, withheld: true },
};

function bot(id: string, given: { canManage: boolean; withheld?: boolean }) {
  return {
    id,
    name: id,
    title: "",
    roleDescription: "",
    avatarSeed: id,
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    canManage: given.canManage,
    mine: given.canManage,
    ...(given.withheld ? { withheld: true } : {}),
    assignedToMe: false,
    builtIn: false,
    runsOnOpenBotModel: true,
    keyFromOpenBot: false,
    isolationActive: false,
    isolationOffReason: null,
  };
}

beforeAll(() => {
  openbot = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      const deployment = path.match(
        /^\/api\/v2\/organizations\/([^/]+)\/deployment$/,
      );
      if (deployment) {
        const botAdmin = OFFERED[deployment[1] ?? ""];
        return NativeResponse.json({
          edition: "team",
          api: ["v2"],
          ...(botAdmin === undefined ? {} : { botAdmin }),
        });
      }
      const read = path.match(
        /^\/api\/v2\/organizations\/[^/]+\/bots\/([^/]+)$/,
      );
      const given = read ? BOTS[read[1] ?? ""] : undefined;
      if (read && given)
        return NativeResponse.json({ bot: bot(read[1] ?? "", given) });
      return NativeResponse.json(
        {
          type: "about:blank",
          title: "Not Found",
          status: 404,
          code: "BOT_NOT_FOUND",
          detail: "This Bot doesn't exist.",
        },
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      );
    },
  });
  GlobalRegistrator.register({ url: `http://127.0.0.1:${openbot.port}/` });
  globalThis.fetch = pageFetch();
});
afterAll(async () => {
  setCurrentOrganization(undefined);
  globalThis.fetch = nativeFetch;
  await settleReactWork();
  await GlobalRegistrator.unregister();
  openbot.stop(true);
});

/** Where a Bot page sends this person: the Bot Admin address it redirects to, or null to stay. */
async function opens(
  organization: string,
  botId: string,
  to: BotAdminTabPath,
): Promise<{ to: unknown; params: unknown } | null> {
  setCurrentOrganization(organization);
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  try {
    await openInBotAdmin(queries, botId, to);
    return null;
  } catch (thrown) {
    if (!isRedirect(thrown)) throw thrown;
    return { to: thrown.options.to, params: thrown.options.params };
  }
}

test("a Bot's own pages open its Bot Admin tab only in the test group, and only for whoever sets it up", async () => {
  // In the test group, for the Bot's owner or an admin: each old page opens its tab.
  for (const to of [
    "/bot-admin/$botId",
    "/bot-admin/$botId/skills",
    "/bot-admin/$botId/routines",
    "/bot-admin/$botId/connectors",
    "/bot-admin/$botId/sharing",
    "/bot-admin/$botId/activity",
  ] as const)
    expect(await opens("in-test-group", "mine", to)).toEqual({
      to,
      params: { botId: "mine" },
    });

  // Somebody it is only shared with, and an admin's view of a private Bot, keep the Bot's page.
  expect(
    await opens("in-test-group", "shared-with-me", "/bot-admin/$botId"),
  ).toBeNull();
  expect(
    await opens("in-test-group", "someone-elses-private", "/bot-admin/$botId"),
  ).toBeNull();
  // A Bot that can't be read stays where it is, to say so there.
  expect(
    await opens("in-test-group", "deleted", "/bot-admin/$botId"),
  ).toBeNull();

  // Outside the test group, and on a server that says nothing, nothing changes for anybody.
  expect(
    await opens("not-in-test-group", "mine", "/bot-admin/$botId"),
  ).toBeNull();
  expect(await opens("older-server", "mine", "/bot-admin/$botId")).toBeNull();
});

test("Bots heads Admin settings only in the Bot admin test group", () => {
  const sections = (offered: boolean) =>
    withBotAdministration(ADMIN_SECTIONS, offered);
  const organization = (offered: boolean) =>
    sections(offered)
      .find((section) => section.title === "Organization")
      ?.items.map((item) => item.linkOptions.to) ?? [];
  expect(sections(false).map((section) => section.title)).not.toContain(
    "Bots",
  );
  expect(sections(true)[0]?.items.map((item) => item.linkOptions.to)).toEqual([
    "/bot-admin",
  ]);
  for (const offered of [false, true])
    expect(organization(offered).slice(0, 3)).toEqual([
      "/admin/people",
      "/admin/teams",
      "/admin/permissions",
    ]);
});
