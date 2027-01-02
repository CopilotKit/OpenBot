import type {
  HandoffRequest,
  HandoffStatus,
} from "@openbot/shared/computer-control";
import { createContext, useContext, useId } from "react";
import { CHAT_CARD } from "@/components/gallery/fold";
import { Badge } from "@/components/gallery/frame";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconHandStop,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { GONE_BOT, useBotNames } from "@/lib/agents/bot-names";
import {
  currentRequestId,
  requestOpen,
  WAITS_FOR_HAND_BACK,
} from "@/lib/computers/browser-wait";
import { waitingReason } from "@/lib/computers/control";
import { WHEEL_CHANGING_WORDS } from "@/lib/computers/state-words";
import { useComputerControl } from "@/lib/computers/use-control";
import { isWaitingForPerson } from "@/lib/copilot/approval-context";
import { useConversation } from "@/lib/copilot/conversation";
import { useToolPlace } from "@/lib/copilot/tool-place";
import { useRedesign } from "@/lib/deployment/queries";
import { plainMarkdown } from "@/lib/plain-markdown";
import { ComputerView } from "./computer-view";
import { askClosedByJobEnd, JobEndedHere } from "./job-ended-ask";
import { ComputerRequestCard } from "./redesign-computer";

/**
 * A BOT ASKING THE PERSON TO TAKE OVER ITS BROWSER, drawn where it happened in the conversation: asked by the Bot
 * (`computer_request_help`), or raised by its computer on a step that met a page needing a person (a Cloudflare check,
 * a visible challenge, a passkey), which the conversation draws under that step (`BrowserWaitFor`).
 *
 * While the request is open it is a card, as an approval waiting is (`DecisionCard`): what the Bot needs, "Waiting
 * on you", the Bot's screen with Take control on it, and Cancel request. It reads the one control state every view of
 * the computer shares (`useComputerControl`), so the Computer and the card show the same request, and answering
 * either answers both. ChatGPT, Gemini, Grok and Claude all put a take-over in the chat thread with its button, and
 * keep it there until it is answered. Once it is answered it folds into one line that says what the Bot asked for and
 * what came of it: the step stays in the record after the screen has moved on.
 *
 * It drew nothing before. A Bot that asked without a word and then answered the hand-back with no words either left
 * a turn with nothing in it at all, and the person could not see that anything had happened.
 */

/** What the tool returned, as far as this card reads it. */
type HelpOutcome = {
  ok?: boolean;
  stopped?: boolean;
  handoffStatus?: HandoffStatus;
  /** Another conversation's request took the computer while this one waited (with `interrupted`). */
  replaced?: boolean;
  reason?: string;
};

/** How a request ended, as the ended card marks it (`data-ended`). */
type Ending =
  | "completed"
  | "stopped"
  | "run_ended"
  | "replaced"
  | "cancelled"
  | "expired"
  | "interrupted"
  | "failed";

/**
 * THE LAST STATE THIS TAB SAW EACH CARD'S OWN REQUEST IN, by its call. The computer keeps one request:
 * once another conversation's request replaces this one, the computer no longer says anything about
 * this one, and the card was left saying "needs you" with its buttons greyed and no word of what had
 * happened (found on staging). A card that saw its own request open and then sees another call's
 * request knows its own was replaced, before the call's answer reaches the conversation.
 */
const lastSeenStatus = new Map<string, HandoffStatus>();

/**
 * How this card's request ended, read from the computer, while the conversation has no answer for
 * the call yet. Nothing while it is still open, or when the computer says nothing about it.
 */
function endedOnComputer(
  request: HandoffRequest | undefined,
  toolCallId: string | undefined,
): HelpOutcome | undefined {
  if (!toolCallId || !request) return undefined;
  if (request.toolCallId === toolCallId) {
    lastSeenStatus.set(toolCallId, request.status);
    return requestOpen(request) ? undefined : { handoffStatus: request.status };
  }
  const seen = lastSeenStatus.get(toolCallId);
  if (!seen || !request.toolCallId) return undefined;
  return seen === "waiting" || seen === "taken"
    ? { handoffStatus: "interrupted", replaced: true }
    : { handoffStatus: seen };
}

function outcomeOf(result: string | undefined): HelpOutcome | undefined {
  if (result === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(result);
    // The stand-in for a request the server holds (`heldByServer`): not answered yet.
    if (isWaitingForPerson(parsed)) return undefined;
    return parsed && typeof parsed === "object" ? (parsed as HelpOutcome) : {};
  } catch {
    // The runtime stringifies a handler that threw as "Error: <message>".
    return {
      ok: false,
      reason: result.startsWith("Error:")
        ? result.slice("Error:".length).trim()
        : result,
    };
  }
}

/** How a request ended, for the card that says so. */
type Ended = { title: string; done: boolean; ending: Ending; detail?: string };

