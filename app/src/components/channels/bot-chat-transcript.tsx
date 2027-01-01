import {
  CopilotChat,
  CopilotChatView,
  type CopilotChatViewProps,
  useAgent,
} from "@copilotkit/react-core/v2";
import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { RunStatusCursor, RunStatusProvider } from "./run-status";
import { TelemetryAssistantMessage } from "./telemetry-assistant-message";

/**
 * A Bot's own conversation as its page draws it (/bot): the packaged chat, with what the run says
 * about itself drawn as the conversation screen draws it, through the chat's own slots: the retry
 * countdown where its cursor would be, and the note of a move to another model above the answer
 * (`run-status.tsx`). The page keys it on the agent and the conversation.
 *
 * A new conversation has no thread yet: opening it makes nothing (lib/copilot/bot-thread.ts). Its
 * first message, typed or a suggestion picked, waits here while `onFirstSend` names the thread, and
 * goes to the chat once the chat holds it, so the run is in the thread this OpenBot minted.
 */
export function BotChatTranscript({
  agentId,
  threadId,
  onFirstSend,
}: {
  agentId: string;
  /** The conversation's thread; none for a new conversation nothing has been said in. */
  threadId: string | undefined;
  /** Names the thread, as the first message goes (`useBotThread`'s `ensureThread`). */
  onFirstSend: () => void;
}) {
  // The same shared agent the chat binds, for what its runs say about themselves.
  const { agent } = useAgent({ agentId });
  const firstSend = useFirstSend(threadId, onFirstSend);
  return (
    <RunStatusProvider agent={agent}>
      <FirstSend.Provider value={firstSend}>
        <CopilotChat
          agentId={agentId}
          chatView={FirstSendChatView}
          messageView={{
            assistantMessage: TelemetryAssistantMessage,
            cursor: RunStatusCursor,
          }}
          threadId={threadId}
          // Without a thread the packaged chat would draw its welcome screen; an empty conversation
          // looks as it did when it opened on a thread of its own.
          welcomeScreen={false}
        />
      </FirstSend.Provider>
    </RunStatusProvider>
  );
}

type Handlers = Pick<
  CopilotChatViewProps,
  "onSubmitMessage" | "onSelectSuggestion"
>;

type FirstSendState = {
  /** Whether a send has to wait for the thread to be named first. */
  waiting: boolean;
  /** The chat's own handlers, as of its latest render. */
  latest: RefObject<Handlers>;
  submit: NonNullable<Handlers["onSubmitMessage"]>;
  select: NonNullable<Handlers["onSelectSuggestion"]>;
};

const FirstSend = createContext<FirstSendState | null>(null);

function useFirstSend(
  threadId: string | undefined,
  onFirstSend: () => void,
): FirstSendState {
  const latest = useRef<Handlers>({});
  const held = useRef<((handlers: Handlers) => void)[]>([]);
  /*
   * Effects run child first, so by now the chat has taken the thread on (its own effect points the
   * agent at it and starts reading it), and the sends held for it go to the chat's own handlers of
   * this render, which queue them behind that read as any send during one is queued.
   */
  useEffect(() => {
    if (!threadId) return;
    for (const send of held.current.splice(0)) send(latest.current);
  }, [threadId]);
  const submit = useCallback(
    (value: string) => {
      held.current.push((handlers) => handlers.onSubmitMessage?.(value));
      onFirstSend();
    },
    [onFirstSend],
  );
  const select = useCallback<FirstSendState["select"]>(
    (suggestion, index) => {
      held.current.push((handlers) =>
        handlers.onSelectSuggestion?.(suggestion, index),
      );
      onFirstSend();
    },
    [onFirstSend],
  );
  return useMemo(
    () => ({ waiting: !threadId, latest, submit, select }),
    [threadId, submit, select],
  );
}

/** The packaged chat's own view, its sends held until the conversation has a thread. */
function FirstSendChatView(props: CopilotChatViewProps) {
  const firstSend = useContext(FirstSend);
  const { onSubmitMessage, onSelectSuggestion } = props;
  useEffect(() => {
    if (firstSend)
      firstSend.latest.current = { onSubmitMessage, onSelectSuggestion };
  });
  if (!firstSend?.waiting) return <CopilotChatView {...props} />;
  return (
    <CopilotChatView
      {...props}
      onSubmitMessage={onSubmitMessage ? firstSend.submit : undefined}
      onSelectSuggestion={onSelectSuggestion ? firstSend.select : undefined}
    />
  );
}
