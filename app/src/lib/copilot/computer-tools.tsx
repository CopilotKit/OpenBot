import { outcomeForPerson } from "@openbot/shared/approval-outcomes";
import { SECRET_FIELD_BY_REF } from "@openbot/shared/computer-control";
import {
  SEND_FILE_NO_CONVERSATION,
  SEND_FILE_TOOL,
  SEND_FILE_TOOL_DESCRIPTION,
} from "@openbot/shared/send-file";
import { useContext } from "react";
import { z } from "zod";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { ToolLine } from "@/components/channels/tool-line";
import { BrowserLogStep } from "@/components/computer/browser-log-step";
import { ComputerView } from "@/components/computer/computer-view";
import {
  BrowserWaitContext,
  HelpRequestCard,
} from "@/components/computer/help-request-card";
import {
  commandCall,
  STILL_STARTING_DETAIL,
  TerminalStep,
} from "@/components/computer/terminal-block";
import { TurnInFlightContext } from "@/components/gallery/streaming";
import { reportBotDecline } from "@/lib/api/generated/bots/bots";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { noteBrowsed, readOutcome } from "@/lib/computers/activity";
import {
  BROWSER_LOG_DESCRIPTIONS,
  BROWSER_LOG_PARAMETERS,
  BROWSER_LOG_TOOL,
  CONSOLE_LEVELS,
  type ConsoleInput,
  type NetworkInput,
  type RequestInput,
  readConsole,
  readNetwork,
  readRequest,
} from "@/lib/computers/browser-log";
import { callComputer, stepOf } from "@/lib/computers/call";
import { type ControlState, readControl } from "@/lib/computers/control";
import {
  runBrowserRead,
  runHelpRequest,
  runNavigation,
} from "@/lib/computers/handoff";
import { secretAnswer, secretRequestOver } from "@/lib/computers/secret";
import { sentFileOf } from "@/lib/computers/sent-file";
import { waitAfterFailure } from "@/lib/failure-wait";
import {
  type ToolCallContext,
  useActiveBotHolder,
  useBotOfCall,
} from "./active-bot";
import { useFrontendTool } from "./approval-tools";
import { type OfferRule, useOfferedTo } from "./bot-offer";
import {
  offeredBrowser,
  offeredComputer,
  offeredDrivable,
  offeredNavigate,
} from "./computer-available";
import { useToolPlace } from "./tool-place";

/**
 * Frontend registrations for computer tools, including inline rendering and policy-refusal display.
 */

export type { ToolOutcome } from "@/lib/computers/call";
/** What every computer call returns to the model: either the result, or a reason it did not happen. */
export { callComputer } from "@/lib/computers/call";

/**
 * Secret-entry wait window. Browser takeovers use server-authoritative request state instead.
 */
const WAIT_FOR_SECRET_MS = 10 * 60_000;

/** How often the waiting handler asks whether the person has answered yet. */
const WAIT_POLL_MS = 1_000;

