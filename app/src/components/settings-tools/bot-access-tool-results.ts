import { type BotRef, botRefOf } from "./bot-tool-results";

/**
 * What `manage_bot_access` answers with (Bot Admin), read tolerantly: a field this app doesn't know
 * is ignored, and an answer that isn't one of these is not drawn as one. Everything the card draws is
 * in the answer, so it is the same live and after a reload, and asks the server nothing more.
 */

export const BOT_ACCESS_ACTIONS = [
  "read",
  "check",
  "grant",
  "remove",
  "transfer",
] as const;
export type BotAccessAction = (typeof BOT_ACCESS_ACTIONS)[number];

export type BotAccessRow = {
  type: "user" | "team";
  id: string;
  name: string;
  role: "user" | "bot_admin";
};

/** One it is published or assigned to by name, who uses it as a User. */
export type BotPublishedRow = {
  type: "user" | "team" | "group";
  id: string;
  name: string;
};

export type BotAccessSourceRow = {
  source: string;
  role: string;
  team: { id: string; name: string } | null;
};

export type BotAccessCheckResult = {
  userId: string;
  name: string;
  role: string | null;
  sources: BotAccessSourceRow[];
};

export type BotAccessResult = {
  action: BotAccessAction;
  bot: BotRef;
  owner: { id: string; name: string } | null;
  sharedWith: BotAccessRow[];
  openToEveryone: boolean;
  /** Empty from a server that doesn't name them yet. */
  publishedTo: BotPublishedRow[];
  check: BotAccessCheckResult | null;
  screen: { label: string; path: string };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export const botAccessActionOf = (
  value: unknown,
): BotAccessAction | undefined =>
  BOT_ACCESS_ACTIONS.find((action) => action === value);

function namedOf(value: unknown): { id: string; name: string } | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  const name = text(value.name);
  return id && name !== undefined ? { id, name } : null;
}

function rowsOf(value: unknown): BotAccessRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row): BotAccessRow[] => {
    const named = namedOf(row);
    if (!named || !isRecord(row)) return [];
    return [
      {
        ...named,
        type: row.type === "team" ? "team" : "user",
        role: row.role === "bot_admin" ? "bot_admin" : "user",
      },
    ];
  });
}

const UNNAMED = { user: "Someone", team: "A team", group: "A group" } as const;

function publishedOf(value: unknown): BotPublishedRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row): BotPublishedRow[] => {
    if (!isRecord(row)) return [];
    const id = text(row.id);
    if (!id) return [];
    const type =
      row.type === "team" ? "team" : row.type === "group" ? "group" : "user";
    const name = text(row.name);
    return [
      {
        type,
        id,
        name: name
          ? type === "group"
            ? `Group ${name}`
            : name
          : UNNAMED[type],
      },
    ];
  });
}

function checkOf(value: unknown): BotAccessCheckResult | null {
  if (!isRecord(value)) return null;
  const userId = text(value.userId);
  if (!userId) return null;
  const sources = Array.isArray(value.sources)
    ? value.sources.flatMap((one): BotAccessSourceRow[] =>
        isRecord(one) && typeof one.source === "string"
          ? [
              {
                source: one.source,
                role: text(one.role) ?? "user",
                team: namedOf(one.team),
              },
            ]
          : [],
      )
    : [];
  return {
    userId,
    name: text(value.name) ?? "This person",
    role: text(value.role) ?? null,
    sources,
  };
}

function screenOf(value: unknown, botId: string) {
  if (isRecord(value)) {
    const label = text(value.label);
    const path = text(value.path);
    if (label && path?.startsWith("/")) return { label, path };
  }
  return { label: "Sharing", path: `/bots/${botId}/sharing` };
}

export function botAccessResultOf(value: unknown): BotAccessResult | undefined {
  if (!isRecord(value)) return undefined;
  const action = botAccessActionOf(value.action);
  const bot = botRefOf(value.bot);
  if (!action || !bot) return undefined;
  return {
    action,
    bot,
    owner: namedOf(value.owner),
    sharedWith: rowsOf(value.sharedWith),
    openToEveryone: value.openToEveryone === true,
    publishedTo: publishedOf(value.publishedTo),
    check: checkOf(value.check),
    screen: screenOf(value.screen, bot.id),
  };
}
