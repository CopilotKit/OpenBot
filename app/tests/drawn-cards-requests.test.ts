/**
 * A TURN THIS APP ASKS THE SERVER TO START IS TOLD THE CARDS THIS APP DRAWS.
 *
 * A run the app starts declares its cards in `forwardedProps` (lib/copilot/drawn-cards.ts). A message
 * in a group conversation and Continue go through the API instead, and the server starts the turn,
 * so it was told no card is shown and a Bot spelled out the step beside the card the app had drawn.
 * Both requests now name the same cards in `OpenBot-Cards`. Not when embedded: the page then talks to
 * an OpenBot on another origin, whose CORS may not list the header.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BOT_ADMIN_SETTINGS_TOOLS } from "@openbot/shared/bot-admin-tools";
import {
  DRAWN_CARDS_HEADER,
  DRAWN_CARDS_PROP,
} from "@openbot/shared/drawn-cards";
import { QueryClient } from "@tanstack/react-query";
import { carryOnInConversation } from "../src/lib/channels/mutations";
import { drawnCards } from "../src/lib/copilot/drawn-cards";
import {
  botAdminQueryOptions,
  type DeploymentCapabilities,
  deploymentCapabilitiesQueryOptions,
} from "../src/lib/deployment/queries";
import { configureEmbed, resetEmbedForTests } from "../src/lib/embed/config";
import { sendGroupMessageMutationOptions } from "../src/lib/groups";

const realFetch = globalThis.fetch;
let sent: { url: string; headers: Headers }[];
/** Whether the page has read that the server offers Bot Admin here (`botAdminQueryOptions`). */
let offered = false;
/** What the server said of a license of OpenBot's own (`licenceStatus`); undefined is not read yet. */
let ownLicence: boolean | undefined;

/** The page's query cache, holding the server's answers once it has given them. */
function pageQueries(): QueryClient {
  const queries = new QueryClient();
  if (offered) queries.setQueryData(botAdminQueryOptions().queryKey, true);
  if (ownLicence !== undefined)
    queries.setQueryData(deploymentCapabilitiesQueryOptions().queryKey, {
      licenceStatus: ownLicence,
    } as DeploymentCapabilities);
  return queries;
}

beforeEach(() => {
  sent = [];
  offered = false;
  ownLicence = undefined;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers) });
    return Response.json(
      { id: "m1", queued: true, started: true },
      { status: 202 },
    );
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetEmbedForTests();
});

async function sendToGroup() {
  const options = sendGroupMessageMutationOptions(pageQueries(), "group-1");
  await options.mutationFn?.(
    { id: "m1", text: "Who can connect my calendar?", agentId: null },
    // TanStack Query's own context; the send reads none of it.
    undefined as never,
  );
}

async function carryOn() {
  await carryOnInConversation(pageQueries(), {
    channelId: "conversation-1",
    botId: "bot-1",
    apps: ["Gmail"],
    toolCallIds: ["call-1"],
  });
}

test.each([
  ["a message in a group conversation", sendToGroup, "/messages"],
  ["Continue", carryOn, "/carry-on"],
])("%s names the cards this app draws", async (_, ask, path) => {
  await ask();
  const request = sent.find(({ url }) => url.includes(path));
  expect(request).toBeDefined();
  expect(
    JSON.parse(request?.headers.get(DRAWN_CARDS_HEADER) ?? "null"),
  ).toEqual(drawnCards({ botAdmin: false, licence: false, redesign: false }));
});

/**
 * Bot Admin's cards only where it is offered, as on a run (`drawn-cards.ts`): where it is off, the
 * header is main's, byte for byte (the fixture recorded from main's code); where the server said it
 * offers Bot Admin, its cards are named too.
 */
test.each([
  ["a message in a group conversation", sendToGroup, "/messages"],
  ["Continue", carryOn, "/carry-on"],
])(
  "%s names Bot Admin's cards only where Bot Admin is offered",
  async (_, ask, path) => {
    const main = JSON.parse(
      readFileSync(
        join(import.meta.dir, "fixtures", "run-properties-main.json"),
        "utf8",
      ),
    ) as Record<string, unknown>;
    await ask();
    const off = sent.find(({ url }) => url.includes(path));
    expect(off?.headers.get(DRAWN_CARDS_HEADER)).toBe(
      JSON.stringify(main[DRAWN_CARDS_PROP]),
    );
    sent = [];
    offered = true;
    await ask();
    const on = sent.find(({ url }) => url.includes(path));
    const named = JSON.parse(on?.headers.get(DRAWN_CARDS_HEADER) ?? "null") as {
      tools: string[];
    };
    for (const tool of BOT_ADMIN_SETTINGS_TOOLS)
      expect(named.tools).toContain(`openbot-settings/${tool}`);
  },
);

/** The license's two cards the same way: named only once the server has said there is one here. */
test.each([
  ["a message in a group conversation", sendToGroup, "/messages"],
  ["Continue", carryOn, "/carry-on"],
])(
  "%s names the license's cards only where OpenBot has a license of its own",
  async (_, ask, path) => {
    const main = JSON.parse(
      readFileSync(
        join(import.meta.dir, "fixtures", "run-properties-main.json"),
        "utf8",
      ),
    ) as Record<string, unknown>;
    const named = async () => {
      sent = [];
      await ask();
      return sent
        .find(({ url }) => url.includes(path))
        ?.headers.get(DRAWN_CARDS_HEADER);
    };
    for (ownLicence of [undefined, false])
      expect(await named()).toBe(JSON.stringify(main[DRAWN_CARDS_PROP]));
    ownLicence = true;
    const { tools } = JSON.parse((await named()) ?? "null") as {
      tools: string[];
    };
    expect(tools).toContain("openbot-settings/get_license");
    expect(tools).toContain("openbot-settings/ask_for_more_time");
  },
);

test("embedded on another origin, neither names them", async () => {
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "host-assertion",
  });
  await sendToGroup();
  await carryOn();
  expect(sent.length).toBeGreaterThanOrEqual(2);
  for (const request of sent)
    expect(request.headers.has(DRAWN_CARDS_HEADER)).toBe(false);
});
