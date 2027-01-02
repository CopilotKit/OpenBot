/**
 * WHERE NEW SUBTHREAD GOES. As the web app's New subthread (its `/channel/new`, with the Bot where one is known), it
 * opens a blank subthread and makes nothing until the first send (app/new-subthread.tsx, main-chat/api.ts
 * `sendNewSubthread`), so no empty subthread is ever left behind.
 *
 * - From a Bot's main chat, or a list of one Bot's subthreads: the blank subthread with that Bot.
 * - From the list of every Bot's subthreads: New chat's sheet, to pick the Bot first; picking one opens its blank
 *   subthread (`subthread` on the sheet).
 */
export type NewSubthreadHref =
  | { pathname: "/new-subthread"; params: { botId: string; mainId?: string } }
  | { pathname: "/new-conversation"; params: { subthread: "1" } };

export function newSubthreadHref(
  botId?: string | null,
  mainId?: string,
): NewSubthreadHref {
  if (!botId)
    return { pathname: "/new-conversation", params: { subthread: "1" } };
  return {
    pathname: "/new-subthread",
    params: mainId ? { botId, mainId } : { botId },
  };
}
