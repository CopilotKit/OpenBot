import { type ReactNode, useCallback } from "react";
import { PhoneBotList, PhoneBotListActions } from "../bot-rail/phone-bot-list";
import {
  PhoneSubthreadList,
  PhoneSubthreadTitle,
  phoneSubthreadListActions,
} from "../subthread-list/phone-subthread-list";
import type { WrapRow } from "../subthread-list/row";
import { type SidePanel, useSidePanel } from "./side-panel";

/**
 * THE PHONE'S TWO LISTS IN THE SIDE PANEL: Subthreads and Bots, each full screen. The phone shell
 * passes its own head (the Home button) and foot (its tab bar); the lists, their titles and their
 * head controls are the sidebar's. A Bot's "Subthreads for" in the Bots list opens the Subthreads on
 * that Bot, with the same head and foot, as the design's Bots tab does.
 */

export type PhoneList = "chats" | "bots";

export type PhoneListOptions = {
  phoneHeader?: ReactNode;
  phoneFooter?: ReactNode;
  /** Drawn around each subthread row, such as a swipe that pins. Subthreads only. */
  wrapRow?: WrapRow;
};

function openList(
  panel: SidePanel,
  kind: PhoneList,
  { wrapRow, ...options }: PhoneListOptions,
  botId?: string,
) {
  const place = { name: kind, chat: null, bot: null };
  if (kind === "chats") {
    panel.open(
      place,
      "Subthreads",
      <PhoneSubthreadList botId={botId} wrapRow={wrapRow} />,
      {
        ...options,
        fullScreen: true,
        title: <PhoneSubthreadTitle />,
        actions: phoneSubthreadListActions(),
      },
    );
    return;
  }
  panel.open(
    place,
    "Bots",
    <PhoneBotList
      onSubthreads={(bot) =>
        openList(panel, "chats", { wrapRow, ...options }, bot)
      }
    />,
    { ...options, fullScreen: true, actions: <PhoneBotListActions /> },
  );
}

/*
 * The phone shell's own way to open a list, with its head and tab bar, while it is drawn
 * (`PhoneShell`'s `shareListOpener`): how a list its address names opens again after a reload.
 */
let shellOpener: ((kind: PhoneList) => void) | null = null;

/** Set by the frame from the phone shell; null once the shell is gone. */
export function sharePhoneListOpener(
  open: ((kind: PhoneList) => void) | null,
): void {
  shellOpener = open;
}

/** Open a list as its tab opens it. False where no phone shell is drawn (a wide window). */
export function openPhoneListAsTab(kind: PhoneList): boolean {
  if (!shellOpener) return false;
  shellOpener(kind);
  return true;
}

/** Open one of the lists; the Subthreads on one Bot when `botId` is given. */
export function useOpenPhoneList(): (
  kind: PhoneList,
  options?: PhoneListOptions,
  botId?: string,
) => void {
  const panel = useSidePanel();
  return useCallback(
    (kind, options = {}, botId) => openList(panel, kind, options, botId),
    [panel],
  );
}
