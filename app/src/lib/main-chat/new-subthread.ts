import type { Attachment } from "@copilotkit/react-core/v2";
import { MutationObserver, type QueryClient } from "@tanstack/react-query";
import { uploadHeldFiles } from "@/components/channels/composer/attachments";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import type { AgentChannel } from "@/lib/channels/queries";
import type { ConversationModelInput } from "@/lib/models/queries";
import { organizationSignal } from "@/lib/organizations/current";
import { carryHomePicks } from "./home-send";
import { createSubthreadMutationOptions, openMainChatNow } from "./mutations";
import { mainChatKeys } from "./queries";

/**
 * THE FIRST SEND OF A NEW SUBTHREAD: only now is the subthread made. New Subthread opens a draft
 * (the `/new-subthread` page) and makes nothing, as Claude and ChatGPT make a new chat on its first
 * message, so leaving the draft untouched leaves no row behind.
 *
 * 1. The Bot's main chat: the one already read, else opened (started on first use).
 * 2. The subthread, started from it under `startKey`: made once per draft, so a try again after a
 *    dropped answer finds the subthread the first try made instead of making a second.
 * 3. What was picked in the draft is saved on the subthread, and the draft's files are stored in it.
 * 4. The message is left for the subthread's screen, which sends it as its first message
 *    (`stashFirstMessage`), as a new conversation from New chat is sent.
 *
 * THE SCREEN SENDS IT, NOT THE SERVER. The message used to go by the server's send
 * (`sendConversationMessage`), which runs the turn headless, as for an app with no window on the run
 * (Slack, the API). That turn carried none of what this browser offers a Bot: its frontend tools
 * (`askApproval`, `askChoice`, `askForm`, `generateSandboxedUi`) and its generative UI envelope
 * (`forwardedProps.copilotkit.ui`, from which the runtime offers `render_ui` and `read_ui_guide`). So
 * in a subthread a Bot could not draw in the canvas or the chat, show an approval card or ask with
 * choices (found in the 1.5 end-to-end test: 36 tools offered in a subthread, 42 in the main chat).
 * In AG-UI the tools a client offers travel on the run it sends (`RunAgentInput.tools`), and
 * CopilotKit sends its frontend tools on every run its client starts; a run the client didn't start
 * has none. The subthread's screen starts this one, so it is offered what every other turn is.
 *
 * Answers the subthread, for the page to open in the draft's place.
 */
export async function sendNewSubthread(
  queryClient: QueryClient,
  input: {
    botId: string;
    text: string;
    startKey: string;
    /** The files the draft's box held for this message, not yet uploaded. */
    attachments?: readonly Attachment[];
    pick?: ConversationModelInput | null;
    skipApprovals?: boolean | null;
  },
  signal = organizationSignal(),
): Promise<AgentChannel> {
  const subthread = await startNewSubthread(queryClient, input, signal);
  await openWithMessage(
    subthread,
    {
      text: input.text,
      ...(input.attachments ? { attachments: input.attachments } : {}),
      ...(input.pick !== undefined ? { pick: input.pick } : {}),
      ...(input.skipApprovals !== undefined
        ? { skipApprovals: input.skipApprovals }
        : {}),
    },
    signal,
  );
  return subthread;
}

/**
 * Steps 1 and 2 alone: the draft's subthread, made under its `startKey`. For what needs the subthread
 * before a message does (the draft's Call), and the first send after it finds the same subthread.
 */
export async function startNewSubthread(
  queryClient: QueryClient,
  input: { botId: string; startKey: string },
  signal = organizationSignal(),
): Promise<AgentChannel> {
  signal.throwIfAborted();
  const known = queryClient.getQueryData<string>(
    mainChatKeys.main(input.botId),
  );
  const mainId =
    known ??
    (await openMainChatNow(queryClient, input.botId, signal)).channel.id;
  return new MutationObserver(
    queryClient,
    createSubthreadMutationOptions(queryClient, signal),
  ).mutate({ mainId, key: input.startKey });
}

/**
 * A conversation this page has just made, readied for its screen to send `text` as its first
 * message: the picks saved on it, the files stored in it, and the message left for its screen
 * (`stashFirstMessage`). The caller then opens it. Used for every conversation a press makes and
 * sends in at once, so each first message goes as the browser's own run, with its tools.
 */
export async function openWithMessage(
  conversation: AgentChannel,
  input: {
    text: string;
    attachments?: readonly Attachment[];
    pick?: ConversationModelInput | null;
    skipApprovals?: boolean | null;
  },
  signal?: AbortSignal,
): Promise<void> {
  await carryHomePicks(conversation, input, signal);
  signal?.throwIfAborted();
  const attachments = input.attachments?.length
    ? await uploadHeldFiles(conversation.id, input.attachments)
    : [];
  signal?.throwIfAborted();
  stashFirstMessage(conversation.id, input.text, attachments);
}
