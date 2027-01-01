/**
 * Whether a conversation can be moved to another Bot from this app: Move to… in its menu, This
 * conversation beside it, and the Bot switcher in its message box all ask this one rule. It lives in
 * shared/conversation-actions.ts, so OpenBot Mobile's subthread menus offer Move to… exactly where
 * this app does.
 */
export { mayMoveConversation } from "@openbot/shared/conversation-actions";
