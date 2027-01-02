import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  botFound,
  kindsShown,
  SEARCH_KINDS,
  searchResults,
} from "./search-covers";

// It reads the app's and the phone's source trees.
setDefaultTimeout(15_000);

/**
 * WHAT A SEARCH COVERS, AND EVERY SEARCH KEEPS IT: the one rule (./search-covers.ts) against a search's real answers,
 * and every screen that reads the server's conversation search held to it. The phone's Subthreads search dropped a
 * Bot's main chat by running its list's own rule ("a main chat is never a subthread") over a search's answer, and the
 * web app's phone-width Bots list had no search at all, while each list filtered its search its own way.
 */

const root = join(import.meta.dir, "..");

// A search for "sales", as the server and the Bots list answer it: the Bot, its main chat, a subthread with it, and
// another Bot's main chat whose last message holds the word.
const SALES = { id: "agent_sales", name: "Sales" };
const GROWTH = { id: "agent_growth", name: "Growth Analyst" };
const conversations = [
  { id: "main-sales", main: true, botIds: ["agent_sales"] },
  { id: "thread-pipeline", botIds: ["agent_sales"] },
  { id: "main-growth", main: true, botIds: ["agent_growth"] },
];
const botIdsOf = (conversation: { botIds: readonly string[] }) =>
  conversation.botIds;

test("a search shows every kind it found: a Bot by name, a main chat and a subthread", () => {
  const shown = searchResults({
    bots: [SALES, GROWTH].filter((bot) => botFound(bot, "sales")),
    conversations,
    botIdsOf,
  });
  expect(shown.bots.map((bot) => bot.id)).toEqual(["agent_sales"]);
  // Sales' main chat opens from its row above; Growth Analyst's is found by its words and listed.
  expect(shown.conversations.map((conversation) => conversation.id)).toEqual([
    "thread-pipeline",
    "main-growth",
  ]);
  expect([...kindsShown(shown)].sort()).toEqual([...SEARCH_KINDS].sort());
});

test("with no Bot found, every main chat the server found is listed", () => {
  const shown = searchResults({ bots: [], conversations, botIdsOf });
  expect(shown.conversations).toHaveLength(3);
  expect(kindsShown(shown).has("main")).toBe(true);
});

test("a Bot is found by its name in any case and language, and nothing typed finds none", () => {
  expect(botFound({ name: "Growth Analyst" }, "  ANALYST ")).toBe(true);
  expect(botFound({ name: "Équipe Ventes" }, "équipe")).toBe(true);
  expect(botFound({ name: "Sales" }, "")).toBe(false);
  expect(botFound({ name: "Sales" }, "legal")).toBe(false);
});

/**
 * Every screen that reads the server's conversation search, in the web app and on the phone. Each reads this rule,
 * or is a screen of the design before this one, which lists the server's answer whole (with why). A new search
 * screen that filters the answer its own way fails here until it reads the rule.
 */
const READS_SEARCH =
  /useBotsConversationSearch\(|conversationSearchQueryOptions\(|channelSearchInfiniteQueryOptions\(|queries\.conversationSearch\(/;

const SURFACES: Record<string, RegExp> = {
  // The new design's search menu, at every width.
  "app/src/components/navigation/search-menu.tsx":
    /from "@openbot\/shared\/search-covers"[\s\S]*searchResults\(/,
  // Explore Bots, the web app's /bots: its list at a computer and the phone's Bots list at a phone's width.
  "app/src/components/bot-settings/explore-bots.tsx":
    /from "@openbot\/shared\/search-covers"[\s\S]*searchResults\(/,
  // The phone's Subthreads tab and Bots tab, through the phone's one reading of the rule.
  "mobile/src/subthreads/list.tsx":
    /from "\.\.\/search-found"[\s\S]*foundLines\(/,
  "mobile/src/personal-order/bots-screen.tsx":
    /from "\.\.\/search-found"[\s\S]*foundLines\(/,
};

/** Screens of the design before this one, whose search lists the server's answer whole, and the places that define the reads. */
const BEFORE_THE_DESIGN: Record<string, string> = {
  "app/src/components/bots/bot-roster.tsx":
    "today's Bots page: the Bots, then every conversation found",
  "app/src/components/app-sidebar/bots-panel.tsx":
    "today's sidebar Bots panel: the Bots, then every conversation found",
  "app/src/components/app-sidebar/conversations-panel.tsx":
    "today's sidebar Conversations: every conversation found",
  "app/src/components/navigation/command-menu.tsx":
    "today's command menu: every conversation found",
  "mobile/app/(tabs)/(conversations)/index.tsx":
    "today's Chats tab: every conversation found; the new design's is SubthreadList",
  "app/src/lib/bots/conversation-search.ts": "defines the read",
  "app/src/lib/search/queries.ts": "defines the read",
  "app/src/lib/channels/queries.ts": "defines the read",
};

function sources(folder: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, folder))) {
    const path = join(root, folder, name);
    if (statSync(path).isDirectory()) {
      if (name === "generated" || name === "node_modules") continue;
      out.push(...sources(relative(root, path)));
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
      out.push(relative(root, path));
  }
  return out;
}

test("every screen that searches conversations reads the one rule of what a search covers", () => {
  const readers = ["app/src", "mobile/src", "mobile/app"]
    .flatMap(sources)
    .filter((file) =>
      READS_SEARCH.test(readFileSync(join(root, file), "utf8")),
    );
  const unruled = readers.filter(
    (file) => !(file in SURFACES) && !(file in BEFORE_THE_DESIGN),
  );
  expect(unruled).toEqual([]);
  for (const [file, reads] of Object.entries(SURFACES))
    expect({
      file,
      reads: reads.test(readFileSync(join(root, file), "utf8")),
    }).toEqual({
      file,
      reads: true,
    });
});
