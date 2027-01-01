import {
  CopilotChatAssistantMessage,
  type CopilotChatAssistantMessageProps,
  useCopilotChatConfiguration,
} from "@copilotkit/react-core/v2";
import { type ComponentProps, createContext, useContext, useMemo } from "react";
import { IconCanvas, IconLayoutCollage } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { useRedesign } from "@/lib/deployment/queries";
import {
  type ResultReference,
  recordResultAction,
  useResultVisibility,
} from "@/lib/product-telemetry";
import { cn } from "@/lib/utils";
import { ChatReportAction } from "./chat-report-action";
import { WithFallbackNotice } from "./run-status";

const ResultContext = createContext<{
  reference?: ResultReference;
  settled: boolean;
}>({ settled: false });

/**
 * Preserve the SDK's existing copy action and its boolean clipboard-success result.
 *
 * Drawn smaller than the SDK draws it (a 24px button around a 14px icon, not 32px around 18px), so
 * it sits under a reply as a quiet control rather than a button. `!` because the SDK's own `cpk:`
 * sizes are separate classes of the same weight. Both the Bot chat page and a conversation use this
 * button, so the two stay the same size.
 */
function ResultCopyButton(
  props: ComponentProps<typeof CopilotChatAssistantMessage.CopyButton>,
) {
  const { reference, settled } = useContext(ResultContext);
  return (
    <>
      <CopilotChatAssistantMessage.CopyButton
        {...props}
        className={cn("size-6! [&_svg]:size-3.5!", props.className)}
        onClick={async (event) => {
          const copied: unknown = await props.onClick?.(event);
          if (copied === true && reference)
            void recordResultAction("result_copied", reference);
          return copied;
        }}
      />
      {reference && settled && (
        <ChatReportAction kind="response" {...reference} />
      )}
    </>
  );
}

/** Observe the actual markdown body; a toolbar or an empty tool shell is not a viewed answer. */
function ResultMarkdownRenderer(
  props: ComponentProps<typeof CopilotChatAssistantMessage.MarkdownRenderer>,
) {
  const { reference, settled } = useContext(ResultContext);
  const ref = useResultVisibility(
    reference,
    settled && props.content.trim().length > 0,
  );
  return (
    <div ref={ref}>
      <CopilotChatAssistantMessage.MarkdownRenderer {...props} />
    </div>
  );
}

/** The packaged direct Bot chat shares the same condition as OpenBot's channel transcript. */
function ResultAssistantMessage(props: CopilotChatAssistantMessageProps) {
  const configuration = useCopilotChatConfiguration();
  const threadId = configuration?.threadId;
  const reference = threadId
    ? { threadId, messageId: props.message.id }
    : undefined;
  const index =
    props.messages?.findIndex((message) => message.id === props.message.id) ??
    -1;
  // Earlier turns remain observable during a new run. Every answer in the current turn waits for
  // the run to settle, including prose preceding a tool call rather than just the last message.
  const settled =
    !props.isRunning ||
    (index >= 0 &&
      Boolean(
        props.messages
          ?.slice(index + 1)
          .some((message) => message.role === "user"),
      ));
  return (
    <ResultContext.Provider value={{ reference, settled }}>
      {/* A move to another model said before this answer, noted above it (`run-status.tsx`). */}
      <WithFallbackNotice messageId={props.message.id}>
        <CopilotChatAssistantMessage
          {...props}
          copyButton={props.copyButton ?? ResultCopyButton}
          markdownRenderer={props.markdownRenderer ?? ResultMarkdownRenderer}
        />
      </WithFallbackNotice>
    </ResultContext.Provider>
  );
}

// The SDK slot type includes its static subcomponents, which callers may also customize.
export const TelemetryAssistantMessage = Object.assign(
  ResultAssistantMessage,
  CopilotChatAssistantMessage,
);

/**
 * The toolbar under a finished reply in a conversation, whose transcript draws the reply's words
 * itself. Built from the SDK's own toolbar and Copy button, laid out as the SDK lays them out under
 * a reply, so a conversation shows the same buttons, in the same look, as the Bot chat page (a test
 * holds the two to the same markup): Copy puts `text` on the clipboard and records the copy as
 * `result_copied` for `messageId`, the row the toolbar sits under.
 *
 * NOT THE WHOLE `CopilotChatAssistantMessage` WITH ONLY ITS TOOLBAR KEPT. That wraps what it draws
 * in an element carrying `data-message-id`, the attribute the transcript reads its rows by, so every
 * reply would have counted as two rows.
 */
export function ReplyToolbar({
  messageId,
  text,
  threadId,
}: {
  messageId: string;
  text: string;
  threadId?: string;
}) {
  // The transcript only draws this once the reply has finished.
  const result = useMemo(
    () => ({
      reference: threadId ? { threadId, messageId } : undefined,
      settled: true,
    }),
    [threadId, messageId],
  );
  return (
    <ResultContext.Provider value={result}>
      {/* The SDK's styles apply inside `data-copilotkit`, as they do around its own messages. */}
      <div data-copilotkit="" style={{ display: "contents" }}>
        <CopilotChatAssistantMessage.Toolbar>
          <div className="cpk:flex cpk:w-full cpk:items-center cpk:gap-1">
            <ResultCopyButton onClick={() => copyText(text)} />
          </div>
        </CopilotChatAssistantMessage.Toolbar>
      </div>
    </ResultContext.Provider>
  );
}

/**
 * The toolbar under an answer a Bot drew: "Make this an artifact", as Claude offers "Save as
 * artifact" on each of its visuals.
 *
 * In the new design, the design's labelled action under a drawing (`.replyTools.drawn .act`): the
 * canvas mark and its words, on a fine edge. Drawn as an icon alone, it was a lone grid mark under
 * a table, a chart or a card, with nothing saying what it does (only a tooltip, which a finger never
 * sees). Today's design keeps the SDK's own toolbar button, drawn as Copy is under a reply.
 *
 * `opens`: the drawing was made into an artifact, and the action is "Open artifact", as the canvas's
 * is for the same drawing (`useArtifactFromDrawing`).
 */
export function MakeArtifactToolbar({
  onPress,
  opens = false,
}: {
  onPress: () => void;
  opens?: boolean;
}) {
  const redesign = useRedesign();
  const label = opens ? "Open artifact" : "Make this an artifact";
  const testId = opens ? "open-artifact" : "make-artifact";
  if (redesign)
    return (
      <div className="flex items-center" data-slot="drawn-actions">
        <Button
          aria-label={label}
          className="h-auto gap-[7px] border-border bg-transparent px-[11px] py-[7px] text-13 font-[510] text-muted-foreground shadow-none [&_svg]:size-4"
          data-testid={testId}
          onClick={onPress}
          type="button"
          variant="outline"
        >
          <IconCanvas aria-hidden="true" />
          {label}
        </Button>
      </div>
    );
  return (
    <div data-copilotkit="" style={{ display: "contents" }}>
      <CopilotChatAssistantMessage.Toolbar>
        <div className="cpk:flex cpk:w-full cpk:items-center cpk:gap-1">
          <CopilotChatAssistantMessage.ToolbarButton
            data-testid={testId}
            onClick={onPress}
            title={label}
          >
            <IconLayoutCollage className="cpk:size-[18px]" />
          </CopilotChatAssistantMessage.ToolbarButton>
        </div>
      </CopilotChatAssistantMessage.Toolbar>
    </div>
  );
}

/** Whether `text` reached the clipboard, as the SDK's own Copy reports it. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    console.error("Failed to copy to clipboard:", error);
    return false;
  }
}