/** What happened to the request, in a few words, for each way it can end. */
function endedAs(outcome: HelpOutcome): Ended {
  if (outcome.handoffStatus === "completed")
    return {
      title: "Taken over and handed back",
      done: true,
      ending: "completed",
    };
  if (outcome.stopped)
    return { title: "Stopped waiting for you", done: false, ending: "stopped" };
  switch (outcome.handoffStatus) {
    case "cancelled":
      return { title: "Request cancelled", done: false, ending: "cancelled" };
    case "expired":
      return {
        title: "Nobody took over in time",
        done: false,
        ending: "expired",
      };
    case "interrupted":
      return outcome.replaced
        ? {
            title: "Replaced by another conversation's request",
            done: false,
            ending: "replaced",
          }
        : {
            title: "The computer stopped before this was done",
            done: false,
            ending: "interrupted",
          };
    default:
      return {
        title: "Couldn't wait for you",
        done: false,
        ending: "failed",
        ...(outcome.reason ? { detail: outcome.reason } : {}),
      };
  }
}

/**
 * The open request, as a card in the conversation: what the Bot needs, the Bot's screen with Take control on it (or
 * Hand back, once the person holds the wheel), and Cancel request while nobody has taken it.
 */
export function BrowserWaitCard({
  botId,
  toolCallId,
  reason,
}: {
  botId: string;
  toolCallId: string | undefined;
  /** What the step or the Bot said it needs, for before the computer's own words have been read. */
  reason: string | undefined;
}) {
  const { control, busy, changing, change, someoneElse, problem } =
    useComputerControl(botId);
  const botName = useBotNames();
  const redesign = useRedesign();
  const named = botName(botId);
  const who = named && named !== GONE_BOT ? named : "The Bot";
  const holding = control?.holder === "human" && !someoneElse;
  const asked = waitingReason(control) ?? reason?.trim();
  // The request this card was drawn for, if it is still the open one: Cancel answers that one and no other.
  const requestId = currentRequestId(control?.request, toolCallId);
  if (redesign)
    return (
      <ComputerRequestCard
        botId={botId}
        reason={reason}
        toolCallId={toolCallId}
      />
    );
  return (
    <Card
      {...CHAT_CARD}
      aria-label="The Bot needs you"
      className="my-2 w-full max-w-2xl overflow-hidden rounded-xl"
      data-help-request={toolCallId}
      role="region"
    >
      <header className="flex items-start gap-4 px-4 pt-3 pb-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-sm">{`${who} needs you`}</p>
          {/* What the Bot needs, in its words: drawn as the chat draws its reply, a list a list. */}
          {asked ? (
            <GalleryMarkdown className="card-words mt-0.5 text-muted-foreground text-xs">
              {asked}
            </GalleryMarkdown>
          ) : null}
        </div>
        {/* The title's line height, centred, so the badge sits level with the title, as on an approval. */}
        <span className="flex h-5 shrink-0 items-center">
          {/* While a press of the wheel is going, what is under way, as its button says. */}
          <Badge tone={holding ? "neutral" : "caution"}>
            {changing
              ? WHEEL_CHANGING_WORDS[changing]
              : holding
                ? "You have control"
                : "Waiting on you"}
          </Badge>
        </span>
      </header>
      <div className="px-3 pb-3">
        <ComputerView
          computerId={botId}
          inCard
          {...(who !== "The Bot" ? { name: who } : {})}
          {...(toolCallId ? { toolCallId } : {})}
        />
      </div>
      {control?.requested && !someoneElse ? (
        <footer className="flex items-center justify-end gap-2 border-border border-t px-4 py-2.5">
          {problem ? (
            <span
              className="mr-auto min-w-0 text-destructive text-xs"
              role="alert"
            >
              {problem}
            </span>
          ) : null}
          <Button
            disabled={busy || control.transitioning || !requestId}
            onClick={() => void change?.("cancel", requestId)}
            size="sm"
            variant="outline"
          >
            Cancel request
          </Button>
        </footer>
      ) : null}
    </Card>
  );
}

/** The request once it is over: one line saying what the Bot asked for and what came of it. */
function HelpEnded({
  toolCallId,
  ended,
  asked,
  handedBackHere = false,
  silent = false,
  onContinue,
}: {
  toolCallId: string | undefined;
  ended: Ended;
  asked: string | undefined;
  handedBackHere?: boolean;
  silent?: boolean;
  onContinue?: () => void;
}) {
  const titleId = useId();
  return (
    <Item
      size="sm"
      variant="outline"
      // Framed in both themes, as every card in a conversation is: a row's outline drops its border in dark.
      className="my-2 w-full max-w-2xl rounded-xl dark:border-border"
      aria-labelledby={titleId}
      data-ended={ended.ending}
      data-help-request={toolCallId}
      role={silent ? "status" : "group"}
    >
      <ItemMedia variant="icon">
        {ended.done ? (
          <IconCircleCheck className="text-success" />
        ) : (
          <IconAlertTriangle className="text-warning" />
        )}
      </ItemMedia>
      <ItemContent>
        <ItemTitle className="line-clamp-none" id={titleId}>
          {ended.title}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {asked ? (
            <>
              <IconHandStop
                aria-hidden="true"
                className="mr-1 inline size-3.5 align-[-2px]"
              />
              {/* One line of what it asked, in its plain words. */}
              The Bot asked: “{plainMarkdown(asked)}”
            </>
          ) : (
            "The Bot asked you to take over its browser."
          )}
          {ended.detail ? ` ${ended.detail}` : null}
          {handedBackHere ? " The Bot is carrying on." : null}
          {silent
            ? " The Bot stopped here without saying what it does next."
            : null}
        </ItemDescription>
      </ItemContent>
      {silent ? (
        <ItemActions>
          <Button onClick={onContinue} size="sm">
            Continue
          </Button>
        </ItemActions>
      ) : null}
    </Item>
  );
}

