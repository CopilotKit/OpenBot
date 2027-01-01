import { MutationObserver, type QueryClient } from "@tanstack/react-query";
import type { AgentChannel } from "@/lib/channels/queries";
import type { ConversationModelInput } from "@/lib/models/queries";
import { sendToMainChat } from "./home-send";
import { createSubthreadMutationOptions, openMainChatNow } from "./mutations";
import { mainChatKeys } from "./queries";

/**
 * THE FIRST SEND OF A NEW SUBTHREAD: only now is the subthread made. New Subthread opens a draft
 * (the `/new-subthread` page) and makes nothing, as Claude and ChatGPT make a new chat on its first
 * message, so leaving the draft untouched leaves no row behind. OpenBot Mobile's blank subthread does
 * the same (mobile/src/main-chat/api.ts `sendNewSubthread`).
 *
 * 1. The Bot's main chat: the one already read, else opened (started on first use).
 * 2. The subthread, started from it under `startKey`: made once per draft, so a try again after a
 *    dropped answer finds the subthread the first try made instead of making a second.
 * 3. The message, with what was picked in the draft, goes into it by the server's send
 *    (`sendToMainChat`, the same send Home uses), under `id`, also made once per draft.
 *
 * Answers the subthread, for the page to open in the draft's place.
 */
export async function sendNewSubthread(
  queryClient: QueryClient,
  input: {
    botId: string;
    text: string;
    id: string;
    startKey: string;
    files?: readonly File[];
    pick?: ConversationModelInput | null;
    skipApprovals?: boolean | null;
  },
): Promise<AgentChannel> {
  const subthread = await startNewSubthread(queryClient, input);
  await sendToMainChat(queryClient, subthread, {
    botId: input.botId,
    text: input.text,
    id: input.id,
    ...(input.files ? { files: input.files } : {}),
    ...(input.pick !== undefined ? { pick: input.pick } : {}),
    ...(input.skipApprovals !== undefined
      ? { skipApprovals: input.skipApprovals }
      : {}),
  });
  return subthread;
}

/**
 * Steps 1 and 2 alone: the draft's subthread, made under its `startKey`. For what needs the subthread
 * before a message does (the draft's Call), and the first send after it finds the same subthread.
 */
export async function startNewSubthread(
  queryClient: QueryClient,
  input: { botId: string; startKey: string },
): Promise<AgentChannel> {
  const known = queryClient.getQueryData<string>(
    mainChatKeys.main(input.botId),
  );
  const mainId =
    known ?? (await openMainChatNow(queryClient, input.botId)).channel.id;
  return new MutationObserver(
    queryClient,
    createSubthreadMutationOptions(queryClient),
  ).mutate({ mainId, key: input.startKey });
}
