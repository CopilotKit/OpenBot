/**
 * listBots as the server answers it, page by page, for a test that fakes `fetch` by hand and needs
 * the list to behave as it does in production: an organization with more Bots than one page.
 *
 * `answerBotsList` (bots-api.ts) hands every Bot back on one page whatever is asked, which is right
 * for a screen that never pages and wrong for one that does. This answers the way the server's
 * listBots does (api/openapi/bots.yaml, and the server's route and store):
 *
 *  - `limit` defaults to 50, and more than 100 is refused, as the spec's `Limit` says;
 *  - `hidden=true` lists only the Bots the caller hid (each Bot's `hidden`), and otherwise only the
 *    rest;
 *  - `search` keeps a Bot whose name, or (unless it is withheld) subtitle, holds the typed text,
 *    ignoring case and the spaces around it;
 *  - readBots (`POST .../bots/read`) answers the Bots named in its body, shown and hidden alike
 *    (`idReads` records each);
 *  - `orderBy=name` orders by the name lowercased, then the id, compared character by character
 *    (the server compares bytes, `COLLATE "C"`, which is the same order for the names used here);
 *    otherwise the Bots come in the order given, which stands for oldest first;
 *  - the cursor is opaque, bound to the filters that made it, and refused on any other list;
 *  - `nextCursor` is null on the last page.
 *
 * `group` is not answered: none of the screens that use this asks for a section.
 */
import type { Bot } from "@/lib/api/generated/model";
import { BOTS_PATH } from "./bots-api";

/** The Response a real `fetch` returns, read before a test registers happy-dom. */
const NativeResponse = globalThis.Response;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

function refused(detail: string): Response {
  return NativeResponse.json(
    { type: "about:blank", title: "Bad request", status: 400, detail },
    { status: 400, headers: { "content-type": "application/problem+json" } },
  );
}

const byName = (a: Bot, b: Bot) => {
  const left = a.name.toLowerCase();
  const right = b.name.toLowerCase();
  if (left !== right) return left < right ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

/**
 * The server's answer to the app's request for a page of Bots, or undefined for any other request.
 * `bots` is every Bot the caller reaches on the list asked for, hidden ones included (by `hidden`),
 * oldest first.
 */
export function answerBotsPage(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  bots: readonly Bot[],
): Response | undefined {
  const url = new URL(String(input), "http://openbot.invalid");
  const method = (init?.method ?? "GET").toUpperCase();
  if (url.pathname === `${BOTS_PATH}/read` && method === "POST")
    return answerReadBots(init, bots);
  if (url.pathname !== BOTS_PATH) return undefined;
  if (method !== "GET") return undefined;
  const query = url.searchParams;
  const limit = Number(query.get("limit") ?? DEFAULT_LIMIT);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
    return refused("limit must be a whole number from 1 to 100.");
  const hidden = query.get("hidden") === "true";
  const search = (query.get("search") ?? "").trim().toLowerCase();
  const byNameOrder = query.get("orderBy") === "name";
  // The filters a cursor is bound to, as the server binds them.
  const bound = JSON.stringify({
    hidden,
    scope: query.get("scope") ?? "caller",
    search,
    byNameOrder,
  });

  let listed = bots.filter((bot) => (bot.hidden === true) === hidden);
  if (search)
    listed = listed.filter(
      (bot) =>
        bot.name.toLowerCase().includes(search) ||
        (!bot.withheld && bot.title.toLowerCase().includes(search)),
    );
  if (byNameOrder) listed = [...listed].sort(byName);

  let start = 0;
  const cursor = query.get("cursor");
  if (cursor) {
    let read: { bound: string; after: string } | undefined;
    try {
      read = JSON.parse(atob(cursor));
    } catch {
      return refused("This cursor isn't one this list gave out.");
    }
    if (!read || read.bound !== bound)
      return refused("This cursor isn't one this list gave out.");
    const after = listed.findIndex((bot) => bot.id === read.after);
    start = after + 1;
  }
  const page = listed.slice(start, start + limit);
  const last = page.at(-1);
  const more = start + limit < listed.length && last !== undefined;
  return NativeResponse.json({
    bots: page,
    nextCursor: more ? btoa(JSON.stringify({ bound, after: last.id })) : null,
  });
}

/** Each readBots a test's screens made, as its body: the ids asked for and the scope. */
export const idReads: { ids: string[]; scope: string }[] = [];

/**
 * readBots (`POST .../bots/read`): the Bots named in the body, shown and hidden alike, in no
 * particular order; one this person can't see, or that doesn't exist, is left out. More than 100
 * ids, or none, is refused, as the spec's `BotsRead` says.
 */
function answerReadBots(
  init: RequestInit | undefined,
  bots: readonly Bot[],
): Response {
  const body = JSON.parse(String(init?.body ?? "{}")) as {
    ids?: string[];
    scope?: string;
  };
  const ids = body.ids ?? [];
  if (ids.length < 1 || ids.length > MAX_LIMIT)
    return refused("ids names from 1 to 100 Bots.");
  idReads.push({ ids: [...ids], scope: body.scope ?? "caller" });
  const wanted = new Set(ids);
  return NativeResponse.json({
    bots: bots.filter((bot) => wanted.has(bot.id)),
  });
}

/** Every listBots request a test saw, read back as its parameters. */
export function botListReads(paths: readonly string[]): URLSearchParams[] {
  return paths
    .map((path) => new URL(path, "http://openbot.invalid"))
    .filter((url) => url.pathname === BOTS_PATH)
    .map((url) => url.searchParams);
}

/**
 * A Bot as listBots answers it under Admin, with what a test left out as somebody else's private
 * Bot, withheld.
 */
export function listedBot(id: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name: "General Assistant",
    title: "",
    roleDescription: "",
    avatarSeed: id,
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    packageBotId: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    canManage: false,
    mine: false,
    withheld: true,
    assignedToMe: false,
    builtIn: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    isolationActive: false,
    isolationOffReason: null,
    ...overrides,
  };
}

/**
 * A large organization as Admin's list of every Bot holds it: each of `people` people with their own
 * copy of General Assistant (the Bot OpenBot starts every person with), a few Bots of their own with
 * other names, and Bots made for everyone. More than two pages, whatever page size a screen reads.
 */
export function largeOrganization(people = 260): Bot[] {
  const owner = (index: number) => ({
    id: `user_${index}`,
    name: `Person ${String(index).padStart(3, "0")}`,
    email: `person${index}@example.com`,
    image: null,
  });
  return [
    ...Array.from({ length: people }, (_, index) =>
      listedBot(`ga-${String(index).padStart(3, "0")}`, {
        owner: owner(index),
      }),
    ),
    ...Array.from({ length: 40 }, (_, index) =>
      listedBot(`own-${String(index).padStart(2, "0")}`, {
        name: `Assistant ${String(index).padStart(2, "0")}`,
        owner: owner(index),
      }),
    ),
    listedBot("knowledge", {
      name: "Knowledge",
      ownerless: true,
      withheld: false,
      visibility: "public",
    }),
    // Last in name order, on no first page: what a search has to find.
    listedBot("zephyr", {
      name: "Zephyr Ledger",
      title: "Reconciles the books",
      ownerless: true,
      withheld: false,
      visibility: "public",
    }),
  ];
}