/** Hold the secret-entry call open until its masked prompt is answered, cancelled, or expires. */
async function waitForSecret(
  botId: string,
  done: (state: ControlState) => boolean,
  signal: AbortSignal | undefined,
  giveUpAfterMs = WAIT_FOR_SECRET_MS,
): Promise<"answered" | "gave up" | "cancelled"> {
  const deadline = Date.now() + giveUpAfterMs;
  let failures = 0;
  while (Date.now() < deadline) {
    // Stop must actually stop, including out of a wait. The SDK aborts this when a person presses it.
    if (signal?.aborted) return "cancelled";
    let failed: unknown;
    const state = await readControl(botId, undefined, undefined, (error) => {
      failed = error;
    }).catch(() => null);
    if (state && done(state)) return "answered";
    // A failed read waits on the app's one rule (doubled, never sooner than Retry-After), so a 429
    // is not asked again every second while it lasts (lib/failure-wait.ts).
    failures = state ? 0 : failures + 1;
    const wait = state
      ? WAIT_POLL_MS
      : (waitAfterFailure(failed, failures, WAIT_POLL_MS) ?? WAIT_POLL_MS);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return "gave up";
}

/**
 * A command's line, running only while its turn is. The SDK's status says `inProgress` for any call
 * with no answer, so a command whose turn the person stopped read "Running a command" for good; with
 * its turn over and no answer, it was stopped under way (`commandCall`). Except one the computer is
 * holding for the person (`BrowserWaitContext`): it was not stopped, it waits, and runs once they
 * hand back, and the card under it says so.
 */
function CommandLine({
  computerId,
  command,
  result,
}: {
  computerId: string | undefined;
  command: unknown;
  result: string | undefined;
}) {
  const place = useToolPlace();
  const held = useContext(BrowserWaitContext)?.toolCallId;
  const live =
    useContext(TurnInFlightContext) ||
    (held !== undefined && held === place?.toolCallId);
  return (
    <TerminalStep
      computerId={computerId}
      {...commandCall(command, result, live)}
    />
  );
}

/** What a computer tool's render can read back out of its own result. */
type ComputerOutcome = {
  ok?: boolean;
  stopped?: boolean;
  humanHasControl?: boolean;
  entries?: unknown[];
  refused?: boolean;
  /** Handed to the person, who did it themselves. Done, and not by the Bot. */
  doneByPerson?: boolean;
  /** The person said no to it. */
  declined?: boolean;
  reason?: string;
  staleRefs?: boolean;
  /** The computer was still starting and the call was not performed. */
  starting?: boolean;
  elements?: unknown[];
  element?: { role?: string; name?: string };
  /** What a shell call reports back, so the line can show the output rather than only the command. */
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  /** The far side cut the output short, or stopped the command. */
  truncated?: boolean;
  timedOut?: boolean;
  /** A file write. The size, never what was written. */
  bytes?: number;
  /** A file read. Named `text` on the way back and `contents` on the way in. */
  text?: string;
  /** Where a navigation landed, which is what a finished turn's screen tile remembers. */
  url?: string;
  title?: string;
};

/**
 * Read the SDK-render result string so the transcript can distinguish success, refusal, failure and
 * a step the person did themselves.
 *
 * The Activity pane's reader, so the line and the pane beside it say the same thing. This one read a
 * sentence (the server's answer for a step that was declined or not carried out) as an empty success,
 * and the line said "Ran a command ... It printed nothing." beside a pane that said "You declined it."
 */
function outcomeOf(result: string | undefined): ComputerOutcome {
  return (readOutcome(result) ?? {}) as ComputerOutcome;
}

/**
 * The label of the element an action touched, as the gateway resolved it server-side.
 *
 * Not taken from the model's arguments: those carry only a ref. The server looked the element up in
 * the snapshot it took itself, which is the same value it wrote to the audit trail, so the transcript
 * and the audit row name the thing identically.
 */
function labelOf(result: string | undefined): string | undefined {
  const element = (outcomeOf(result) as { element?: { name?: unknown } })
    .element;
  const name = element?.name;
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}

/**
 * A compact transcript line that distinguishes policy refusals from ordinary failures.
 */
function ActionLine({
  label,
  attempted,
  detail,
  running,
  refused,
  failed,
  failedLabel,
  notYet,
  byYou,
}: {
  label: string;
  /** What was tried, said when the step was refused. See `ToolLine`. */
  attempted?: string;
  /** What a failed step says instead of "<label>, didn't work". See `ToolLine`. */
  failedLabel?: string;
  detail?: string;
  running?: boolean;
  /** A policy or a boundary said no. Final: nothing the Bot does differently will help. */
  refused?: boolean;
  /** It was permitted and did not work. A different request might. */
  failed?: boolean;
  /** The computer was still starting, so nothing was done yet. See `stillStarting`. */
  notYet?: boolean;
  /** It was handed to the person, who did it themselves. See `ToolLine`. */
  byYou?: boolean;
}) {
  return (
    <ToolLine
      attempted={attempted}
      byYou={byYou}
      detail={notYet ? STILL_STARTING_DETAIL : detail}
      failed={failed}
      failedLabel={failedLabel}
      label={label}
      notYet={notYet}
      refused={refused}
      running={running}
    />
  );
}

/**
 * What a refused step's line says after its words: what it was aimed at, then why it did not
 * happen, as one phrase ("notes.txt · You declined it."). The target alone hid the reason; the reason
 * alone hid which file or field it was.
 */
function refusedDetail(target: string | undefined, outcome: ComputerOutcome) {
  const reason = outcomeForPerson(String(outcome.reason ?? ""));
  return [target, reason].filter(Boolean).join(" · ");
}

/**
 * A file that was not sent: the server's sentence already names the file ("budget.xlsx can't be
 * sent. ..."), so the line leads with it rather than saying the name twice in a narrow column.
 */
function sendRefusedDetail(path: string | undefined, outcome: ComputerOutcome) {
  const reason = outcomeForPerson(String(outcome.reason ?? ""));
  const name = path?.split("/").pop();
  return name && reason.includes(name) ? reason : refusedDetail(path, outcome);
}

/** Whether a result is an ordinary failure rather than a refusal, so the two can render differently. */
function didNotWork(outcome: ComputerOutcome): boolean {
  return (
    outcome.ok === false &&
    outcome.refused !== true &&
    outcome.starting !== true
  );
}

/**
 * Whether a call came back because the computer was still starting, and so did nothing.
 *
 * Not a failure, and not drawn as one. A cold start can outlast the server's wait, and when it does
 * the call is turned away before anything reaches the computer. Drawn as "didn't work" in the warning colour, it
 * read as a broken computer during the one minute every first start takes.
 */
function stillStarting(outcome: ComputerOutcome): boolean {
  return outcome.ok === false && outcome.starting === true;
}

/** Whether the step was handed to the person and they did it themselves, so the Bot did not. */
function byPerson(outcome: ComputerOutcome): boolean {
  return outcome.doneByPerson === true;
}

/** The site a navigation was asked to open, as its line names it: "x.com", not the whole address. */
function siteOf(url: unknown): string | undefined {
  if (typeof url !== "string" || !url.trim()) return undefined;
  try {
    return new URL(url.trim()).hostname.replace(/^www\./, "") || url.trim();
  } catch {
    return url.trim();
  }
}

/**
 * A navigation in the conversation: the screen while it runs, and the page it opened once it is over.
 *
 * ONE LINE, NOT A SCREEN, FOR A NAVIGATION THAT OPENED NOTHING. Refused by a boundary, failed,
 * stopped, or turned away by a computer still starting, it has no page to show, and its screen used
 * to stay on as a grey box the width of the conversation saying only "This turn did not open a page."
 * It is drawn as every other step that did not happen is drawn: "Blocked: Open x.com", in the words
 * and colours of the lines around it. A step with nothing to report yet, such as one held for the
 * person's approval, draws nothing here: its approval card says what it is waiting for.
 */
function NavigationStep({
  computerId,
  url,
  result,
  status,
  toolCallId,
}: {
  computerId: string;
  /** The address the Bot asked for, as it wrote it. */
  url: unknown;
  result: string | undefined;
  status: string;
  toolCallId: string | undefined;
}) {
  /*
   * A RESULT IS WHAT MAKES A TURN OVER, not the status.
   *
   * A restored tool call arrives with its result already in hand and a status that is briefly
   * something other than complete, so keying on the status alone made every reopened turn look
   * like one still running: the tile polled the live screen, put today's page under yesterday's
   * answer, and only then restored the frame it should have shown from the start.
   */
  const finished = status === "complete" || result !== undefined;
  const said = finished ? readOutcome(result) : null;
  const outcome = (said ?? {}) as ComputerOutcome;
  /*
   * The page this turn left open, so reopening the conversation shows what it browsed rather than
   * what the Bot has open now. Only once the turn is finished: while it runs, the live frames are
   * its own.
   */
  const page =
    typeof outcome.url === "string"
      ? {
          url: outcome.url,
          ...(typeof outcome.title === "string"
            ? { title: outcome.title }
            : {}),
        }
      : undefined;

  if (finished && !page) {
    if (!said) return null;
    return (
      <ActionLine
        label="Opened"
        attempted="Open"
        /*
         * The site alone, even for a refusal. The Bot's answer right after says why it could not go,
         * and a boundary's reason is the sentence written for the model, rule and all.
         */
        detail={siteOf(url)}
        refused={outcome.refused === true}
        failed={didNotWork(outcome)}
        notYet={stillStarting(outcome)}
        byYou={byPerson(outcome)}
      />
    );
  }

  return (
    <div className="my-2">
      <ComputerView
        computerId={computerId}
        active={!finished}
        /*
         * FINISHED, NOT "GOT SOMEWHERE". The tile used to count a turn as history only once it had a
         * page, so a navigation that was refused, failed or stopped never settled: it kept polling
         * the live screen under a turn that was over, and offered control of it.
         */
        finished={finished}
        {...(page ? { page } : {})}
        {...(toolCallId ? { toolCallId } : {})}
      />
    </div>
  );
}

/**
 * Who is offered each computer tool: a Bot this person may drive, as far as this deployment's
 * switches allow. Not offered to a Team Bot's teammates, nor where a switch would refuse it; see
 * `computerToolsOffered`. Asked of the Bot whose run it is, never the one on screen (`bot-offer.ts`).
 */
const OFFERED: Readonly<Record<string, OfferRule>> = {
  computer_navigate: offeredNavigate,
  computer_read: offeredBrowser,
  computer_snapshot: offeredBrowser,
  computer_type: offeredBrowser,
  computer_click: offeredBrowser,
  computer_key: offeredBrowser,
  computer_request_secret: offeredBrowser,
  // Audit bookkeeping rather than a computer action, so it answers only the first question.
  report_refusal: offeredDrivable,
  computer_request_help: offeredBrowser,
  computer_list_files: offeredComputer,
  computer_read_file: offeredComputer,
  computer_run_command: offeredComputer,
  computer_write_file: offeredComputer,
  [SEND_FILE_TOOL]: offeredComputer,
  computer_scroll: offeredBrowser,
  // The browser's own log, read: offered with the browser, as reading its page is.
  [BROWSER_LOG_TOOL.console]: offeredBrowser,
  [BROWSER_LOG_TOOL.network]: offeredBrowser,
  [BROWSER_LOG_TOOL.request]: offeredBrowser,
};

export function ComputerTools() {
  /*
   * WHOSE COMPUTER, ASKED TWO WAYS. A handler acts for the Bot that made the call, which a turn the
   * person walked away from keeps making while another screen, or another Bot, is in front of them;
   * acting on the screen's Bot there opened pages and ran commands on the wrong computer. A renderer
   * draws a call in the conversation on screen, whose Bot is the screen's, so it reads the holder.
   */
  const botOf = useBotOfCall();
  const bot = useActiveBotHolder();
  useOfferedTo(OFFERED);

  useFrontendTool({
    name: "computer_navigate",
    description:
      "Open a web page on your own computer so the person can watch. Use this when asked to open, " +
      "visit or read a particular website. It is not a web search: never open a search engine with " +
      "it to look something up. Returns the page title and its readable text, so answer from what " +
      "comes back rather than telling the person to go and look.",
    parameters: z.object({
      url: z.string().describe("Full web address to open, including https://"),
    }),
    handler: async (
      { url }: { url: string },
      // Context is optional in the SDK.
      { signal, toolCall, agent }: ToolCallContext = {},
    ) => {
      const computerId = botOf(agent);
      const result = await runNavigation(
        computerId,
        url,
        toolCall?.id,
        signal,
        agent?.threadId,
      );
      if (result.ok) noteBrowsed(computerId);
      return result;
    },
    render: ({ args, result, status, toolCallId }) => (
      <NavigationStep
        computerId={bot.current}
        url={args?.url}
        result={result}
        status={status}
        toolCallId={toolCallId}
      />
    ),
  });

  useFrontendTool({
    name: "computer_read",
    description:
      "Read the page currently open on your computer, without opening anything. Use this after you " +
      "click something that changes the page, such as submitting a form, to find out what it now says.",
    parameters: z.object({}),
    handler: async (
      _input: Record<string, never>,
      { signal, toolCall, agent }: ToolCallContext = {},
    ) =>
      runBrowserRead(
        botOf(agent),
        "/read",
        toolCall?.id,
        signal,
        agent?.threadId,
      ),
    render: () => null,
  });

  useFrontendTool({
    name: "computer_snapshot",
    description:
      "List the things on the current page you can act on: fields, buttons, links and checkboxes, " +
      "each with a ref, its label and its current value. Call this BEFORE clicking or typing, and " +
      "use the refs it returns. Always send back the snapshotId it gives you. If an action reports " +
      "that your refs are stale, the page changed: call this again and use the new refs.",
    parameters: z.object({}),
    handler: async (
      _input: Record<string, never>,
      { signal, toolCall, agent }: ToolCallContext = {},
    ) =>
      runBrowserRead(
        botOf(agent),
        "/snapshot",
        toolCall?.id,
        signal,
        agent?.threadId,
      ),
    // Snapshot renders a count only; navigate owns the screen view.
    render: ({ result, status }) => {
      const outcome = outcomeOf(result);
      const elements = Array.isArray(outcome.elements) ? outcome.elements : [];
      return (
        <ActionLine
          running={status !== "complete"}
          label="Read the page"
          detail={
            elements.length
              ? `${elements.length} thing${elements.length === 1 ? "" : "s"} it can act on`
              : undefined
          }
        />
      );
    },
  });

  useFrontendTool({
    name: "computer_type",
    description:
      "Enter text into a field on the page. Give the ref of the field from your most recent " +
      "snapshot and the snapshotId it came from. This replaces whatever the field already contains. " +
      "Set submit to true to press Enter afterwards.",
    parameters: z.object({
      ref: z
        .string()
        .describe("Ref of the field, from your most recent snapshot"),
      snapshotId: z.number().describe("The snapshotId that ref came from"),
      text: z.string().describe("The text to enter"),
      submit: z
        .boolean()
        .optional()
        .describe("Press Enter after typing, to submit a single-field form"),
    }),
    handler: async (
      input: {
        ref: string;
        snapshotId: number;
        text: string;
        submit?: boolean;
      },
      { signal, agent, toolCall }: ToolCallContext = {},
    ) =>
      callComputer(
        botOf(agent),
        "/type",
        {
          method: "POST",
          body: input,
          step: stepOf({ agent, toolCall }),
        },
        signal,
      ),
    render: ({ args, result, status }) => (
      <ActionLine
        running={status !== "complete"}
        label="Filled in"
        attempted="Fill in"
        detail={(() => {
          // Never show typed values; identify only the target field.
          const field =
            labelOf(result) ??
            (typeof args?.ref === "string" ? args.ref : undefined);
          return outcomeOf(result).refused === true
            ? refusedDetail(field, outcomeOf(result))
            : field;
        })()}
        refused={outcomeOf(result).refused === true}
        failed={didNotWork(outcomeOf(result))}
        notYet={stillStarting(outcomeOf(result))}
        byYou={byPerson(outcomeOf(result))}
      />
    ),
  });

  useFrontendTool({
    name: "computer_click",
    description:
      "Click something on the page: a button, a link, a checkbox or a radio option. Give the ref " +
      "from your most recent snapshot and the snapshotId it came from.",
    parameters: z.object({
      ref: z
        .string()
        .describe(
          "Ref of the element to click, from your most recent snapshot",
        ),
      snapshotId: z.number().describe("The snapshotId that ref came from"),
    }),
    handler: async (
      input: { ref: string; snapshotId: number },
      { signal, agent, toolCall }: ToolCallContext = {},
    ) =>
      callComputer(
        botOf(agent),
        "/click",
        {
          method: "POST",
          body: input,
          step: stepOf({ agent, toolCall }),
        },
        signal,
      ),
    render: ({ args, result, status }) => {
      const outcome = outcomeOf(result);
      return (
        <ActionLine
          running={status !== "complete"}
          label="Clicked"
          attempted="Click"
          detail={
            // A refusal names the element only by the label the server resolved, never its ref.
            outcome.refused === true
              ? refusedDetail(labelOf(result), outcome)
              : (labelOf(result) ??
                (typeof args?.ref === "string" ? args.ref : undefined))
          }
          refused={outcome.refused === true}
          failed={didNotWork(outcome)}
          notYet={stillStarting(outcome)}
          byYou={byPerson(outcome)}
        />
      );
    },
  });

  useFrontendTool({
    name: "computer_key",
    description:
      "Press a key, such as Enter, Tab or Escape. Give a ref to press it while a particular field " +
      "is focused, or omit the ref to press it on the page.",
    parameters: z.object({
      key: z.string().describe("Key name, such as Enter, Tab or Escape"),
      ref: z.string().optional().describe("Optional ref to press the key on"),
      snapshotId: z
        .number()
        .optional()
        .describe("The snapshotId the ref came from, required if ref is given"),
    }),
    handler: async (
      input: {
        key: string;
        ref?: string;
        snapshotId?: number;
      },
      { signal, agent, toolCall }: ToolCallContext = {},
    ) =>
      callComputer(
        botOf(agent),
        "/key",
        {
          method: "POST",
          body: input,
          step: stepOf({ agent, toolCall }),
        },
        signal,
      ),
    render: ({ args, result, status }) => (
      <ActionLine
        running={status !== "complete"}
        label="Pressed"
        attempted="Press"
        detail={
          outcomeOf(result).refused === true
            ? refusedDetail(
                typeof args?.key === "string" ? args.key : undefined,
                outcomeOf(result),
              )
            : typeof args?.key === "string"
              ? args.key
              : undefined
        }
        refused={outcomeOf(result).refused === true}
        failed={didNotWork(outcomeOf(result))}
        notYet={stillStarting(outcomeOf(result))}
        byYou={byPerson(outcomeOf(result))}
      />
    ),
  });

  useFrontendTool({
    name: "computer_request_secret",
    description:
      "Ask the person for a single value you must not be told: a one-time code, a card number. " +
      "Not for a sign-in's password unless the person asked for the masked box: otherwise, on a " +
      "sign-in page, call computer_request_sign_in instead, if you hold it. " +
      `${SECRET_FIELD_BY_REF} Add a short label for what you need. ` +
      "They type it into a masked box that goes straight to the page. " +
      "You will never see the value, and you must not ask for it any other way. Prefer this over a " +
      "full takeover when you only need one field filled in, unless the person asked to type it " +
      "themselves or to take over the browser: then call computer_request_help instead. The value is " +
      "only TYPED into the field: if the form needs submitting, do that yourself afterwards with " +
      "computer_click.",
    parameters: z.object({
      label: z
        .string()
        .describe(
          "What you need, in a few words, e.g. 'the code sent to your phone'",
        ),
      ref: z
        .string()
        .describe(
          "Ref of the field it goes in, from your most recent snapshot",
        ),
      snapshotId: z.number().describe("The snapshotId that ref came from"),
    }),
    handler: async (
      input: { label: string; ref: string; snapshotId: number },
      { signal, agent, toolCall }: ToolCallContext = {},
    ) => {
      const botId = botOf(agent);
      const asked = await callComputer(
        botId,
        "/control/secret",
        {
          method: "POST",
          body: input,
          step: stepOf({ agent, toolCall }),
        },
        signal,
      );
      if (!asked.ok) return asked;

      // Over when this request is, and answered only if the computer says its value was typed
      // (`secretAnswer`). The value never returns to the model.
      const id =
        typeof asked.secretId === "string" ? asked.secretId : undefined;
      const seen: { last: ControlState | null } = { last: null };
      const outcome = await waitForSecret(
        botId,
        (state) => {
          seen.last = state;
          return secretRequestOver(id, state);
        },
        signal,
      );
      return secretAnswer(input.label, id, outcome, seen.last);
    },
    // Rendered by ComputerView as a masked prompt.
    render: () => null,
  });

  /** Self-reported model declines: audit evidence, not an enforcement control. */
  useFrontendTool({
    name: "report_refusal",
    description:
      "Record that you DECLINED something you were asked to do, because it looked unsafe, was outside " +
      "what you are for, or you judged you should not. Call this whenever you say no to a request, in " +
      "addition to telling the person. It changes nothing about your answer; it exists so an " +
      "administrator can see what this Bot is being asked to do. Do not call it when you simply could " +
      "not do something, only when you chose not to.",
    parameters: z.object({
      reason: z
        .string()
        .describe("Why you declined, in one sentence and in your own words"),
      request: z
        .string()
        .optional()
        .describe("What you were asked to do, in a few words"),
    }),
    handler: async (
      input: { reason: string; request?: string },
      { signal, agent }: ToolCallContext = {},
    ) => {
      try {
        await reportBotDecline(
          organizationId(),
          botOf(agent),
          {
            reason: input.reason,
            ...(input.request !== undefined ? { request: input.request } : {}),
          },
          { "Idempotency-Key": idempotencyKey() },
          { signal },
        );
        return "Recorded. Now tell the person what you decided and why.";
      } catch {
        // Audit bookkeeping must not prevent the Bot from answering.
        return "That could not be recorded. Tell the person what you decided anyway.";
      }
    },
    render: () => null,
  });

  useFrontendTool({
    name: "computer_request_help",
    description:
      "Ask the person to take control of your computer and do something you cannot: enter a one-time " +
      "code, use a passkey, or clear a CAPTCHA. What the person asks for comes first: call " +
      "this whenever they ask to take over the browser, or say they will sign in or type something " +
      "into it themselves, on any page, a sign-in page included. For a sign-in the person has not " +
      "said they will handle themselves, call computer_request_sign_in instead, if you hold it: its " +
      "private form offers a saved login, typing one in once, or taking over. Say specifically what " +
      "you need done. They will drive the browser themselves and hand it " +
      "back, and you carry on in the same session. " +
      "Use this INSTEAD of giving up, and instead of ever asking them to type a password to you. " +
      "This call is the only thing that reaches them: until you make it they are not looking at the " +
      "page and have no way to help, so saying you need them to do something, or asking whether they " +
      "would like to proceed, hands over nothing and leaves the page where it is. " +
      "A person who asks for the browser is asking for the browser, not for the sign-in form or " +
      "computer_request_secret.",
    parameters: z.object({
      reason: z
        .string()
        .describe(
          "What you need the person to do, in one sentence, e.g. 'This page is asking for a code sent to your phone.'",
        ),
    }),
    handler: async (
      input: { reason: string },
      { signal, toolCall, agent }: ToolCallContext = {},
    ) =>
      runHelpRequest(
        botOf(agent),
        input.reason,
        toolCall?.id,
        signal,
        agent?.threadId,
      ),
    // The Bot's screen with the wheel while the request is open, then a line saying what was asked and what came of it.
    render: ({ args, result, toolCallId }) => (
      <HelpRequestCard
        botId={bot.current}
        reason={typeof args?.reason === "string" ? args.reason : undefined}
        result={result}
        toolCallId={toolCallId}
      />
    ),
  });

  useFrontendTool({
    name: "computer_list_files",
    description:
      "List what is in your workspace: every file and folder you have saved, with sizes. Call this " +
      "FIRST when you are asked what files you have, or before reading a file whose exact name you " +
      "are not sure of. Never guess a filename.",
    parameters: z.object({
      path: z
        .string()
        .optional()
        .describe("Optional folder to list. Omit for the whole workspace."),
    }),
    // Activity is read from the conversation this answer lands in: see `useConversationActivity`.
    handler: async (
      input: { path?: string },
      { agent, toolCall }: ToolCallContext = {},
    ) =>
      callComputer(botOf(agent), "/files/list", {
        method: "POST",
        body: input ?? {},
        step: stepOf({ agent, toolCall }),
      }),
    render: ({ result, status }) => {
      const outcome = outcomeOf(result);
      const entries = Array.isArray(outcome.entries) ? outcome.entries : [];
      return (
        <ActionLine
          running={status !== "complete"}
          label="Listed files"
          attempted="List files"
          detail={
            outcome.refused === true || didNotWork(outcome)
              ? outcomeForPerson(String(outcome.reason ?? ""))
              : byPerson(outcome)
                ? undefined
                : entries.length
                  ? `${entries.length} item${entries.length === 1 ? "" : "s"} in the workspace`
                  : "nothing saved yet"
          }
          refused={outcome.refused === true}
          failed={didNotWork(outcome)}
          notYet={stillStarting(outcome)}
          byYou={byPerson(outcome)}
        />
      );
    },
  });

  useFrontendTool({
    name: "computer_read_file",
    description:
      "Read a file you saved earlier in your own workspace. Paths are relative to your workspace, " +
      "such as notes.md or reports/august.csv. Your workspace survives between conversations, so use " +
      "this to pick up notes you made before.",
    parameters: z.object({
      path: z
        .string()
        .describe("Path relative to your workspace, such as notes.md"),
    }),
    handler: async (
      input: { path: string },
      { agent, toolCall }: ToolCallContext = {},
    ) =>
      callComputer(botOf(agent), "/files/read", {
        method: "POST",
        body: input,
        step: stepOf({ agent, toolCall }),
      }),
    render: ({ args, result, status }) => {
      const outcome = outcomeOf(result);
      return (
        <ActionLine
          running={status !== "complete"}
          label="Read file"
          attempted="Read file"
          detail={
            outcome.refused === true
              ? refusedDetail(
                  typeof args?.path === "string" ? args.path : undefined,
                  outcome,
                )
              : typeof args?.path === "string"
                ? args.path
                : undefined
          }
          refused={outcome.refused === true}
          failed={didNotWork(outcome)}
          notYet={stillStarting(outcome)}
          byYou={byPerson(outcome)}
        />
      );
    },
  });

  useFrontendTool({
    name: "computer_run_command",
    description:
      "Run a shell command on your own computer. Use this for anything the browser cannot do: " +
      "installing a tool you need, processing a file you saved, running a script. The working " +
      "directory is your workspace, so paths are relative to it and files you write here are the " +
      "same ones the file tools see. Commands run in bash, so pipes and && work. Long output is " +
      "truncated from the start, and a command that runs too long is stopped. " +
      "Installed: Python 3 (`python3`) with pip, openpyxl, pandas, python-docx, python-pptx, " +
      "XlsxWriter, matplotlib, pypdf, pdfplumber and reportlab; Node.js and Bun with pptxgenjs, " +
      "docx and playwright, which a script loads from any directory with require or import, no " +
      "npm install needed; LibreOffice (`soffice`); curl, unzip and the usual Linux tools. For a " +
      "real file: .xlsx with XlsxWriter or openpyxl, .pptx with pptxgenjs or python-pptx, .docx " +
      "with docx or python-docx, and a PDF or PNG of a web page with Playwright, launched as " +
      '`chromium.launch({ channel: "chromium" })` because that is the installed browser; never ' +
      "run `playwright install`. Check a file you made by opening it again with the library that " +
      "reads it, or with `soffice --headless --convert-to pdf <file>`, which also calculates its " +
      "formulas. `pip install <package>` adds a Python package. " +
      "For package installation, check `id -u` first. As root (0), use " +
      "`apt-get update && apt-get install -y <package>` directly; otherwise use " +
      "`sudo openbot-apt update && sudo openbot-apt install <package>`, which takes package " +
      "names and nothing else, not `sudo apt-get`. If installation is refused, say so rather " +
      "than retrying.",
    parameters: z.object({
      command: z
        .string()
        .describe(
          "The command to run, such as: apt-get install -y jq (as root)",
        ),
    }),
    /*
     * NOT WHERE ACTIVITY IS RECORDED, though it once was. A command is a change, and the approval
     * wrapper sends a change to the server's gate without calling this at all: the gate runs it and
     * answers, or runs it after a person allows it and continues the conversation itself. Recorded
     * here, the pane beside the screen stayed empty while a Bot ran command after command. Every one
     * of those paths ends with the answer in the conversation, which is what the pane reads; see
     * `useConversationActivity`.
     */
    handler: async (
      input: { command: string },
      { signal, agent, toolCall }: ToolCallContext = {},
    ) =>
      callComputer(
        botOf(agent),
        "/exec",
        { method: "POST", body: input, step: stepOf({ agent, toolCall }) },
        signal,
      ),
    /*
     * One line saying what ran, folded like every step of a Bot's work, which opens to a terminal
     * block: the prompt and the command, the end of what it printed (the rest folds away), and how
     * it exited, clicking through to the live terminal in the Computer panel. This ran on a machine
     * holding somebody's logins, so what it printed is always reachable here rather than taken on
     * the model's word. Beside other steps it is one row of their folded line (`ToolActivity`).
     */
    render: ({ args, result }) => (
      <CommandLine
        command={args?.command}
        computerId={bot.current}
        result={result}
      />
    ),
  });

  useFrontendTool({
    name: "computer_write_file",
    description:
      "Save a file in your own workspace so you still have it later. Paths are relative to your " +
      "workspace and folders are created as needed. Set append to true to add to the end of an " +
      "existing file rather than replacing it. Text only.",
    parameters: z.object({
      path: z
        .string()
        .describe(
          "Path relative to your workspace, such as reports/august.csv",
        ),
      contents: z.string().describe("The text to save"),
      append: z
        .boolean()
        .optional()
        .describe("Add to the end of the file instead of replacing it"),
    }),
    handler: async (
      input: {
        path: string;
        contents: string;
        append?: boolean;
      },
      { agent, toolCall }: ToolCallContext = {},
    ) =>
      callComputer(botOf(agent), "/files/write", {
        method: "POST",
        body: input,
        step: stepOf({ agent, toolCall }),
      }),
    render: ({ args, result, status }) => {
      const outcome = outcomeOf(result);
      return (
        <ActionLine
          running={status !== "complete"}
          // The words the approval card and Activity use for the same action.
          label={args?.append === true ? "Added to a file" : "Saved a file"}
          attempted={args?.append === true ? "Add to a file" : "Save a file"}
          // Not "Saved a file, didn't work": nothing was saved, so the line says so.
          failedLabel={
            args?.append === true
              ? "Didn't add to a file"
              : "Didn't save a file"
          }
          // Show the path, never file contents.
          detail={
            outcome.refused === true
              ? refusedDetail(
                  typeof args?.path === "string" ? args.path : undefined,
                  outcome,
                )
              : typeof args?.path === "string"
                ? args.path
                : undefined
          }
          refused={outcome.refused === true}
          failed={didNotWork(outcome)}
          notYet={stillStarting(outcome)}
          byYou={byPerson(outcome)}
        />
      );
    },
  });

  useFrontendTool({
    name: SEND_FILE_TOOL,
    description: SEND_FILE_TOOL_DESCRIPTION,
    parameters: z.object({
      path: z
        .string()
        .describe(
          "Path of the file relative to your workspace, such as reports/august.pdf",
        ),
    }),
    /*
     * NEVER CALLED IN A CONVERSATION. Sending a file is in the approval wrapper's `writes`, so it
     * always goes to the server's gate with the conversation: the server pulls the file through the
     * governed download, stores it in this conversation and answers with it. This answers only a
     * surface with no conversation to send a file into.
     */
    handler: async () => ({ ok: false, reason: SEND_FILE_NO_CONVERSATION }),
    render: ({ args, result, status }) => {
      const sent = sentFileOf(readOutcome(result));
      if (sent) return <SentFileCard file={sent} />;
      const outcome = outcomeOf(result);
      const path = typeof args?.path === "string" ? args.path : undefined;
      const finished = status === "complete" || result !== undefined;
      return (
        <ActionLine
          running={!finished}
          label={finished ? "Sent a file" : "Sending a file"}
          attempted="Send a file"
          // Not "Sent a file, didn't work": nothing arrived, so the line says so.
          failedLabel="Didn't send a file"
          detail={
            outcome.refused === true || didNotWork(outcome)
              ? sendRefusedDetail(path, outcome)
              : path
          }
          refused={outcome.refused === true}
          failed={didNotWork(outcome)}
          notYet={stillStarting(outcome)}
          byYou={byPerson(outcome)}
        />
      );
    },
  });

  useFrontendTool({
    name: "computer_scroll",
    description:
      "Scroll the page down, or up with a negative amount, to bring more of a long page into view.",
    parameters: z.object({
      deltaY: z
        .number()
        .optional()
        .describe("Pixels to scroll; positive is down. Defaults to 600."),
    }),
    handler: async (
      input: { deltaY?: number },
      { signal, agent, toolCall }: ToolCallContext = {},
    ) =>
      callComputer(
        botOf(agent),
        "/scroll",
        {
          method: "POST",
          body: input,
          step: stepOf({ agent, toolCall }),
        },
        signal,
      ),
    render: ({ result, status }) => (
      <ActionLine
        running={status !== "complete"}
        label="Scrolled"
        attempted="Scroll"
        refused={outcomeOf(result).refused === true}
        failed={didNotWork(outcomeOf(result))}
        notYet={stillStarting(outcomeOf(result))}
        byYou={byPerson(outcomeOf(result))}
      />
    ),
  });

  /*
   * THE BROWSER'S LOG, READ: its console, its requests, one request in detail. Reads, as `computer_read` is: no
   * approval and no wheel. In a person's run the server holds these and answers them for every Bot; the page answers
   * them only where it holds none, from the log the person's Developer tools panel reads (lib/computers/browser-log.ts).
   */
  // Lean, as the server's: only the arguments that earn their place on a Bot's first call.
  const since = z.string().optional().describe(BROWSER_LOG_PARAMETERS.since);

  useFrontendTool({
    // Literal, as every registration's name is: the backend's label guard reads it from here.
    name: "openbot_browser_console_messages",
    description: BROWSER_LOG_DESCRIPTIONS[BROWSER_LOG_TOOL.console],
    parameters: z.object({
      level: z.enum(CONSOLE_LEVELS).optional(),
      since,
    }),
    handler: async (
      input: ConsoleInput,
      { signal, agent }: ToolCallContext = {},
    ) => readConsole(botOf(agent), input ?? {}, signal),
    render: ({ result, status }) => (
      <BrowserLogStep
        result={result}
        status={status}
        tool={BROWSER_LOG_TOOL.console}
      />
    ),
  });

  useFrontendTool({
    name: "openbot_browser_network_requests",
    description: BROWSER_LOG_DESCRIPTIONS[BROWSER_LOG_TOOL.network],
    parameters: z.object({ failedOnly: z.boolean().optional(), since }),
    handler: async (
      input: NetworkInput,
      { signal, agent }: ToolCallContext = {},
    ) => readNetwork(botOf(agent), input ?? {}, signal),
    render: ({ result, status }) => (
      <BrowserLogStep
        result={result}
        status={status}
        tool={BROWSER_LOG_TOOL.network}
      />
    ),
  });

  useFrontendTool({
    name: "openbot_browser_network_request",
    description: BROWSER_LOG_DESCRIPTIONS[BROWSER_LOG_TOOL.request],
    parameters: z.object({
      id: z.string().min(1).describe(BROWSER_LOG_PARAMETERS.id),
      includeBody: z.boolean().optional(),
    }),
    handler: async (
      input: RequestInput,
      { signal, agent }: ToolCallContext = {},
    ) => readRequest(botOf(agent), input, signal),
    render: ({ result, status }) => (
      <BrowserLogStep
        result={result}
        status={status}
        tool={BROWSER_LOG_TOOL.request}
      />
    ),
  });

  return null;
}
