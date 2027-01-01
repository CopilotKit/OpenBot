/**
 * Whether a conversation can be moved to another Bot from this app: Move to… in its menu, This
 * conversation beside it, and the Bot switcher in its message box all ask this one rule. It lives in
 * shared/conversation-actions.ts, so OpenBot Mobile's subthread menus offer Move to… exactly where
 * this app does.
 */
import { mayMoveConversation } from "@openbot/shared/conversation-actions";

export { mayMoveConversation } from "@openbot/shared/conversation-actions";

/**
 * Whether **Move to…** is offered for a subthread in the new design: its Subthread options inside it,
 * and its row's menu in the list. The design offers it only on a subthread the person drives, alone
 * with its Bot, with nothing running and no call on (prototype `conversationMenu`'s `canMove`):
 *
 * - everything {@link mayMoveConversation} asks;
 * - never in a shared conversation, which its people keep where it is;
 * - never while its Bot drives it (work the Bot handed out stays with the Bot until taken over);
 * - never while a Bot is still working in it, or during a call in it.
 */
export function maySubthreadMove({
  shared,
  driver,
  busy,
  inCall = false,
  ...conversation
}: Parameters<typeof mayMoveConversation>[0] & {
  /** A shared conversation (`shared`). */
  shared: boolean | undefined;
  /** Who drives it (`driver`): absent is the person. */
  driver: string | undefined;
  /** A Bot is still working in it (`busy`). */
  busy: boolean | undefined;
  /** A voice call is on in it. */
  inCall?: boolean;
}): boolean {
  return (
    mayMoveConversation(conversation) &&
    shared !== true &&
    driver !== "bot" &&
    busy !== true &&
    !inCall
  );
}
