import MenuView from "@expo/ui/community/menu";
import * as Clipboard from "expo-clipboard";
import { createContext, type ReactNode, useContext } from "react";

/**
 * What each reply in the conversation on screen says of its model, by the reply's id (./reply-models.ts). Absent
 * outside a Bot's chat, where a reply has no menu.
 */
export const ReplyModelLines = createContext<ReadonlyMap<
  string,
  string
> | null>(null);

/**
 * A FINISHED REPLY'S LONG-PRESS MENU, in a Bot's chat: the system's own menu, headed by which model wrote the reply
 * ("Model: Claude Sonnet 4.5", as the web app's More reply options says it), with Copy reply under it, as ChatGPT's
 * and Claude's apps hold a reply. Until the server has said, or where it can't, the reply is drawn as before, with no
 * menu.
 */
export function ReplyMenu({
  id,
  text,
  children,
}: {
  id: string;
  text: string;
  children: ReactNode;
}) {
  const line = useContext(ReplyModelLines)?.get(id);
  if (!line) return children;
  return (
    <MenuView
      title={line}
      actions={[{ id: "copy", title: "Copy reply", image: "doc.on.doc" }]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "copy") void Clipboard.setStringAsync(text);
      }}
      shouldOpenOnLongPress
    >
      {children}
    </MenuView>
  );
}
