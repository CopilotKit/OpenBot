import type { Attachment } from "@copilotkit/react-core/v2";
import { MutationObserver, type QueryClient } from "@tanstack/react-query";
import { uploadHeldFiles } from "@/components/channels/composer/attachments";
import {
  seedMessage,
  stashFirstMessage,
} from "@/components/channels/transcript-messages";
import type { AgentChannel } from "@/lib/channels/queries";
import { holdFirstRunAnswer } from "@/lib/copilot/first-run";
import {
  firstRunGoesWithCreate,
  firstRunToSend,
  pickSays,
} from "@/lib/copilot/first-run-send";
import type { FirstRunSource } from "@/lib/copilot/first-run-source";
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
 * THE RUN GOES WITH THE REQUEST THAT MAKES IT, where the server takes it (`first-run-send.ts`): built
 * here as the screen would send it, with the pick, and started by the server once the pick is saved, in
 * the request that makes the subthread. The screen still sends its first message as ever, and its run
 * request is answered with the run already going (`takeFirstRunAnswer`), so it has every tool above
 * and nothing in front of it: no pick saved first, no screen to open and get ready first.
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
    /**
     * The message's own id, and the page's CopilotKit to build its run from: where the run goes with
     * the subthread (`firstRunGoesWithCreate`), it is built here, as the screen would send it, and the
     * server starts it, after saving the pick, in the request that makes the subthread. The screen
     * then joins that run (`takeFirstRunAnswer`). Absent, the screen sends the run, as before.
     */
    firstRun?: { messageId: string; source: () => FirstRunSource };
  },
  signal = organizationSignal(),
): Promise<AgentChannel> {
  const { firstRun } = input;
  const withRun =
    firstRun !== undefined &&
    firstRunGoesWithCreate(firstRun.source, queryClient, {
      create: "subthread",
      pick: input.pick,
      files: input.attachments?.length ?? 0,
      skipApprovals: input.skipApprovals,
    });
  /*
   * NOTHING WAITS IN FRONT OF THE RUN BUT WHAT IT NEEDS: the main chat's id, where it isn't known yet,
   * is read while the run is built.
   */
  const [mainId, { first, model }] = await Promise.all([
    mainChatOf(queryClient, input.botId, signal),
    builtOnce(input.startKey, async () => {
      const first =
        withRun && firstRun
          ? await firstRunToSend(
              firstRun.source,
              queryClient,
              input.botId,
              seedMessage(input.text, firstRun.messageId),
            ).catch(() => undefined)
          : undefined;
      // The pick rides only with the run: saved by the server before it starts.
      return {
        first,
        model: first && pickSays(input.pick) ? input.pick : undefined,
      };
    }),
  ]);
  signal.throwIfAborted();
  const { firstRun: started, ...subthread } = await new MutationObserver(
    queryClient,
    createSubthreadMutationOptions(queryClient, signal),
  ).mutate({
    mainId,
    key: input.startKey,
    ...(first ? { run: first.body } : {}),
    ...(first && model ? { model } : {}),
  });
  /** The run started with the subthread, whose screen joins it, and the pick saved before it. */
  const ran = first !== undefined && started !== undefined;
  if (ran) {
    holdFirstRunAnswer(subthread.threadId, {
      ...started,
      sent: first.run,
      carried: first.carried,
    });
  }
  forgetBuilt(input.startKey);
  await openWithMessage(
    subthread,
    {
      text: input.text,
      ...(input.attachments ? { attachments: input.attachments } : {}),
      // Saved by the server before the run, where it went with it; else saved here, as before.
      ...(input.pick !== undefined &&
      !(ran && JSON.stringify(model ?? null) === JSON.stringify(input.pick))
        ? { pick: input.pick }
        : {}),
      ...(input.skipApprovals !== undefined
        ? { skipApprovals: input.skipApprovals }
        : {}),
      ...(ran && firstRun ? { firstId: firstRun.messageId } : {}),
    },
    signal,
  );
  return subthread;
}

/** What a draft's create carries besides the subthread: its first run, and the pick saved before it. */
type Carried = {
  first: Awaited<ReturnType<typeof firstRunToSend>> | undefined;
  model: ConversationModelInput | undefined;
};

/**
 * What a draft's create carries, decided once per draft (`startKey`): a try again after a dropped
 * answer sends the body the first try sent under the same key, which the server answers as it
 * answered it, never a second run, whatever was picked since.
 */
const built = new Map<string, Promise<Carried>>();
function builtOnce(key: string, build: () => Promise<Carried>) {
  const held = built.get(key);
  if (held) return held;
  const building = build();
  built.set(key, building);
  return building;
}
function forgetBuilt(key: string) {
  built.delete(key);
}

/** The Bot's main chat: the one already read, else opened (started on first use). */
async function mainChatOf(
  queryClient: QueryClient,
  botId: string,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const known = queryClient.getQueryData<string>(mainChatKeys.main(botId));
  return (
    known ?? (await openMainChatNow(queryClient, botId, signal)).channel.id
  );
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
  const mainId = await mainChatOf(queryClient, input.botId, signal);
  const { firstRun: _none, ...subthread } = await new MutationObserver(
    queryClient,
    createSubthreadMutationOptions(queryClient, signal),
  ).mutate({ mainId, key: input.startKey });
  return subthread;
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
    /** The message's id, where its run already started with the conversation (`sendNewSubthread`). */
    firstId?: string;
  },
  signal?: AbortSignal,
): Promise<void> {
  await carryHomePicks(conversation, input, signal);
  signal?.throwIfAborted();
  const attachments = input.attachments?.length
    ? await uploadHeldFiles(conversation.id, input.attachments)
    : [];
  signal?.throwIfAborted();
  stashFirstMessage(conversation.id, input.text, attachments, input.firstId);
}