export function HelpRequestCard({
  botId,
  toolCallId,
  reason,
  result,
}: {
  botId: string;
  toolCallId: string | undefined;
  /** What the Bot asked for, in its own words. Absent while the call is still streaming in. */
  reason: string | undefined;
  result: string | undefined;
}) {
  const place = useToolPlace();
  const ask = useConversation()?.ask;
  const jobEnd = useContext(JobEndedHere);
  const outcome = outcomeOf(result);
  const { control } = useComputerControl(
    botId,
    outcome === undefined && jobEnd === null,
  );
  /*
   * Answered on the computer, and not here yet: the person handed back in a conversation they had left and come back
   * to, and the turn that took the answer is carrying on elsewhere in this tab. Said as done rather than drawn as a
   * screen still asking for them.
   *
   * Ended any other way on the computer (cancelled, out of time, the computer restarted, or replaced
   * by another conversation's request), with the call's answer not here yet: said as ended, with no
   * "needs you" and no buttons left on it. The answer, once it arrives, says the same.
   */
  const onComputer =
    outcome === undefined
      ? endedOnComputer(control?.request, toolCallId)
      : undefined;
  const handedBackHere = onComputer?.handoffStatus === "completed";

  // The job it belongs to has ended, with the call never answered: nothing here asks any more.
  if (outcome === undefined && !handedBackHere && jobEnd !== null)
    return (
      <HelpEnded
        asked={reason?.trim()}
        ended={askClosedByJobEnd(jobEnd)}
        toolCallId={toolCallId}
      />
    );

  if (outcome === undefined && onComputer === undefined)
    return (
      <BrowserWaitCard botId={botId} reason={reason} toolCallId={toolCallId} />
    );

  const ended = endedAs(outcome ?? onComputer ?? {});
  /*
   * The Bot's turn ended on the hand-back without a word. Its tool result asks it to say what it does next, and it
   * usually does; when it does not, the conversation says so and offers the nudge, rather than showing a turn with
   * nothing after the step.
   */
  const silent =
    ended.done &&
    !handedBackHere &&
    place?.latest === true &&
    !place.spokeAfter &&
    ask !== undefined;
  return (
    <HelpEnded
      asked={reason?.trim()}
      ended={ended}
      handedBackHere={handedBackHere}
      onContinue={() => ask?.("Please carry on.")}
      silent={silent}
      toolCallId={toolCallId}
    />
  );
}

/**
 * The step of this conversation the Bot's computer is waiting on the person for, as the transcript found it from the
 * computer's control state (`browserWaitStep`), and whose computer it is. Null when nothing waits.
 */
export type BrowserWait = {
  botId: string;
  toolCallId: string;
} | null;

export const BrowserWaitContext = createContext<BrowserWait>(null);

/**
 * The card for the request a step of `steps` stopped on, under the folded line that holds the step: a browser step is
 * folded into its turn's line, so a card inside it would never be seen, as an approval's would not
 * (`PendingApprovals`). Nothing when no step here is the one waiting.
 */
export function BrowserWaitFor({
  steps,
}: {
  steps: readonly { toolCall: { id: string } }[];
}) {
  const wait = useContext(BrowserWaitContext);
  if (!wait || !steps.some((step) => step.toolCall.id === wait.toolCallId))
    return null;
  return <BrowserWaitStep botId={wait.botId} toolCallId={wait.toolCallId} />;
}

function BrowserWaitStep({
  botId,
  toolCallId,
}: {
  botId: string;
  toolCallId: string;
}) {
  const jobEnd = useContext(JobEndedHere);
  const { control } = useComputerControl(botId);
  const request = control?.request;
  if (!request) return null;
  // The job this step belongs to has ended: what it asked is over, whatever the computer last said.
  if (jobEnd !== null && requestOpen(request))
    return request.toolCallId === toolCallId ? (
      <HelpEnded
        asked={request.reason}
        ended={askClosedByJobEnd(jobEnd)}
        toolCallId={toolCallId}
      />
    ) : null;
  if (requestOpen(request))
    return (
      <BrowserWaitCard
        botId={botId}
        // A person's own take carries the app's words for asking, not the Bot's (`botsReason`).
        reason={
          request.source === "manual" ? WAITS_FOR_HAND_BACK : request.reason
        }
        toolCallId={toolCallId}
      />
    );
  // Over, and still the computer's last word on this step: said as the Bot asking for help is.
  if (request.toolCallId !== toolCallId) return null;
  return (
    <HelpEnded
      asked={request.reason}
      ended={endedAs({ handoffStatus: request.status })}
      toolCallId={toolCallId}
    />
  );
}
