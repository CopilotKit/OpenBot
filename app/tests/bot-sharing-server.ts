/**
 * Bot Admin's sharing as the server answers it (api/openapi/bot-admin-sharing.yaml), for a test that
 * fakes `fetch` by hand: one Bot's sharing, held and changed as the server changes it, its shared
 * conversations, joining one and keeping one private. Answers the way the spec says:
 *
 *  - getBotSharing (`GET .../bots/{id}/sharing`) answers the caller who may manage the Bot, and 403
 *    PERMISSION_DENIED anyone else;
 *  - updateBotSharing (`PATCH`) changes only the fields given and answers the whole sharing;
 *  - replaceBotSharingPrincipal (`PUT .../sharing/principals/{type}/{id}`) leaves out what isn't
 *    given, null for the level takes the Bot-wide one again, and answers the whole sharing;
 *  - every write needs an Idempotency-Key (400 without one), and is recorded in `writes`;
 *  - listBotSharedConversations answers one page; joinSharedConversation answers the conversation
 *    and the person's level; setConversationAudience answers 409 CONVERSATION_NOT_SHAREABLE for a
 *    conversation that can't be shared;
 *  - where Bot Admin isn't offered to the caller, every one of them answers 403 BOT_ADMIN_OFF.
 */
import type {
  BotSharedConversation,
  BotSharing,
  ConversationAudience,
} from "@/lib/api/generated/model";
import { problem } from "./conversations-api";

const NativeResponse = globalThis.Response;
const ORG = "/api/v2/organizations/default";
/** The Bots each conversation reaches the people of while shared, kept across Keep private. */
const sharersOf = new Map<
  string,
  NonNullable<ConversationAudience["sharedBy"]>
>();

export type SharingWrite = {
  method: string;
  path: string;
  body: unknown;
  idempotencyKey: string | null;
};

export type SharingServer = {
  sharing: BotSharing;
  manages: boolean;
  /** False once Bot Admin is no longer offered to the caller: 403 BOT_ADMIN_OFF to every call. */
  offered?: boolean;
  conversations: BotSharedConversation[];
  audiences: Map<string, ConversationAudience>;
  writes: SharingWrite[];
};

export function sharingOff(botId: string): BotSharing {
  return {
    botId,
    shareConversations: false,
    shareLearning: false,
    conversationAudience: "everyone",
    defaultConversationLevel: "read",
    defaultLearning: { teaches: true, benefits: true },
    principals: [],
  };
}

function headerOf(init: RequestInit | undefined, name: string): string | null {
  const headers = new Headers(init?.headers as HeadersInit | undefined);
  return headers.get(name);
}

/** The server's answer to a sharing request, or undefined for any other request. */
export function answerSharing(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  server: SharingServer,
): Response | undefined {
  const url = new URL(String(input), "http://openbot.invalid");
  const method = (init?.method ?? "GET").toUpperCase();
  const botId = server.sharing.botId;
  const sharingPath = `${ORG}/bots/${botId}/sharing`;
  const write = () => {
    const key = headerOf(init, "Idempotency-Key");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    server.writes.push({
      method,
      path: url.pathname,
      body,
      idempotencyKey: key,
    });
    return { key, body };
  };

  // Bot Admin taken away from the caller: every operation that serves only it says so.
  const servesBotAdmin =
    url.pathname.startsWith(sharingPath) ||
    url.pathname === `${ORG}/bots/${botId}/shared-conversations` ||
    /\/conversations\/[^/]+\/(join|audience)$/.test(url.pathname);
  if (servesBotAdmin && server.offered === false)
    return problem(403, "Bot Admin isn't offered to you.", "BOT_ADMIN_OFF");

  if (url.pathname === sharingPath) {
    if (!server.manages)
      return problem(
        403,
        "You can't manage this Bot's sharing.",
        "PERMISSION_DENIED",
      );
    if (method === "GET") return NativeResponse.json(server.sharing);
    if (method === "PATCH") {
      const { key, body } = write();
      if (!key) return problem(400, "An Idempotency-Key is required.");
      server.sharing = { ...server.sharing, ...(body as Partial<BotSharing>) };
      return NativeResponse.json(server.sharing);
    }
  }
  const principal = url.pathname.match(
    new RegExp(`^${sharingPath}/principals/(user|team)/([^/]+)$`),
  );
  if (principal && method === "PUT") {
    if (!server.manages)
      return problem(
        403,
        "You can't manage this Bot's sharing.",
        "PERMISSION_DENIED",
      );
    const { key, body } = write();
    if (!key) return problem(400, "An Idempotency-Key is required.");
    const change = body as {
      conversationLevel?: string | null;
      learning?: { teaches: boolean; benefits: boolean };
    };
    const [, type, id] = principal as unknown as [string, string, string];
    const others = server.sharing.principals.filter(
      (one) => !(one.principal.type === type && one.principal.id === id),
    );
    const was = server.sharing.principals.find(
      (one) => one.principal.type === type && one.principal.id === id,
    );
    server.sharing = {
      ...server.sharing,
      principals: [
        ...others,
        {
          principal: { type, id: decodeURIComponent(id) },
          name: was?.name ?? null,
          conversationLevel:
            change.conversationLevel === undefined
              ? (was?.conversationLevel ?? null)
              : change.conversationLevel,
          learning:
            change.learning ?? was?.learning ?? server.sharing.defaultLearning,
        },
      ],
    };
    return NativeResponse.json(server.sharing);
  }
  if (
    url.pathname === `${ORG}/bots/${botId}/shared-conversations` &&
    method === "GET"
  )
    return NativeResponse.json({
      conversations: server.conversations,
      nextCursor: null,
    });
  const join = url.pathname.match(
    new RegExp(`^${ORG}/conversations/([^/]+)/join$`),
  );
  if (join && method === "POST") {
    const { key } = write();
    if (!key) return problem(400, "An Idempotency-Key is required.");
    const id = decodeURIComponent(join[1] as string);
    const row = server.conversations.find((one) => one.id === id);
    if (!row) return problem(404, "Conversation not found.");
    row.joined = true;
    return NativeResponse.json({ conversationId: id, access: row.access });
  }
  const audience = url.pathname.match(
    new RegExp(`^${ORG}/conversations/([^/]+)/audience$`),
  );
  if (audience && method === "PUT") {
    const { key, body } = write();
    if (!key) return problem(400, "An Idempotency-Key is required.");
    const id = decodeURIComponent(audience[1] as string);
    const now = server.audiences.get(id);
    if (!now?.shareable)
      return problem(
        409,
        "This conversation can't be shared with its Bot's audience.",
        "CONVERSATION_NOT_SHAREABLE",
      );
    // As the real server answers: kept private, no Bot reaches anyone; shared again, its sharing Bots.
    if (now.sharedBy?.length) sharersOf.set(id, now.sharedBy);
    const keepPrivate = (body as { private: boolean }).private;
    const next = {
      ...now,
      private: keepPrivate,
      sharedBy: keepPrivate ? [] : (sharersOf.get(id) ?? []),
    };
    server.audiences.set(id, next);
    return NativeResponse.json(next);
  }
  return undefined;
}
