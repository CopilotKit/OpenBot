import { type ReactNode, useCallback } from "react";
import {
  PhoneSubthreadList,
  PhoneSubthreadTitle,
  phoneSubthreadListActions,
} from "../subthread-list/phone-subthread-list";
import type { WrapRow } from "../subthread-list/row";
import { useSidePanel } from "./side-panel";

/**
 * THE PHONE'S TWO LISTS IN THE SIDE PANEL: Subthreads and Bots, each full screen. The phone shell
 * passes its own head (the Home button) and foot (its tab bar); the lists, their titles and their
 * head controls are the sidebar's.
 */

export type PhoneList = "chats" | "bots";

export type PhoneListOptions = {
  phoneHeader?: ReactNode;
  phoneFooter?: ReactNode;
  /** Drawn around each subthread row, such as a swipe that pins. Subthreads only. */
  wrapRow?: WrapRow;
};

export function useOpenPhoneList(): (
  kind: PhoneList,
  options?: PhoneListOptions,
) => void {
  const panel = useSidePanel();
  return useCallback(
    (kind, { wrapRow, ...options } = {}) => {
      const place = { name: kind, chat: null, bot: null };
      if (kind === "chats") {
        panel.open(
          place,
          "Subthreads",
          <PhoneSubthreadList wrapRow={wrapRow} />,
          {
            ...options,
            fullScreen: true,
            title: <PhoneSubthreadTitle />,
            actions: phoneSubthreadListActions(),
          },
        );
        return;
      }
      panel.open(place, "Bots", null, { ...options, fullScreen: true });
    },
    [panel],
  );
}
