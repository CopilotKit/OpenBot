import type { Bot } from "@/lib/api/generated/model";

/** The same Bot for the profile, the pause control and a read by id. */
export const EXPENSES: Bot = {
  id: "expenses",
  name: "Expense Review",
  title: "",
  roleDescription: "Reviews expense reports before they are paid.",
  avatarSeed: "Expense Review",
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: false,
  mine: true,
  assignedToMe: false,
  lastConversationAt: null,
  builtIn: true,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  isolationActive: false,
  isolationOffReason: null,
};
