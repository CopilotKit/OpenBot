import type {
  BotAccess,
  BotAccessCheck,
  BotViewerAccess,
} from "@/lib/api/generated/model";

/**
 * Bot Admin's access area as the API serves it (api/openapi/bot-admin-access.yaml and
 * bot-admin-roles.yaml): its addresses and its answers, for tests that fake `fetch`.
 */

const BOTS = "/api/v2/organizations/default/bots";

export const botAccessPath = (botId: string) => `${BOTS}/${botId}/access`;
export const botAccessGrantPath = (
  botId: string,
  type: "user" | "team",
  id: string,
) => `${BOTS}/${botId}/access/grants/${type}/${id}`;
export const botAccessCheckPath = (botId: string) =>
  `${BOTS}/${botId}/access/check`;
export const botOwnerPath = (botId: string) => `${BOTS}/${botId}/access/owner`;

/** What the server says a viewer may do, by role, as roles.ts decides it. */
export const viewerAccessOf = (
  role: "owner" | "bot_admin" | "user",
): BotViewerAccess => ({
  role,
  canEdit: role !== "user",
  canDelete: role === "owner",
  canShare: role !== "user",
  canManageAccess: role !== "user",
  canTransferOwnership: role === "owner",
  canSeeAudit: false,
});

/** A Bot's access: owned by Maya, shared with Sales as User and Ana as Bot admin. */
export function botAccessOf(
  botId: string,
  overrides: Partial<BotAccess> = {},
): BotAccess {
  return {
    botId,
    owner: {
      id: "maya",
      name: "Maya Chen",
      email: "maya@example.test",
      image: null,
    },
    grants: [
      {
        principal: { type: "team", id: "sales", name: "Sales", memberCount: 3 },
        role: "user",
        source: "team",
        grantedBy: "maya",
        grantedAt: "2026-12-01T09:00:00.000Z",
      },
      {
        principal: {
          type: "user",
          id: "ana",
          name: "Ana Ruiz",
          email: "a@example.test",
          image: null,
        },
        role: "bot_admin",
        source: "direct",
        grantedBy: "maya",
        grantedAt: "2026-12-01T09:00:00.000Z",
      },
    ],
    openToEveryone: false,
    shareConversations: false,
    shareLearning: false,
    defaultConversationLevel: "none",
    defaultLearning: { teaches: true, benefits: true },
    people: [],
    ...overrides,
  };
}

/** One person's access: through Sales as User and directly as Bot admin. */
export function botAccessCheckOf(
  userId: string,
  overrides: Partial<BotAccessCheck> = {},
): BotAccessCheck {
  return {
    userId,
    role: "bot_admin",
    sources: [
      {
        source: "team_member",
        role: "user",
        team: { id: "sales", name: "Sales" },
      },
      { source: "shared_directly", role: "bot_admin" },
    ],
    conversationLevel: "none",
    learning: { teaches: true, benefits: true },
    ...overrides,
  };
}
