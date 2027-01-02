import { CopilotKitContext } from "@copilotkit/react-core/v2/context";
import { outcomeForPerson } from "@openbot/shared/approval-outcomes";
import {
  readAnotherAccountPrompt,
  readConnectPrompt,
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
import { READ_ATTACHMENT_TOOL } from "@openbot/shared/read-attachment";
import {
  READ_RESULT_PART,
  withoutPartNote,
} from "@openbot/shared/read-result-part";
import { RECALL_EARLIER_RESULTS } from "@openbot/shared/recall-earlier-results";
import { researchRoleOfTool } from "@openbot/shared/research";
import { isSendFileTool } from "@openbot/shared/send-file";
import {
  readSubagentResult,
  SUBAGENT_TOOL,
  type SubagentResult,
} from "@openbot/shared/subagent";
import {
  type SubtaskEnding,
  type SubtaskEndingKind,
  subtaskEnding,
} from "@openbot/shared/subtask-ending";
import {
  answersTheModel,
  connectorName,
  ownToolAttempt,
  ownToolFailedLabel,
  ownToolLabel,
  readToolName,
} from "@openbot/shared/tool-name";
import { SEARCH_TOOLS, toolsFound } from "@openbot/shared/tool-search";
import { WEB_FETCH_TOOL } from "@openbot/shared/web-fetch";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { PendingApprovals } from "@/components/approvals/inline-approval";
import { BrowserWaitFor } from "@/components/computer/help-request-card";
import {
  commandCall,
  commandStepWords,
  STILL_STARTING_DETAIL,
  TerminalBlock,
} from "@/components/computer/terminal-block";
import { TurnInFlightContext } from "@/components/gallery/streaming";
import {
  IconChevronRight,
  IconFilePlus,
  IconFileText,
  IconFolder,
  IconPlug,
  IconSearch,
  IconSend,
  IconSubtask,
  IconTerminal2,
  IconTool,
  IconWorld,
} from "@/components/icons";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { hasSettingsToolCard } from "@/components/settings-tools/carded-names";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useOverflows } from "@/hooks/use-overflows";
import { appsQueryOptions } from "@/lib/apps/queries";
import { readOutcome } from "@/lib/computers/activity";
import { useActiveBotHolder, useDeclaredBotId } from "@/lib/copilot/active-bot";
import { codingLook, foreignCodingCall } from "@/lib/copilot/coding-calls";
import { reportComputerActivity } from "@/lib/copilot/computer-activity";
import { readBackWhenCut } from "@/lib/copilot/live-window";
import {
  type FolderNames,
  FolderNamesContext,
  folderStepBody,
  folderStepSubject,
} from "@/lib/folders/folder-steps";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
} from "@/lib/markdown";
import { ownStepBody } from "@/lib/plugins/own-step-words";
import {
  pageReadName,
  RESEARCH_RESULTS_LABELS,
  type ResearchSource,
  readResearchSources,
} from "@/lib/plugins/research-results";
import {
  asText,
  CUT_OFF_SENTENCE,
  cutOffStep,
  desktopStepEnding,
  forDisplay,
  HELD_FOR_CHECK_SENTENCE,
  heldForCheck,
  REFUSAL_MARKER,
  refusalOf,
  toolResultFailed,
  UNOFFERED_TOOL_SENTENCE,
  unofferedTool,
} from "@/lib/plugins/tool-result";
import { SKIPPED_STEP_WORDS, skippedStep } from "@/lib/requests/skipped-step";
import { readTeamBotConsent } from "@/lib/team-bots";
import { queryClient as appQueryClient } from "@/query-client";
import {
  awaitingFreshLook,
  browserStepDetails,
  isBrowserStep,
} from "./browser-activity";
import type { VisibleChatItem } from "./chat-messages";
import { codingOutcome, lookStep } from "./coding-tool-cards";
import {
  type CutOffWord,
  cutOffSentence,
  cutOffStatus,
  useCutOffWord,
} from "./cut-off-word";
import { ResearchResults } from "./research-results";
import { SubtaskLiveLine, SubtaskStep } from "./subtask-step";
import { ToolLine, useDrawnOnceOpened } from "./tool-line";

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/** Adjacent things a Bot did, drawn as one line that opens to each of them. */
export type ToolGroup = {
  kind: "tools";
  id: string;
  steps: ToolItem[];
};
export type TranscriptItem = VisibleChatItem | ToolGroup;

/**
 * Fold adjacent tool calls into one row, so a reply that searched, read two pages and checked Drive
 * reads as one thing the Bot did rather than four lines before the answer.
 *
 * Only calls drawn as a plain line are folded: browser steps, connector (MCP) tools, and any other
 * tool the app has no component for, such as an external agent's `run_command`. A tool the app draws
 * itself, a chart or a request for help, stays where it is, and so does a refusal that asks the
 * person to connect their own account, because a question for the person must never sit behind a
 * disclosure.
 *
 * A coding harness's reads and searches fold too, though the app draws them, because Claude Code
 * folds them: a run of Read, Grep, Glob and plain `ls`, `cat` or `grep` commands is one line saying
 * "Read 3 files and searched for 2 patterns" (its changelog, 2.1.0 to 2.1.89). Its edits, writes,
 * other commands and plan keep their own rows, as they do there. A single call on its own keeps its
 * own line, but one browser step, or one step on an app, is drawn as a group from the start, so the
 * row does not change shape when the second step arrives (`drawnAsSteps`, chat-transcript.tsx).
 *
 * `isDrawn` says which tools the app draws itself; the transcript reads it from `useDrawnTool`.
 *
 * EVERY RUN IS A GROUP, A RUN OF ONE INCLUDED, AND KEEPS ITS ROW ID FOR ITS WHOLE LIFE. A lone call
 * used to be its own `tool` row and became a `tools` row when a second call arrived, under the same
 * key but a different tree, so React tore the row down and rebuilt it and its entrance replayed. A
 * group took its first step's id, so when that step turned out to ask the person something and left,
 * the group's id changed and it was rebuilt again. Now the transcript draws a group of one as the
 * line it always was, inside the one row type, and `rowIds` remembers which row each step was drawn
 * in: a run reuses the row of the first of its steps no earlier run in this pass has claimed. Group
 * ids carry a `group:` prefix, so they can never collide with a single row's id.
 */
export function groupToolSteps(
  items: readonly VisibleChatItem[],
  isDrawn: (name: string) => boolean,
  rowIds: Map<string, string> = new Map(),
): TranscriptItem[] {
  const segments: (VisibleChatItem | ToolItem[])[] = [];
  let run: ToolItem[] = [];
  const close = () => {
    if (run.length > 0) segments.push(run);
    run = [];
  };
  for (const item of items) {
    // Nothing happened, and the Bot looks and goes again: not a step to show (`awaitingFreshLook`).
    if (item.kind === "tool" && awaitingFreshLook(item)) continue;
    if (item.kind === "tool" && foldable(item, isDrawn)) {
      /*
       * SUBTASKS RUN IN A ROW OF THEIR OWN. A subtask works for minutes, with steps of its own, and
       * the person follows it and steps into it; folded into a run's line with a search and two app
       * calls it was a line of progress under that line that couldn't be opened. Subtasks the Bot
       * starts together are one row of their own (`SubtaskRows`); its other steps are another.
       */
      const [head] = run;
      if (head && isSubtaskCall(head) !== isSubtaskCall(item)) close();
      run.push(item);
      continue;
    }
    close();
    segments.push(item);
  }
  close();

  // Runs claim their rows first, so a group keeps its row when its first step leaves it...
  const claimed = new Set<string>();
  const runIds = new Map<ToolItem[], string>();
  for (const segment of segments) {
    if (!Array.isArray(segment)) continue;
    const [first] = segment;
    if (!first) continue;
    const kept = segment
      .map((step) => rowIds.get(step.id))
      .find((id) => id !== undefined && !claimed.has(id));
    const id = kept ?? `group:${first.id}`;
    claimed.add(id);
    runIds.set(segment, id);
    for (const step of segment) rowIds.set(step.id, id);
  }

  // ...and a lone call that stops folding (its answer asks the person) keeps the row it had.
  return segments.map((segment): TranscriptItem => {
    if (Array.isArray(segment)) {
      return {
        kind: "tools",
        id: runIds.get(segment) ?? "",
        steps: segment,
      };
    }
    if (segment.kind !== "tool") return segment;
    const previous = rowIds.get(segment.id);
    if (previous === undefined || claimed.has(previous)) return segment;
    claimed.add(previous);
    return { ...segment, id: previous };
  });
}

/**
 * The work a Bot does on its computer behind the screen: commands, and the files in its workspace.
 *
 * FOLDED WITH THE REST OF ITS WORK, though the app draws each one. A Bot that ran three commands,
 * read a file and saved another put five lines between the question and the answer, each its own
 * fold. Beside other steps they are rows of the one line that holds them all ("Ran 3 commands and
 * saved a file"), and a command's row opens to its terminal block as its own line did. The Computer
 * panel beside the conversation still shows all of it as it happens.
 *
 * Keyed on the tool, so a connected AG-UI Bot's command folds exactly as a built-in one's does: they
 * call the same tools. Sending a file is left out: the file is for the person, and stays in view.
 */
const COMPUTER_WORK: ReadonlySet<string> = new Set([
  "computer_run_command",
  "computer_list_files",
  "computer_read_file",
  "computer_write_file",
]);

/**
 * A send that delivered nothing: answered, and not with a file.
 *
 * FOLDED WITH THE WORK AROUND IT, as a failed command is. FOUND IN DOGFOODING: a Bot drew a picture
 * with code, sent it before the file was written ("There's no file at out/kite.png in the
 * workspace"), tried an absolute path ("/app/out/kite.png isn't a file in the workspace"), wrote the
 * file and sent it. The two misses stood as amber and red lines of their own between its commands,
 * right above the file that did arrive, and read as the request having failed. Claude Code and
 * ChatGPT keep a step that was tried and tried again inside the one line of work ("Ran 3 commands",
 * "Worked for 20s"); so here a send that sent nothing is a row of that line and one of its issues,
 * and only a file that arrived is a card in view.
 *
 * A send still under way, or held for the person's approval, has no answer yet and keeps its own
 * line, so an approval never sits behind a fold. A send on its own is still drawn as its own line.
 */
function sentNothing(item: ToolItem): boolean {
  // From the Bot's computer (`computer_send_file`), or by its contents (`send_file`).
  if (!isSendFileTool(item.toolCall.function.name)) return false;
  return readOutcome(item.result)?.ok === false;
}

function foldable(item: ToolItem, isDrawn: (name: string) => boolean): boolean {
  if (isBrowserStep(item)) return true;
  const name = item.toolCall.function.name;
  if (COMPUTER_WORK.has(name)) return true;
  if (sentNothing(item)) return true;
  const args = item.toolCall.function.arguments;
  if (codingLook(name, args) !== null) return true;
  /*
   * A subtask is work, like a search, so it folds into the same line. It used to be drawn as a card
   * of its own, task and answer and steps, and a Bot that started three of them beside a search put
   * five boxes between a question and its answer. Its row opens to all of that instead.
   */
  if (name === SUBAGENT_TOOL) return true;
  // Another harness's tool under one of Claude Code's names is not drawn as Claude Code's.
  if (
    !name.startsWith("mcp__") &&
    isDrawn(name) &&
    !foreignCodingCall(name, args)
  )
    return false;
  /*
   * The app-access card is drawn from a server tool's answer, so no renderer registers it and the
   * registry cannot say so. Never folded — not even while its answer is still on the way, or the
   * card would land inside a group and then jump out of it.
   */
  if (name === SHOW_APP_ACCESS_TOOL) return false;
  // An OpenBot settings tool with a card of its own is drawn as that card, never inside a fold.
  if (hasSettingsToolCard(name)) return false;
  // Skipped for the person: it waits for them, on a line of its own that says what came of it.
  if (skippedStep(item.result)) return false;
  return !asksThePerson(item.result);
}

const NOTHING_DRAWN: readonly { name: string }[] = [];

/** Whether a call is a subtask the Bot handed to a subagent. */
export function isSubtaskCall(item: ToolItem): boolean {
  return item.toolCall.function.name === SUBAGENT_TOOL;
}

/**
 * Whether the app draws a tool itself, read from CopilotKit's own renderer registry.
 *
 * Read from the registry rather than kept as a list here, because every `useRenderTool` and
 * `useFrontendTool` already registers its name there, and a list would fall behind the first tool
 * added without it. Taken from the context directly, not through `useCopilotKit`, because that
 * throws outside a provider and the transcript is drawn without one in places. With no provider
 * nothing is drawn. A `*` renderer draws every tool it is asked about, so nothing outside MCP folds.
 */
export function useDrawnTool(): (name: string) => boolean {
  const copilotkit = useContext(CopilotKitContext)?.copilotkit;
  const subscribe = useCallback(
    (onChange: () => void) =>
      copilotkit
        ? copilotkit.subscribe({ onRenderToolCallsChanged: onChange })
            .unsubscribe
        : () => {},
    [copilotkit],
  );
  const renderers = useSyncExternalStore(
    subscribe,
    () => copilotkit?.renderToolCalls ?? NOTHING_DRAWN,
  );
  return useMemo(() => {
    const names = new Set(renderers.map((renderer) => renderer.name));
    return names.has("*") ? () => true : (name: string) => names.has(name);
  }, [renderers]);
}

/**
 * Whether this refusal is a question for the person rather than a line about what a Bot did.
 *
 * Both of these draw a card with something to press — a Team Bot asking to act as them, and an app
 * they cannot use yet (not connected, lost at the vendor, or a team account nobody connected) — and neither may sit behind a disclosure for the same reason: a question
 * nobody can see is a conversation that has stopped without saying so.
 */
export function asksThePerson(result: string | undefined): boolean {
  if (result === undefined) return false;
  const answer = asText(result);
  if (!answer.startsWith(REFUSAL_MARKER)) return false;
  const body = answer.slice(REFUSAL_MARKER.length).trim();
  return readTeamBotConsent(body) !== null || readConnectPrompt(body) !== null;
}

/**
 * The card a tool item draws, as the Bot and app it is about, or null when it draws none.
 *
 * The Bot is part of it because a conversation several Bots answer in may show one app's card for
 * each of them, and those are different questions with different buttons.
 */
function cardApp(item: ToolItem): string | null {
  /*
   * Read over every row on every render of the transcript, outside any row's boundary, so a throw
   * here blanked the page (a Read of a picture did, its result a list of parts). A row it cannot
   * read draws no card and is kept.
   */
  try {
    return cardAppOf(item);
  } catch (error) {
    console.error("[transcript] a step's card could not be read", error);
    return null;
  }
}

function cardAppOf(item: ToolItem): string | null {
  if (item.result === undefined) return null;
  const answer = asText(item.result);
  const prompt = answer.startsWith(REFUSAL_MARKER)
    ? readConnectPrompt(answer.slice(REFUSAL_MARKER.length).trim())
    : item.toolCall.function.name === SHOW_APP_ACCESS_TOOL
      ? readConnectPrompt(answer)
      : null;
  if (prompt) return `${prompt.agentId ?? ""}\u0000${prompt.serverId}`;
  // The card for one more account is a question of its own, kept apart from the app's own card.
  const another =
    item.toolCall.function.name === SHOW_APP_ACCESS_TOOL
      ? readAnotherAccountPrompt(answer)
      : null;
  return another
    ? `another\u0000${another.agentId ?? ""}\u0000${another.serverId}`
    : null;
}

/**
 * One card per app in a conversation: the first one the latest reply drew for it.
 *
 * WITHIN A REPLY. Every call to an app the person cannot use yet is refused with the app's card,
 * and so is `show_app_access`. A Bot that searched and found two Google Ads tools called both, and
 * both were refused, so the reply showed the same Google Ads card twice (reported in dogfooding,
 * 1.2.0-rc.3). The second card adds nothing and reads as a second thing to do. The first card the
 * reply drew stays where it was drawn; every later one for the same app is left out, whichever
 * call drew it.
 *
 * ACROSS REPLIES. A card asks the server for the app's state when it is drawn, so two cards for
 * one app always say the same thing and pressing either settles both. Two of them on screen still
 * read as two things to do. When a later reply draws the app's card again, that one is kept, under
 * the reply that is asking now, and the earlier one is left out.
 */
export function dropRepeatedAppCards(
  items: readonly VisibleChatItem[],
): VisibleChatItem[] {
  const turnOf: number[] = [];
  const latestTurn = new Map<string, number>();
  let turn = 0;
  for (const item of items) {
    if (item.kind === "text" && item.role === "user") turn += 1;
    turnOf.push(turn);
    const app = item.kind === "tool" ? cardApp(item) : null;
    if (app !== null) latestTurn.set(app, turn);
  }
  const drawn = new Set<string>();
  return items.filter((item, index) => {
    if (item.kind !== "tool") return true;
    const app = cardApp(item);
    if (app === null) return true;
    if (latestTurn.get(app) !== turnOf[index] || drawn.has(app)) return false;
    drawn.add(app);
    return true;
  });
}

type StepKind =
  | "search"
  | "fetch"
  | "browser"
  | "connector"
  | "tool"
  // A coding harness's reads and searches, counted as Claude Code counts them.
  | "file"
  | "pattern"
  | "directory"
  // A command the Bot ran on its computer, and a file it saved there.
  | "command"
  | "saved"
  // A file it tried to send the person that never arrived. See `sentNothing`.
  | "send"
  // Part of the work given to a subagent: a fresh run of the same Bot. See `SubtaskStep`.
  | "subtask";

export type StepDetails = {
  id: string;
  kind: StepKind;
  label: string;
  /** What it was done to: a query, a page, a connector. Muted beside the label. */
  detail?: string;
  href?: string;
  pending: boolean;
  failed: boolean;
  refused: boolean;
  /**
   * Under way when its run was cut off, so nobody knows how it ended. Neither done, failed nor still
   * running: it is named as it was while under way, and counted apart from what the run did.
   */
  interrupted?: boolean;
  /**
   * Its turn was stopped before it answered, which the runtime may have answered for it since: not
   * completed, as a step with no answer reads once its turn is over. Only a command says so.
   */
  stopped?: boolean;
  /**
   * It didn't happen, and it is not one of the line's issues: held for the check against what the
   * Bot read, waiting for its computer to start, or a subtask OpenBot didn't start or that was
   * stopped. Its row says which. The line's count leaves it out (`countedSteps`).
   */
  undone?: boolean;
  reason?: string;
  /** Pages a browser step opened, or a fetch read; zero for anything else. */
  pages: number;
  /** The connector a connector step reached, said the way a person would. */
  connector?: string;
  appId?: string;
  inputs: [string, string][];
  output?: string;
  /** The output is a file, a command's output or a search's matches: drawn as it came, not as markdown. */
  verbatim?: boolean;
  /**
   * The pages a web search found or a page read returned, read out of the provider's answer. When
   * set, the step opens to these and nothing else: its inputs were the model's (an objective, a
   * session id) and its output was the provider's JSON.
   */
  sources?: ResearchSource[];
  /**
   * How many earlier results this step read back: one for a single reread, more once `foldRereads`
   * has drawn a run of them as one row. Unset for every other step.
   */
  rereads?: number;
  /**
   * The attached file a step read part of, by its id, and how many parts: one for a single read,
   * more once `foldRereads` has drawn a run of reads of the same file as one row. Unset for every
   * other step.
   */
  attachment?: { id: string; name?: string; parts: number };
  /** A command's terminal block, which its row opens to. See `commandCall`. */
  terminal?: ReturnType<typeof commandCall>;
  /** A subtask's own facts, which its row reads to find and draw the steps it took. */
  subtask?: {
    toolCallId: string;
    task?: string;
    /**
     * How it ended, once its call has an answer (`subtaskEnding`): its row's word. Unset while it
     * works, and after a turn that stopped with no answer for it at all.
     */
    ending?: SubtaskEndingKind;
    /**
     * Why OpenBot didn't start it, where its server said in a code this app knows
     * (`SubtaskEnding.notStarted`). Its row names the reason. Unset otherwise.
     */
    notStarted?: SubtaskEnding["notStarted"];
    /** The subagent's own result: null while it works, and for any other answer. */
    result: SubagentResult | null;
    /** Another of the person's Bots it was given to, by name, as the call named it. */
    bot?: string;
  };
};

function objectOf(value: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value ?? "");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value)) {
      const found = value.find(
        (entry): entry is string => typeof entry === "string" && !!entry.trim(),
      );
      if (found) return found.trim();
    }
  }
  return undefined;
}

function urlsOf(args: Record<string, unknown>): string[] {
  const urls = Array.isArray(args.urls) ? args.urls : [args.url];
  return urls.filter(
    (url): url is string => typeof url === "string" && !!url.trim(),
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** A value from a tool's arguments, short enough for one line. */
function inputValue(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

/**
 * The arguments a step lists when it is opened, as a person reads them.
 *
 * A folder step's `grantId` is the id OpenBot gave the folder grant ("host-grant-74138-…"), written
 * for the model; the line already names the file, and Settings > Computer the folder. Listed, an
 * opened "Save a file" read "grantId  host-grant-74138-1794115092137885000" above the file's path.
 */
function readableInputs(
  name: string,
  args: Record<string, unknown>,
): [string, string][] {
  return Object.entries(args)
    .filter(([key]) => !(name.startsWith("host_") && key === "grantId"))
    .map(([key, value]) => [key, inputValue(value)] as [string, string]);
}

export function stepDetails(step: ToolItem): StepDetails {
  return detailsOf(step, NO_FOLDERS);
}

/** No folder names: one value, so a step read with none is read once (`detailsOf`). */
export const NO_FOLDERS: FolderNames = new Map();

/** An app's name from its key: as it was added here (`useAppName`), or its key in words. */
export type AppName = (appId: string) => string;

/**
 * `stepDetails`, naming a folder step's folder from the conversation's folder names. `live`: the
 * steps' turn is still going. Once it is over, a command with no answer was stopped under way.
 * `appName`: an app step's app, by the name it was added under (`useAppName`).
 */
export function stepDetailsIn(
  folders: FolderNames,
  live = true,
  appName: AppName = connectorName,
): (step: ToolItem) => StepDetails {
  return (step) => detailsOf(step, folders, live, appName);
}

/**
 * The words beside an app's action, with the app said by its name: `readToolName` names it from its
 * key ("Googlecalendar"), which only the apps added here know as "Google Calendar".
 */
function appDetail(detail: string, appId: string, appName: AppName): string {
  return detail === appId || detail === connectorName(appId)
    ? appName(appId)
    : detail;
}

/**
 * EACH STEP READ ONCE FOR AS LONG AS IT STAYS THE SAME. Every draw of a turn's line reads every step
 * of it (`WorkLine`), and a turn of 1,700 steps was read again in full at every event, its results
 * decoded and its tools named each time (the nightly soak's sampling profile). A step is read again
 * only when its call, its result, or what it is read with changes. Kept by call id for each way of
 * reading it (the folder names, the app names, whether its turn is going), so the line and the rows
 * that read the same step differently never put each other's out. The oldest let go first past
 * {@link DETAILS_KEPT}.
 */
type KeptDetails = {
  name: string;
  args: string;
  result: string | undefined;
  details: StepDetails;
};
const detailsKept = new WeakMap<
  FolderNames,
  WeakMap<AppName, Map<string, KeptDetails>>
>();
const DETAILS_KEPT = 8_192;

/** A command's computer's answer when the run it was under way in is stopped (`commandCall`). */
const COMMAND_CUT_OFF = JSON.stringify({ ok: false, stopped: true });

/** The steps read with these folder and app names, by whether their turn is going and their call. */
function keptFor(
  folders: FolderNames,
  appName: AppName,
): Map<string, KeptDetails> {
  let byApps = detailsKept.get(folders);
  if (!byApps) {
    byApps = new WeakMap();
    detailsKept.set(folders, byApps);
  }
  let kept = byApps.get(appName);
  if (!kept) {
    kept = new Map();
    byApps.set(appName, kept);
  }
  return kept;
}

function detailsOf(
  step: ToolItem,
  folders: FolderNames,
  live = true,
  appName: AppName = connectorName,
): StepDetails {
  const kept = keptFor(folders, appName);
  const key = `${live ? "live" : "over"}\u0000${step.id}`;
  const known = kept.get(key);
  const { name, arguments: args } = step.toolCall.function;
  if (
    known &&
    known.name === name &&
    known.args === args &&
    known.result === step.result
  )
    return known.details;
  const details = readDetails(step, folders, live, appName);
  kept.delete(key);
  if (kept.size >= DETAILS_KEPT) {
    const oldest = kept.keys().next().value;
    if (oldest !== undefined) kept.delete(oldest);
  }
  kept.set(key, { name, args, result: step.result, details });
  return details;
}

function readDetails(
  step: ToolItem,
  folders: FolderNames,
  live = true,
  appName: AppName = connectorName,
): StepDetails {
  /*
   * A COMMAND CUT OFF IS ONE THING, WHICHEVER ANSWER IT WAS STORED WITH: its computer's answer that
   * it stopped, or the stand-in for an answer nobody gave. Either way it is drawn as its terminal,
   * stopped under way, and says what cut it (interrupted, Stopped or held) from the job's state.
   * FOUND IN 1.5: a step the take over cut read "Run a command, held" on its terminal live, and
   * "Running a command … Held" on a plain line after a reload, where the stand-in was stored.
   */
  if (
    step.toolCall.function.name === "computer_run_command" &&
    cutOffStep(step.result)
  )
    return readDetails(
      { ...step, result: COMMAND_CUT_OFF },
      folders,
      live,
      appName,
    );
  /*
   * A subtask cut off keeps its own row: it ran, in a thread of its own, and its row still opens to
   * the steps it took there. It says it was interrupted (`subtaskDetails`).
   */
  if (
    (cutOffStep(step.result) ||
      // A Windows step whose link closed after it may have been delivered: nobody knows either.
      desktopStepEnding(step.toolCall.function.name, step.result) ===
        "unknown") &&
    step.toolCall.function.name !== SUBAGENT_TOOL
  ) {
    // Read as the step it was while under way, then marked: what the Bot was told is not shown.
    const { result: _told, ...underWay } = step;
    // Nor what a command printed: it has no answer, and its terminal would say it is still running.
    const {
      subtask: _subtask,
      terminal: _terminal,
      ...details
    } = readDetails(underWay, folders, true, appName);
    return {
      ...details,
      // A subtask's own row reads its result; a cut-off one has none, so it is an ordinary step.
      kind: details.kind === "subtask" ? "tool" : details.kind,
      pending: false,
      interrupted: true,
      pages: 0,
      output: CUT_OFF_SENTENCE,
    };
  }
  /*
   * A step held for the check against what the Bot read: named as it was about to be ("Draft an
   * email"), neither failed nor refused, since nothing went wrong and the Bot carried on. What the
   * Bot was told (which items, and why) is for the Bot.
   */
  if (heldForCheck(step.result)) {
    const { result: _told, ...underWay } = step;
    const details = readDetails(underWay, folders, true, appName);
    return {
      ...details,
      pending: false,
      undone: true,
      pages: 0,
      inputs: [],
      output: HELD_FOR_CHECK_SENTENCE,
    };
  }
  /*
   * A step skipped for the person, folded with its group (a browser's or a computer's step): named as
   * it was about to be, and said in the person's words, never the sentence for the Bot. What they
   * answered is drawn beside the group (`PendingApprovals`).
   */
  if (skippedStep(step.result)) {
    const { result: _told, ...underWay } = step;
    const details = readDetails(underWay, folders, true, appName);
    return {
      ...details,
      pending: false,
      undone: true,
      pages: 0,
      output: SKIPPED_STEP_WORDS,
    };
  }
  const args = objectOf(step.toolCall.function.arguments);
  const inputs = readableInputs(step.toolCall.function.name, args);
  if (isBrowserStep(step)) {
    const browser = browserStepDetails(step);
    return {
      id: step.id,
      kind: "browser",
      label: browser.label ?? "Used the browser",
      ...(browser.title ? { detail: browser.title } : {}),
      ...(browser.href ? { href: browser.href } : {}),
      pending: browser.pending,
      failed: browser.failed,
      refused: false,
      ...(browser.reason ? { reason: browser.reason } : {}),
      pages: browser.visited ? 1 : 0,
      inputs,
    };
  }

  const name = step.toolCall.function.name;
  if (name === SUBAGENT_TOOL) return subtaskDetails(step, args);
  if (COMPUTER_WORK.has(name))
    return computerStepDetails(step, name, args, live);
  if (isSendFileTool(name)) return sendStepDetails(step, name, args);
  const look = codingLook(name, step.toolCall.function.arguments);
  if (look !== null) {
    // Running whenever it has no result: whether the turn still is, the step's status says.
    const outcome = codingOutcome(step.result, true);
    const { label, detail } = lookStep(name, args, look, outcome);
    const output = outcome.text.replace(/\s+$/, "");
    return {
      id: step.id,
      kind: look,
      label,
      ...(detail ? { detail } : {}),
      pending: step.result === undefined,
      failed: outcome.state === "failed",
      refused: false,
      pages: 0,
      inputs: [],
      ...(output ? { output, verbatim: true } : {}),
    };
  }
  const answer = step.result === undefined ? undefined : asText(step.result);
  // Behind the marker, or a step the person declined on the conversation's card. See `refusalOf`.
  const reason = refusalOf(answer);
  const refused = reason !== undefined;
  // A refusal is said in the person's words, never in the sentence written for the Bot.
  // A long answer's part is the app's own text, without OpenBot's note to the Bot after it.
  const part = answer === undefined ? undefined : withoutPartNote(answer);
  const body = refused ? outcomeForPerson(reason) : part?.text;
  /*
   * MORE OF A LONG ANSWER, BY ITS HANDLE. A result too long to show at once is kept whole, and the
   * Bot reads on in it through `recall_earlier_results` with the handle its note gives. That is the
   * app's own answer read on, the same step as `read_result_part`: "Read the next part of an
   * answer", under the app's logo. Never "Reread an earlier result", which it had not read before.
   */
  const readsOn =
    name === READ_RESULT_PART ||
    (name === RECALL_EARLIER_RESULTS && typeof args.handle === "string");
  // A tool whose answer is for the model, not the person; see `ServerToolLine`.
  const own = answersTheModel(readsOn ? READ_RESULT_PART : name);
  // A tool the Bot was never offered: the runtime's answer lists every tool it has, for the model.
  const unoffered = unofferedTool(step.result);
  // A Windows step that didn't happen, or waits for its computer to start (`desktopStepEnding`).
  const desktop = desktopStepEnding(name, step.result);
  // What it answered as the person reads it: a folder step's or OpenBot's own never as JSON.
  const shownBody =
    body && !own ? ownStepBody(name, folderStepBody(name, body)) : undefined;
  const outcome = {
    id: step.id,
    pending: step.result === undefined,
    failed:
      !refused &&
      (unoffered || toolResultFailed(step.result) || desktop === "failed"),
    refused,
    // Neither what it was given nor what it said: both were for the model (a tool search's query
    // and limit), so the line says what it did and does not open.
    inputs: own ? [] : inputs,
    ...(shownBody
      ? { output: unoffered ? UNOFFERED_TOOL_SENTENCE : shownBody }
      : {}),
  };
  // A folder step names its file and folder ("todo.txt in share"), never a grant id.
  const folderSubject = folderStepSubject(name, args, folders);
  // Not a connector: one of this deployment's own tools, or one an external agent runs itself.
  // Named in words, never as an identifier.
  if (readsOn) {
    // The app's own answer, read on: its step is the app's, as the app's read is ("Used Fireflies").
    const app = appOfRead(args);
    // Its app is its logo (`AppMark`), as on every app step: "List events, part 2 of 3".
    const detail = partRead(args, part, appName, false);
    return {
      ...outcome,
      label: readToolName(READ_RESULT_PART, outcome.pending).label,
      ...(detail ? { detail } : {}),
      // What it was given is for the model: the read's tool name and arguments, and a number.
      inputs: [],
      pages: 0,
      ...(app
        ? { kind: "connector", connector: appName(app), appId: app }
        : { kind: "tool" }),
    };
  }
  if (name === READ_ATTACHMENT_TOOL) {
    // A part of a file attached to the conversation, named by the file's name the answer carries.
    const id =
      typeof args.attachment_id === "string" ? args.attachment_id : step.id;
    const fileName = attachmentReadName(answer);
    return {
      ...outcome,
      kind: "file",
      label:
        (refused ? ownToolAttempt(name) : null) ??
        readToolName(name, outcome.pending).label,
      ...(fileName ? { detail: fileName } : {}),
      attachment: { id, ...(fileName ? { name: fileName } : {}), parts: 1 },
      pages: 0,
    };
  }
  if (name === WEB_FETCH_TOOL) {
    /*
     * OpenBot's own page read, drawn as a research app's is: the site it read beside the words, and
     * opened, the page as a source card (its title, its site, a few lines of it), never the Markdown
     * the Bot was handed. Failed or refused, it says what was tried.
     */
    const [url] = urlsOf(args);
    const href = url && /^https?:\/\//.test(url) ? url : undefined;
    const sources =
      !outcome.failed && !refused && body ? readResearchSources(body) : null;
    // Read, the page's title and its site; under way, or with no title, the site alone.
    const page = pageReadName(sources);
    return {
      ...outcome,
      kind: "fetch",
      label:
        (refused || outcome.failed ? ownToolAttempt(name) : null) ??
        readToolName(name, outcome.pending).label,
      ...(page || url ? { detail: page ?? hostOf(url ?? "") } : {}),
      ...(href ? { href } : {}),
      ...(sources ? { sources } : {}),
      pages: 1,
    };
  }
  if (!name.startsWith("mcp__")) {
    // A tool search opens to the tools it found, in words, as its line of its own does.
    const found =
      name === SEARCH_TOOLS && !refused ? foundToolsInWords(answer) : undefined;
    return {
      ...outcome,
      ...(found ? { output: found } : {}),
      kind: "tool",
      // Beside "Blocked", what was tried: "Save a file", not "Saved a file", which did not happen.
      // So too beside "Didn't work", for a step that then did not happen: "Draw an interface".
      label:
        desktop === "starting" && ownToolAttempt(name)
          ? `${ownToolAttempt(name)}, not done yet`
          : ((refused || (outcome.failed && ownToolFailedLabel(name))
              ? ownToolAttempt(name)
              : null) ?? readToolName(name, outcome.pending).label),
      ...(folderSubject
        ? { detail: folderSubject }
        : desktop === "starting"
          ? { detail: STILL_STARTING_DETAIL }
          : {}),
      ...(desktop === "starting" ? { undone: true } : {}),
      ...(name === RECALL_EARLIER_RESULTS ? { rereads: 1 } : {}),
      pages: 0,
    };
  }

  const [, server = "", ...rest] = name.split("__");
  const role = researchRoleOfTool(server, rest.join("__"));
  const { label, detail } = readToolName(name);
  const urls = role === "fetch" ? urlsOf(args) : [];
  const sources =
    role && !outcome.failed && !refused && body
      ? readResearchSources(body)
      : null;
  const base = { ...outcome, label, ...(sources ? { sources } : {}) };
  if (role === "search") {
    const query = firstString(
      args.query,
      args.objective,
      args.search_queries,
      args.queries,
    );
    return {
      ...base,
      kind: "search",
      ...(query ? { detail: query } : {}),
      pages: 0,
    };
  }
  if (role === "fetch") {
    const [first, ...more] = urls;
    const href = first && /^https?:\/\//.test(first) ? first : undefined;
    // One page read, named by its title as OpenBot's own read is; several, by the first one's site.
    const page = more.length ? undefined : pageReadName(sources);
    return {
      ...base,
      kind: "fetch",
      ...(page
        ? { detail: page }
        : first
          ? {
              detail: more.length
                ? `${hostOf(first)} and ${more.length} more`
                : hostOf(first),
            }
          : {}),
      ...(href && !more.length ? { href } : {}),
      pages: Math.max(urls.length, 1),
    };
  }
  // Words beside the action that were only the app's name go: the row's logo says it (`AppMark`).
  const shown = detail ? appDetail(detail, server, appName) : undefined;
  return {
    ...base,
    kind: "connector",
    ...(shown && shown !== appName(server) ? { detail: shown } : {}),
    pages: 0,
    connector: appName(server),
    appId: server,
  };
}

/**
 * The tools a search found, one to a line by the name a step gives each ("Send email on Gmail"). The
 * search answers the model, naming each tool by the id it is offered under
 * (`mcp__composio-gmail__GMAIL_SEND_EMAIL`), and the step opened to that answer as it was. Its line
 * of its own (`ServerToolLine`) and its row in a list open to the same words.
 */
export function foundToolsInWords(
  answer: string | undefined,
): string | undefined {
  const names = answer ? toolsFound(answer) : [];
  if (names.length === 0) return undefined;
  return names
    .map((name) => {
      const { label, detail } = readToolName(name);
      return `- ${detail ? `${label} on ${detail}` : label}`;
    })
    .join("\n");
}

/**
 * The name of the attached file a `read_attachment` step read part of, from the server's answer
 * (`{ attachment_id, name, offset, text, next_offset, total_length }`), or undefined while it runs or
 * when it was refused. One reading for a step on a line of its own and one folded with others.
 */
export function attachmentReadName(
  answer: string | undefined,
): string | undefined {
  const read = objectOf(answer);
  return typeof read.name === "string" && read.name.trim()
    ? read.name.trim()
    : undefined;
}

/**
 * Which answer a `read_result_part` step read on in, and which part, in words: "Get transcript on
 * Fireflies, part 2 of 3". The call names the read by the tool's name the Bot was offered, which
 * for a Bot at an address has no `mcp__` in front (`server__tool`), and the part by its number; how
 * many there are is in the note after the part it read.
 */
function readOf(args: Record<string, unknown>): string {
  const tool = typeof args.tool === "string" ? args.tool.trim() : "";
  return tool.startsWith("mcp__") || !tool.includes("__")
    ? tool
    : `mcp__${tool}`;
}

/** The app whose answer a `read_result_part` step read on in, by its key, when it is an app's. */
function appOfRead(args: Record<string, unknown>): string | undefined {
  const [prefix, server] = readOf(args).split("__");
  return prefix === "mcp" && server ? server : undefined;
}

/**
 * The words beside a `read_result_part` step: see `readOf`. `withApp` false leaves the app out, for a
 * row whose logo says it: "Get transcript, part 2 of 3".
 */
function partRead(
  args: Record<string, unknown>,
  part: { part?: number; parts?: number } | undefined,
  appName: AppName,
  withApp = true,
): string | undefined {
  const whole = readOf(args);
  const read = whole ? readToolName(whole) : undefined;
  const app = appOfRead(args);
  const said = read?.detail
    ? app
      ? appDetail(read.detail, app, appName)
      : read.detail
    : undefined;
  // `withApp` false: the app is left out where its logo already says it (`AppMark`).
  const on = withApp || !app || said !== appName(app) ? said : undefined;
  const named = read ? (on ? `${read.label} on ${on}` : read.label) : undefined;
  const number =
    part?.part ??
    (typeof args.part === "number"
      ? args.part
      : typeof args.part === "string" && /^\d+$/.test(args.part.trim())
        ? Number(args.part)
        : undefined);
  const which =
    number === undefined
      ? undefined
      : part?.parts
        ? `part ${number} of ${part.parts}`
        : `part ${number}`;
  if (named && which) return `${named}, ${which}`;
  return (
    named ??
    (which ? which.charAt(0).toUpperCase() + which.slice(1) : undefined)
  );
}

/**
 * A subtask as a step: what it was asked to do, and how it ended.
 *
 * Stopping before an action that needs approval is not a failure. Nothing was done, and the Bot that
 * started it does that action itself, in the conversation, where the person is asked. So the row
 * says it was handed back and nothing more urgent: the approval card, when there is one, is the
 * Bot's own, further down.
 */
function subtaskDetails(
  step: ToolItem,
  args: Record<string, unknown>,
): StepDetails {
  const task =
    typeof args.task === "string" && args.task.trim()
      ? args.task.trim()
      : undefined;
  const answer = step.result === undefined ? undefined : asText(step.result);
  /*
   * HOW IT ENDED, FROM ONE READING OF EVERY ANSWER A CALL CAN GET (`subtaskEnding`). It used to know
   * only the subagent's own results and a refusal, and drew anything else "Didn't finish": a person's
   * Stop, answered by the runtime for every call still open, read as eight failures.
   */
  const ending = answer === undefined ? undefined : subtaskEnding(answer);
  const refused = ending?.kind === "refused";
  /*
   * NOT STARTED IS NOT A BLOCK (EBNX14): OpenBot's own limit or rule, said in the muted colour and
   * never counted among the line's issues. Its row says why in the person's words where the server
   * gave a code; from a server before the codes, the server's own words are all there is.
   */
  const notStarted = ending?.kind === "not-started";
  const result =
    answer === undefined || refused || notStarted
      ? null
      : readSubagentResult(answer);
  const output = refused
    ? (ending?.reason ?? answer?.slice(REFUSAL_MARKER.length).trim())
    : notStarted
      ? ending?.notStarted
        ? undefined
        : ending?.reason
      : result && "answer" in result
        ? result.answer
        : result && "error" in result
          ? result.error
          : ending?.kind === "failed"
            ? ending.reason
            : ending?.kind === "unrecognised"
              ? // An answer of a shape it doesn't know is still OpenBot's: in words, never JSON.
                ownStepBody(step.toolCall.function.name, answer)
              : undefined;
  return {
    id: step.id,
    kind: "subtask",
    label: "Subtask",
    ...(task ? { detail: task } : {}),
    pending: answer === undefined,
    failed: ending?.kind === "failed",
    refused,
    // Cut off with the server: counted beside what the run did, as every interrupted step is.
    ...(ending?.kind === "cut-off" ? { interrupted: true } : {}),
    ...(notStarted || ending?.kind === "stopped" ? { undone: true } : {}),
    pages: 0,
    inputs: [],
    ...(output ? { output } : {}),
    subtask: {
      toolCallId: step.toolCall.id,
      ...(task ? { task } : {}),
      ...(ending ? { ending: ending.kind } : {}),
      ...(ending?.notStarted ? { notStarted: ending.notStarted } : {}),
      result,
      ...(typeof args.bot === "string" && args.bot.trim()
        ? { bot: args.bot.trim() }
        : {}),
    },
  };
}

/**
 * A command or a workspace file step, read as its own line reads it (`computer-tools.tsx`), so the
 * row says what the line would have said. A command keeps its terminal block for the row to open
 * to. A file step opens to nothing, as its line did: its path is named, never what it held.
 */
function computerStepDetails(
  step: ToolItem,
  name: string,
  args: Record<string, unknown>,
  live: boolean,
): StepDetails {
  // No answer yet, or only the placeholder of a step held for the person.
  const outcome = readOutcome(step.result);
  const pending = outcome === null;
  if (name === "computer_run_command") {
    const terminal = commandCall(args.command, step.result, live);
    return {
      id: step.id,
      kind: "command",
      ...commandStepWords(terminal.status),
      ...(terminal.command ? { detail: terminal.command } : {}),
      pending,
      // "Not completed" beside it, as a step with no answer reads once its turn is over.
      ...(terminal.status.state === "stopped" ? { stopped: true } : {}),
      ...(terminal.status.state === "starting" ? { undone: true } : {}),
      pages: 0,
      inputs: [],
      terminal,
    };
  }
  const refused = outcome?.refused === true;
  const starting = outcome?.ok === false && outcome.starting === true;
  const failed = outcome?.ok === false && !refused && !starting;
  const appends = name === "computer_write_file" && args.append === true;
  const words = appends
    ? {
        doing: "Adding to a file",
        did: "Added to a file",
        tried: "Add to a file",
      }
    : {
        doing: ownToolLabel(name, true) ?? "",
        did: ownToolLabel(name) ?? "",
        tried: ownToolAttempt(name) ?? "",
      };
  const label = pending
    ? words.doing
    : refused || failed
      ? words.tried
      : starting
        ? `${words.tried}, not done yet`
        : outcome?.doneByPerson === true
          ? `${words.did}, done by you`
          : words.did;
  const path =
    typeof args.path === "string" && args.path.trim()
      ? args.path.trim()
      : undefined;
  // Beside "Blocked" or "Didn't work", why, in the person's words, after what it was aimed at.
  const reason =
    refused || failed
      ? outcomeForPerson(String(outcome?.reason ?? ""))
      : starting
        ? STILL_STARTING_DETAIL
        : "";
  const detail = [path, reason].filter(Boolean).join(" · ");
  return {
    id: step.id,
    kind:
      name === "computer_write_file"
        ? "saved"
        : name === "computer_list_files"
          ? "directory"
          : "file",
    label,
    ...(detail ? { detail } : {}),
    pending,
    failed,
    refused,
    ...(starting ? { undone: true } : {}),
    pages: 0,
    inputs: [],
  };
}

/**
 * A send that delivered nothing, as a row of the line of work it folded into (`sentNothing`): what
 * was tried, the file it was aimed at and why nothing arrived, as its own line said them. The
 * contents a Bot sent with `send_file` are never read here.
 */
function sendStepDetails(
  step: ToolItem,
  name: string,
  args: Record<string, unknown>,
): StepDetails {
  const outcome = readOutcome(step.result);
  const pending = outcome === null;
  const refused = outcome?.refused === true;
  const starting = outcome?.ok === false && outcome.starting === true;
  const failed = outcome?.ok === false && !refused && !starting;
  // The path on the computer, or the name a file sent with its contents was given.
  const given = [args.path, args.name]
    .find(
      (value): value is string => typeof value === "string" && !!value.trim(),
    )
    ?.trim();
  const reason =
    refused || failed
      ? outcomeForPerson(String(outcome?.reason ?? ""))
      : starting
        ? STILL_STARTING_DETAIL
        : "";
  // The server's sentence already names the file ("There's no file at out/kite.png ..."): once.
  const file = given?.split(/[\\/]/).pop();
  const detail =
    file && reason.includes(file)
      ? reason
      : [given, reason].filter(Boolean).join(" · ");
  const tried = ownToolAttempt(name) ?? "Send a file";
  return {
    id: step.id,
    kind: "send",
    label: pending
      ? (ownToolLabel(name, true) ?? "Sending a file")
      : starting
        ? `${tried}, not done yet`
        : refused || failed
          ? tried
          : (ownToolLabel(name) ?? "Sent a file"),
    ...(detail ? { detail } : {}),
    pending,
    failed,
    refused,
    pages: 0,
    inputs: [],
  };
}

function joinPhrases(phrases: string[]): string {
  if (phrases.length <= 1) return phrases[0] ?? "";
  return `${phrases.slice(0, -1).join(", ")} and ${phrases.at(-1)}`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The site a page is on, as people say it: the host without `www.`. Empty when the address is not one. */
function siteOf(href: string | undefined): string {
  if (!href) return "";
  try {
    const { hostname, protocol } = new URL(href);
    if (protocol !== "http:" && protocol !== "https:") return "";
    return hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** "reread an earlier result", "reread 12 earlier results", or the same while the last one runs. */
function rereadsPhrase(count: number, running: boolean): string {
  if (running)
    return count === 1
      ? "rereading an earlier result"
      : "rereading earlier results";
  return count === 1
    ? "reread an earlier result"
    : `reread ${count} earlier results`;
}

/**
 * A run of rereads, drawn as one row: "Reread 12 earlier results".
 *
 * A Bot that lost track of a long task could reread earlier results dozens of times in a row, and
 * each one was a line of its own reading "Reread an earlier result". A reread opens to nothing (what
 * it read back was for the model), so the one row stands for all of them. Only rereads next to each
 * other join: any other step between them ends the run. One that was blocked, didn't work or was cut
 * off keeps its own row, so its status still reads beside it.
 *
 * A run of reads of one attached file is one row the same way: "Read an attached file", beside it
 * "notes.txt, in 8 parts". A Bot reads a large file part by part, and each part is not news to the
 * person, who attached the file.
 */
export function foldRereads(steps: readonly StepDetails[]): StepDetails[] {
  const folded: StepDetails[] = [];
  const joins = (step: StepDetails) =>
    step.rereads !== undefined &&
    !step.failed &&
    !step.refused &&
    !step.interrupted;
  const readsOfOneFile = (last: StepDetails, step: StepDetails) =>
    last.attachment !== undefined &&
    step.attachment?.id === last.attachment.id &&
    [last, step].every(
      (read) => !read.failed && !read.refused && !read.interrupted,
    );
  for (const step of steps) {
    const last = folded.at(-1);
    if (last && step.attachment && readsOfOneFile(last, step)) {
      const parts = (last.attachment?.parts ?? 1) + step.attachment.parts;
      const name = step.attachment.name ?? last.attachment?.name;
      const pending = last.pending || step.pending;
      folded[folded.length - 1] = {
        ...last,
        label: readToolName(READ_ATTACHMENT_TOOL, pending).label,
        ...(name ? { detail: `${name}, in ${parts} parts` } : {}),
        pending,
        attachment: {
          id: step.attachment.id,
          ...(name ? { name } : {}),
          parts,
        },
      };
      continue;
    }
    if (!last || !joins(step) || !joins(last)) {
      folded.push(step);
      continue;
    }
    const count = (last.rereads ?? 1) + (step.rereads ?? 1);
    const pending = last.pending || step.pending;
    const phrase = rereadsPhrase(count, pending);
    folded[folded.length - 1] = {
      ...last,
      label: phrase.charAt(0).toUpperCase() + phrase.slice(1),
      pending,
      rereads: count,
    };
  }
  return folded;
}

/**
 * The steps a line's words count: never one that didn't happen unless the line says so beside them.
 *
 * FOUND ON STAGING (16 Dec). A Bot read a file that wasn't there, made it and read it again, and
 * its line said "Read 2 files and saved a file": the miss was counted as a read, and, as a miss its
 * finished turn got past (`recoveredSteps`), it was not named beside the count either. Claude Code
 * (2.1.348, measured on its own screen) counts every read it tried and always says beside the count
 * how many didn't work: "Read 3 files · 1 failed", "Read 2 files · 2 failed". So a step that
 * didn't work is counted only while the line names it as one of its issues. One cut off under way
 * is said beside the count instead ("1 interrupted"). One that didn't happen and is not an issue
 * (`undone`, or a command stopped under way) is not counted at all. A send is: its words are what
 * was tried ("tried to send a file").
 */
export function countedSteps(
  steps: readonly StepDetails[],
  recovered?: ReadonlySet<string>,
): StepDetails[] {
  return steps.filter(
    (step) =>
      !step.interrupted &&
      !step.undone &&
      !step.stopped &&
      (step.kind === "send" ||
        !((step.failed || step.refused) && recovered?.has(step.id))),
  );
}

/**
 * What a group of steps did, as one phrase: "Searched the web and read 2 pages".
 *
 * Counted by kind rather than listed, because the list is what the line opens to. Research is
 * never attributed to a provider; a connector is named, because which system was reached is the
 * person's own fact. Only the steps `countedSteps` keeps are counted.
 */
export function summarise(
  all: readonly StepDetails[],
  /** The steps that didn't work and that their finished turn got past (`recoveredSteps`). */
  recovered?: ReadonlySet<string>,
  /** What a cut-off step says happened to it (`useCutOffWord`). */
  cutOff: CutOffWord = "interrupted",
): string {
  const steps = countedSteps(all, recovered);
  if (steps.length > 0 || all.length === 0) return sentenceOf(phrasesOf(steps));
  const tried = all.filter((step) => !step.interrupted);
  if (tried.length === 0)
    return all.length === 1
      ? `1 step ${cutOff}`
      : `${all.length} steps ${cutOff}`;
  // None of it happened: said as what was tried, as a send that sent nothing is ("Tried to list 2
  // directories"). Opened, the line lists each, with how it ended.
  return sentenceOf([
    `tried to ${joinPhrases(onceEachVerb(phrasesOf(tried)).map(triedPhrase))}`,
  ]);
}

/** A phrase of `phrasesOf` as what was tried: "listed 2 directories" is "list 2 directories". */
function triedPhrase(phrase: string): string {
  if (phrase.startsWith("tried to ")) return phrase.slice("tried to ".length);
  const [verb = "", ...rest] = phrase.split(" ");
  const base: Record<string, string> = {
    browsed: "browse",
    listed: "list",
    ran: "run",
    saved: "save",
    searched: "search",
    used: "use",
  };
  return [base[verb] ?? verb, ...rest].join(" ");
}

function sentenceOf(phrases: string[]): string {
  const sentence = joinPhrases(onceEachVerb(phrases));
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** What steps did, one phrase a kind: "searched the web", "read 2 pages". See `summarise`. */
function phrasesOf(steps: readonly StepDetails[]): string[] {
  const of = (kind: StepKind) => steps.filter((step) => step.kind === kind);
  const phrases: string[] = [];
  // Claude Code's own words for a run of reads and searches.
  // An attached file read in parts is one file read, however many parts it took.
  const files = new Set(
    of("file").map((step) => step.attachment?.id ?? step.id),
  ).size;
  if (files) phrases.push(`read ${plural(files, "file", "files")}`);
  const patterns = of("pattern").length;
  if (patterns)
    phrases.push(`searched for ${plural(patterns, "pattern", "patterns")}`);
  const directories = of("directory").length;
  if (directories)
    phrases.push(`listed ${plural(directories, "directory", "directories")}`);
  if (of("search").length) phrases.push("searched the web");
  const read = of("fetch").reduce((sum, step) => sum + step.pages, 0);
  if (read) phrases.push(`read ${plural(read, "page", "pages")}`);
  const browser = of("browser");
  const browsed = browser.reduce((sum, step) => sum + step.pages, 0);
  // One site is named, as a person would say where they went: "Browsed example.com", "Browsed 3 pages on gov.uk".
  const sites = [
    ...new Set(
      browser.filter((step) => step.pages > 0).map((step) => siteOf(step.href)),
    ),
  ];
  const site = sites.length === 1 ? sites[0] : undefined;
  if (browsed && site)
    phrases.push(
      browsed === 1
        ? `browsed ${site}`
        : `browsed ${plural(browsed, "page", "pages")} on ${site}`,
    );
  else if (browsed) phrases.push(`browsed ${plural(browsed, "page", "pages")}`);
  else if (browser.length) phrases.push("used the browser");
  const commands = of("command").length;
  if (commands)
    phrases.push(commands === 1 ? "ran a command" : `ran ${commands} commands`);
  const saved = of("saved").length;
  if (saved)
    phrases.push(saved === 1 ? "saved a file" : `saved ${saved} files`);
  // A send folds only when it delivered nothing (`sentNothing`), so it is said as what was tried.
  const tried = of("send").length;
  if (tried)
    phrases.push(
      tried === 1 ? "tried to send a file" : `tried to send ${tried} files`,
    );
  const connectors = [
    ...new Set(of("connector").map((step) => step.connector ?? "")),
  ].filter(Boolean);
  if (connectors.length === 1) phrases.push(`used ${connectors[0]}`);
  else if (connectors.length > 1)
    phrases.push(
      `used ${plural(connectors.length, "connector", "connectors")}`,
    );
  const subtasks = of("subtask").length;
  if (subtasks)
    phrases.push(subtasks === 1 ? "ran a subtask" : `ran ${subtasks} subtasks`);
  const rereads = steps.reduce((sum, step) => sum + (step.rereads ?? 0), 0);
  const tools = of("tool").filter((step) => !step.rereads).length;
  if (tools) phrases.push(`used ${plural(tools, "tool", "tools")}`);
  if (rereads) phrases.push(rereadsPhrase(rereads, false));
  return phrases;
}

/**
 * Two phrases in a row with the same verb say it once, as a person would: "Used 2 apps and 1 tool",
 * not "Used 2 apps and used 1 tool" (found on a Chief of Staff's first look). Only "used", the one
 * verb two neighbouring phrases share.
 */
export function onceEachVerb(phrases: string[]): string[] {
  return phrases.map((phrase, index) =>
    index > 0 &&
    phrase.startsWith("used ") &&
    phrases[index - 1]?.startsWith("used ")
      ? phrase.slice("used ".length)
      : phrase,
  );
}

const KIND_ICONS = {
  search: IconSearch,
  fetch: IconFileText,
  browser: IconWorld,
  connector: IconPlug,
  tool: IconTool,
  file: IconFileText,
  pattern: IconSearch,
  directory: IconFolder,
  command: IconTerminal2,
  saved: IconFilePlus,
  send: IconSend,
  subtask: IconSubtask,
} as const;

export function StepIcon({
  kind,
  size = "size-4",
  appId,
}: {
  kind: StepKind;
  size?: string;
  appId?: string;
}) {
  const apps = useContext(ActivityApps);
  const Icon = KIND_ICONS[kind];
  if (appId) {
    const app = apps?.find((entry) => entry.id === appId);
    return (
      <span
        aria-hidden
        className={`flex ${size} shrink-0 items-center justify-center [&_img]:size-full [&_svg]:size-full`}
      >
        <PluginLogo
          appId={appId}
          logo={app?.logo}
          name={app?.title ?? connectorName(appId)}
        />
      </span>
    );
  }
  return <Icon aria-hidden className={`${size} shrink-0`} stroke={2} />;
}

type ActivityApp = { id: string; title: string; logo: string | null };
const ActivityApps = createContext<readonly ActivityApp[] | undefined>(
  undefined,
);

/**
 * An app's name as it was added here ("Google Calendar"), read from the apps the transcript looked
 * up for its icons (`ActivityAppMarks`), or its key in words until they are in.
 *
 * ONE NAME FOR AN APP ON EVERY ROW. An app's step was named from its key, so Google Calendar's
 * finished steps read "Googlecalendar", while its step still running, drawn by a component of its
 * own, read "Google Calendar". Every step now names its app here, running or done.
 */
export function useAppName(): AppName {
  const apps = useContext(ActivityApps);
  return useCallback(
    (appId: string) =>
      apps?.find((app) => app.id === appId)?.title ?? connectorName(appId),
    [apps],
  );
}

export function ActivityAppMarks({
  children,
  needed,
}: {
  children: ReactNode;
  needed: boolean;
}) {
  const client = useContext(QueryClientContext);
  const { data } = useQuery(
    {
      ...appsQueryOptions(),
      enabled: Boolean(client) && needed,
      staleTime: 5 * 60_000,
    },
    client ?? appQueryClient,
  );
  return <ActivityApps.Provider value={data}>{children}</ActivityApps.Provider>;
}

/**
 * One small icon per kind of step, overlapped, in the order they first happened.
 *
 * The first is drawn on top. Drawn the other way, each circle's ring cuts into the icon before it,
 * and a magnifying glass with its handle cut off reads as the letter C.
 */
function IconStack({ marks }: { marks: { kind: StepKind; appId?: string }[] }) {
  const appName = useAppName();
  const icons = Array.from(
    new Map(marks.map((mark) => [mark.appId ?? mark.kind, mark])).values(),
  );
  /*
   * ONE MARK IS BARE. A lone "Looked for a tool" drew its wrench in a gray circle, and the app steps
   * beside it their logos bare: two kinds of row for one kind of thing. A single mark is drawn as a
   * step's row draws it (`StepMark`); only marks that overlap need the circle that parts them.
   */
  if (icons.length === 1) {
    const [mark] = icons;
    if (mark?.appId)
      return <AppMark appId={mark.appId} name={appName(mark.appId)} />;
    if (mark) return <StepIcon kind={mark.kind} />;
  }
  /*
   * AN APP'S LOGO NAMES IT WHEREVER IT IS. A step's row named its app on hover (`AppMark`), but the
   * folded line above, "Worked through 8 steps" beside Gmail's, Slack's and Google Calendar's logos,
   * named none: the same logo told something in one place and nothing in the other.
   */
  return (
    <span className="flex items-center">
      {icons.map(({ kind, appId }, index) => {
        const style = { zIndex: icons.length - index };
        const shape = `relative flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground ring-2 ring-background ${
          index > 0 ? "-ml-1.5" : ""
        }`;
        const icon = (
          <StepIcon
            appId={appId}
            key={appId ?? kind}
            kind={kind}
            size="size-4"
          />
        );
        return appId ? (
          <Tooltip key={appId}>
            <TooltipTrigger
              render={
                <span
                  aria-label={appName(appId)}
                  className={shape}
                  role="img"
                  style={style}
                />
              }
            >
              {icon}
            </TooltipTrigger>
            <TooltipContent>{appName(appId)}</TooltipContent>
          </Tooltip>
        ) : (
          <span aria-hidden className={shape} key={kind} style={style}>
            {icon}
          </span>
        );
      })}
    </span>
  );
}

/** The app a call is a step on (`mcp__googlecalendar__list_events`), or none for any other call. */
export function appOfCall(name: string): string | undefined {
  return serverStepKind(name) === "connector" ? name.split("__")[1] : undefined;
}

/** The kind of step a call the server ran is, as `stepDetails` names it: research, an app, or one of ours. */
function serverStepKind(name: string): StepKind {
  // A part of an attached file read: a file, as the folded row draws it.
  if (name === READ_ATTACHMENT_TOOL) return "file";
  // OpenBot's own page read: a page read, as a research app's is.
  if (name === WEB_FETCH_TOOL) return "fetch";
  if (!name.startsWith("mcp__")) return "tool";
  const [, server = "", ...rest] = name.split("__");
  return researchRoleOfTool(server, rest.join("__")) ?? "connector";
}

/**
 * The icon before a call the server ran, drawn on a line of its own: the one a folded line draws for
 * that kind of step.
 *
 * A call between two things the Bot said is a line of its own, not a fold, and it was drawn with no
 * icon, so a single "Read web pages" under a folded "Searched the web and read 2 pages" read as a
 * different kind of thing. Bots that say a line between their steps leave many such single lines.
 */
export function ServerStepIcon({ name }: { name: string }) {
  const kind = serverStepKind(name);
  return (
    <IconStack
      marks={[
        { kind, appId: kind === "connector" ? name.split("__")[1] : undefined },
      ]}
    />
  );
}

/**
 * The kinds of step a turn's work holds, for its line where it used no app: the wrench of a tool
 * search, the magnifier of a web search. One mark each, as a folded line draws them.
 */
export function WorkStepIcons({ items }: { items: readonly TranscriptItem[] }) {
  const marks = items.flatMap((item) =>
    item.kind === "tools"
      ? item.steps.map(stepDetails)
      : item.kind === "tool"
        ? [stepDetails(item)]
        : [],
  );
  return marks.length ? <IconStack marks={marks} /> : null;
}

export function WorkAppIcons({ names }: { names: string[] }) {
  return (
    <IconStack marks={names.map((appId) => ({ kind: "connector", appId }))} />
  );
}

export function StepStatus({
  step,
  active,
}: {
  step: StepDetails;
  active: boolean;
}) {
  // Cut off by the person's Stop: "Stopped", the job's word. By their take over, "Held". Else "Interrupted".
  const cutOffWord = useCutOffWord();
  if (step.pending || step.stopped)
    return (
      <span
        className="shrink-0 text-muted-foreground"
        data-cut-off={step.stopped && !step.pending ? cutOffWord : undefined}
      >
        {active && step.pending
          ? "In progress"
          : // The job's word where the person's Stop or take over cut it, as its card's header says.
            step.stopped && cutOffWord !== "interrupted"
            ? cutOffStatus(cutOffWord)
            : "Not completed"}
      </span>
    );
  if (step.interrupted)
    return (
      <span
        className="shrink-0 text-muted-foreground"
        data-cut-off={cutOffWord}
      >
        {cutOffStatus(cutOffWord)}
      </span>
    );
  if (step.refused)
    return <span className="shrink-0 text-destructive">Blocked</span>;
  if (step.failed)
    return <span className="shrink-0 text-warning">Didn't work</span>;
  return null;
}

/**
 * The one app the steps in `items` are on, leaving out steps on no app ("Looked for a tool"); none
 * if they are on several apps, or on none. A turn's folded line names it: "Google Calendar  Worked
 * through 2 steps".
 */
export function onlyApp(items: readonly TranscriptItem[]): string | undefined {
  const apps = new Set<string>();
  for (const item of items) {
    const onApps =
      item.kind === "tool"
        ? [appOfCall(item.toolCall.function.name)]
        : item.kind === "tools"
          ? item.steps
              .map(stepDetails)
              .map((step) =>
                step.kind === "connector" ? step.appId : undefined,
              )
          : [];
    for (const app of onApps) if (app) apps.add(app);
  }
  const [app] = apps;
  return apps.size === 1 ? app : undefined;
}

/**
 * An app's logo on a step's row, which says the app's name when the pointer rests on it, and to a
 * screen reader.
 *
 * THE LOGO SAYS THE APP. Every app step read "List events  Google Calendar", "Search messages
 * Slack": the app's name again after every action, beside the logo that already said it. The row
 * now says what was done, and its logo which app it was done on; the name is there on hover for a
 * logo someone doesn't know.
 */
export function AppMark({ appId, name }: { appId: string; name: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span aria-label={name} className="flex shrink-0" role="img" />}
      >
        <StepIcon appId={appId} kind="connector" />
      </TooltipTrigger>
      <TooltipContent>{name}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A step's mark: an app's logo named on hover (`AppMark`), or the icon for its kind of step.
 *
 * EVERY ROW DRAWS ITS OWN. Under "Google Calendar  Worked through 2 steps", "List events" drew no
 * logo (the line had just shown it) while "Looked for a tool" drew its wrench, so one list held two
 * shapes of row. Every step is one more entry in the list, with its own mark.
 */
function StepMark({ step }: { step: StepDetails }) {
  return step.kind === "connector" && step.appId ? (
    <AppMark
      appId={step.appId}
      name={step.connector ?? connectorName(step.appId)}
    />
  ) : (
    <StepIcon appId={step.appId} kind={step.kind} />
  );
}

/**
 * Whether a step's row opens (`StepRow`): a subtask to its steps, a command to its terminal, and any
 * other step but a browser one to what it was given and what came back, when it has either.
 */
export function stepOpens(step: StepDetails): boolean {
  if (step.kind === "subtask" || step.terminal) return true;
  return (
    step.kind !== "browser" && (step.inputs.length > 0 || Boolean(step.output))
  );
}

/**
 * The apps a row of steps starts and ends on: a list of steps by its first and last, an app's call
 * on a line of its own by its app. None for any other row, or a step that is no app's.
 */
export function rowApps(item: TranscriptItem): {
  first?: string;
  last?: string;
} {
  const lone =
    item.kind === "tool"
      ? item
      : item.kind === "tools" && item.steps.length === 1
        ? item.steps[0]
        : undefined;
  if (lone) {
    const app = appOfCall(lone.toolCall.function.name);
    return { first: app, last: app };
  }
  if (item.kind !== "tools") return {};
  const steps = foldRereads(item.steps.map(stepDetails));
  const app = (step: StepDetails | undefined) =>
    step?.kind === "connector" ? step.appId : undefined;
  return { first: app(steps[0]), last: app(steps.at(-1)) };
}

/** One step, as a folded line opens to it. Also how a subtask's card lists the steps it took. */
export function StepRow({
  step,
  active,
  chevronRoom = false,
}: {
  step: StepDetails;
  active: boolean;
  /**
   * A row that doesn't open keeps the chevron's room, so its mark and words line up with the rows
   * that do, in its list and in the lists beside it.
   */
  chevronRoom?: boolean;
}) {
  // A cut-off step opens to what happened to it: the person's Stop, or a cut-off nobody chose.
  const cutOffWord = useCutOffWord();
  if (step.kind === "subtask")
    return <SubtaskStep active={active} step={step} />;
  /*
   * The step still working shimmers, as the group's own line does while it runs. "In progress" in
   * muted text beside a label drawn exactly like the finished steps above it read as one more static
   * row: a person watching four "Fetch emails" lines and a fifth with no result took the Bot for dead.
   *
   * ONE ROW, RUNNING OR DONE. An app's step still running was drawn as a box of its own, the app
   * first and the action after it, where every other row, its own finished steps beside it, says the
   * action first and the app after, plain. Nothing on the box said more than the row does: it is the
   * row, shimmering, with "In progress" where "Blocked" or "Didn't work" would be.
   */
  const running = active && step.pending;
  const line = (
    // Spaced as a line of its own is (`ToolLine`), so a step and a lone call line up in one list.
    <span className="flex min-w-0 items-center gap-1.5">
      <StepMark step={step} />
      <span className={running ? "shrink-0 tool-line-running" : "shrink-0"}>
        {step.label}
      </span>
      {step.href ? (
        <a
          href={step.href}
          target="_blank"
          rel="noopener noreferrer"
          className="truncate text-muted-foreground underline decoration-muted-foreground/40 underline-offset-2 hover:decoration-current"
        >
          {step.detail ?? step.href}
        </a>
      ) : step.detail ? (
        <span className="truncate text-muted-foreground">{step.detail}</span>
      ) : null}
      <StepStatus step={step} active={active} />
    </span>
  );
  const reason =
    step.failed && step.kind === "browser" ? (
      <p className="mt-0.5 pl-6 text-destructive">
        {step.reason ?? "Couldn't finish this step."}
      </p>
    ) : null;
  // A command opens to its terminal block, as its own line does when it stands alone.
  if (step.terminal)
    return (
      <li className="min-w-0">
        <StepFold line={line}>
          <CommandBlock {...step.terminal} />
        </StepFold>
      </li>
    );
  // A browser step says everything it has in its line. Anything else opens to what it was given
  // and what came back, which no other place in the transcript shows.
  if (!stepOpens(step))
    return (
      <li className={chevronRoom ? "min-w-0 pl-5" : "min-w-0"}>
        {line}
        {reason}
      </li>
    );
  return (
    <li className="min-w-0">
      <StepFold line={line}>
        <div className="space-y-2">
          {step.sources ? (
            <ResearchResults
              label={
                RESEARCH_RESULTS_LABELS[
                  step.kind === "search" ? "search" : "fetch"
                ]
              }
              sources={step.sources}
            />
          ) : null}
          {step.inputs.length && !step.sources ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
              {step.inputs.map(([key, value]) => (
                <div className="contents" key={key}>
                  <dt>{key}</dt>
                  <dd className="min-w-0 break-words text-foreground/80">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {step.output && !step.sources ? (
            <StepOutput
              output={
                step.interrupted && step.output === CUT_OFF_SENTENCE
                  ? cutOffSentence(cutOffWord)
                  : step.output
              }
              stepId={step.id}
              verbatim={step.verbatim}
            />
          ) : null}
        </div>
      </StepFold>
    </li>
  );
}

/** One step's line, which opens to what it holds. */
function StepFold({
  line,
  children,
}: {
  line: ReactNode;
  children: ReactNode;
}) {
  // What a step got back is drawn once the step is opened, as a line's is (`useDrawnOnceOpened`).
  const contents = useDrawnOnceOpened(false);
  return (
    <details className="tool-line min-w-0" onToggle={contents.onToggle}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a summary is its details' own control; the press only draws what it opens to (`useDrawnOnceOpened`). */}
      <summary
        className="flex cursor-pointer list-none items-center gap-1.5"
        onClick={contents.onSummaryClick}
      >
        {/* The chevron every line that opens wears (`ToolLine`), a step inside one included. */}
        <span
          aria-hidden
          className="tool-line-chevron shrink-0 text-muted-foreground motion-safe:transition-transform"
        >
          <IconChevronRight className="size-3.5" />
        </span>
        {line}
      </summary>
      {contents.drawn ? <div className="mt-1.5 pl-5">{children}</div> : null}
    </details>
  );
}

/** A command's terminal block, which clicks through to the live terminal of the Bot on screen. */
function CommandBlock(props: NonNullable<StepDetails["terminal"]>) {
  const bot = useActiveBotHolder();
  return <TerminalBlock computerId={bot.current} {...props} />;
}

/**
 * What a step got back, in a soft box cut to a few lines and faded at the foot, with Show all to
 * read the rest. Not a scrolling box: inside the group's own list, a second scrollbar beside the
 * first was the hardest thing on the screen to read past.
 */
export function StepOutput({
  output,
  verbatim,
  stepId,
}: {
  output: string;
  verbatim?: boolean;
  /**
   * The step's call. Opened, a result this page cut short is read back whole and drawn in its
   * place (`live-window.ts`); until then its opening is drawn.
   */
  stepId?: string;
}) {
  useEffect(() => {
    if (stepId) readBackWhenCut(stepId);
  }, [stepId]);
  const [open, setOpen] = useState(false);
  const { ref, long } = useOverflows<HTMLDivElement>();
  return (
    <div className="rounded-md bg-muted/50 px-3 py-2">
      <div
        className={`relative ${open ? "" : "max-h-40 overflow-hidden"}`}
        ref={ref}
      >
        {verbatim ? (
          <pre className="font-mono whitespace-pre-wrap break-words">
            {output}
          </pre>
        ) : (
          <div className="[&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:text-xs [&_h1]:font-medium [&_h2]:font-medium [&_h3]:font-medium">
            <BotMarkdown
              components={markdownComponents}
              plugins={markdownPlugins}
            >
              {forDisplay(output)}
            </BotMarkdown>
          </div>
        )}
        {long && !open ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-muted to-transparent" />
        ) : null}
      </div>
      {long ? (
        <button
          aria-expanded={open}
          className="mt-1 text-muted-foreground hover:text-foreground"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open ? "Show less" : "Show all"}
        </button>
      ) : null}
    </div>
  );
}

/**
 * A Windows computer's step (desktop_*) runs on the server, so nothing in this browser reports it the way a
 * browser computer's call does (`callComputer`). Said here, while it runs in the newest turn, so the
 * conversation opens the computer panel on it as it does for the browser.
 */
export function useReportsDesktopActivity(
  steps: readonly ToolItem[],
  active: boolean,
): void {
  const botId = useDeclaredBotId();
  const runningDesktopCall = active
    ? steps.find(
        (step) =>
          step.result === undefined &&
          step.toolCall.function.name.startsWith("desktop_"),
      )?.toolCall.id
    : undefined;
  useEffect(() => {
    if (runningDesktopCall && botId) reportComputerActivity(botId);
  }, [runningDesktopCall, botId]);
}

/**
 * The steps under way right now, one line each, under a folded line that holds them: a step of the
 * Bot's own with what it is doing, and a subtask with what it was asked, the step it is on and how
 * many it has taken (`SubtaskLiveLine`). Each shimmers, as a running step does.
 */
export function WorkingNow({ steps }: { steps: readonly StepDetails[] }) {
  return (
    <ol
      aria-label="Working now"
      className="ml-5 space-y-1 border-border border-l pl-2.5 text-xs text-muted-foreground"
    >
      {steps.map((step) =>
        step.kind === "subtask" ? (
          <SubtaskLiveLine key={step.id} step={step} />
        ) : (
          <li className="flex min-w-0 items-center gap-2" key={step.id}>
            <StepMark step={step} />
            <span className="shrink-0 text-foreground/80 tool-line-running">
              {step.label}
            </span>
            {step.detail ? (
              <span className="truncate">{step.detail}</span>
            ) : null}
          </li>
        ),
      )}
    </ol>
  );
}

/** The steps of `items` still under way, as `WorkingNow` draws them. */
export function stepsUnderWay(
  items: readonly TranscriptItem[],
  folders: FolderNames,
  appName?: AppName,
): StepDetails[] {
  const details = stepDetailsIn(folders, true, appName);
  return items.flatMap((item) =>
    item.kind === "tools"
      ? foldRereads(item.steps.map(details)).filter(
          (step) => step.pending && !step.interrupted,
        )
      : item.kind === "tool" && item.result === undefined
        ? [details(item)]
        : [],
  );
}

/** How many subtasks a conversation lists before the rest are behind "See all". */
const SUBTASKS_SHOWN = 3;

/**
 * Subtasks the Bot started, each a row of its own in the conversation: what it was asked, the step
 * it is on and how many it has taken, opened to the steps it took (`SubtaskStep`).
 *
 * A BOT THAT STARTS THIRTY-FIVE OF THEM LISTS THREE. The rest are behind "See all (35)", which opens
 * a view of every one, each opened as it is here; the conversation keeps its shape however many
 * the Bot starts.
 */
export function SubtaskRows({
  group,
  active,
}: {
  group: ToolGroup;
  active: boolean;
}) {
  const folders = useContext(FolderNamesContext);
  const inFlight = useContext(TurnInFlightContext);
  const appName = useAppName();
  const [all, setAll] = useState(false);
  const steps = group.steps.map(
    stepDetailsIn(folders, active || inFlight, appName),
  );
  const shown = steps.slice(0, SUBTASKS_SHOWN);
  const rows = (list: readonly StepDetails[]) =>
    list.map((step) => (
      <SubtaskStep active={active} key={step.id} step={step} />
    ));
  return (
    <>
      <ol aria-label="Subtasks" className="space-y-2 py-1 text-sm">
        {rows(shown)}
      </ol>
      {steps.length > shown.length ? (
        <Dialog onOpenChange={setAll} open={all}>
          {/* Under the rows, where their words start. */}
          <div className="flex pl-3">
            <Button
              className="text-muted-foreground"
              onClick={() => setAll(true)}
              size="xs"
              variant="ghost"
            >
              See all ({steps.length})
            </Button>
          </div>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{steps.length} subtasks</DialogTitle>
            </DialogHeader>
            <ol
              aria-label="All subtasks"
              className="max-h-[70vh] space-y-2 overflow-y-auto text-sm"
            >
              {rows(steps)}
            </ol>
          </DialogContent>
        </Dialog>
      ) : null}
      <PendingApprovals
        toolCallIds={group.steps.map((step) => step.toolCall.id)}
      />
      <BrowserWaitFor steps={group.steps} />
    </>
  );
}

/**
 * What a line whose steps are all answered says while the Bot works out its next move: "Thinking",
 * or, while it waits to ask its model again, the retry countdown ("Retrying in 8s · attempt 2/10",
 * `retryingLine`). The words themselves, so a row redraws only when they change.
 */
export type Waiting = string;

/** The same, for a lone call's own line (`ServerToolLine`), which its row draws through a card's path. */
export const LineWaiting = createContext<Waiting | undefined>(undefined);

export function ToolActivity({
  group,
  active,
  expanded,
  thinking,
  recovered,
}: {
  group: ToolGroup;
  /** This is the newest row of a turn still in flight, so a step without a result is running. */
  active: boolean;
  expanded?: boolean;
  /** The steps that didn't work and that their finished turn got past (`recoveredSteps`). */
  recovered?: ReadonlySet<string>;
  /**
   * Every step has its answer and the Bot is working out its next move: the line says "Thinking"
   * (or counts down a retry), shimmering, its icons kept, in place of a line of its own under it.
   */
  thinking?: Waiting;
}) {
  const folders = useContext(FolderNamesContext);
  // A command with no answer runs while its turn does, whichever row it is in.
  const inFlight = useContext(TurnInFlightContext);
  const appName = useAppName();
  // What a cut-off step here says happened to it: stopped by the person's Stop, or interrupted.
  const cutOffWord = useCutOffWord();
  const steps = group.steps.map(
    stepDetailsIn(folders, active || inFlight, appName),
  );
  // What the line opens to: a run of rereads is one row. See `foldRereads`.
  const rows = foldRereads(steps);
  const running = active && steps.some((step) => step.pending);
  const current = rows.find((step) => step.pending);
  const working = steps.filter(
    (step) => step.pending && step.kind === "subtask",
  ).length;
  // A step its finished turn got past is listed as it was, and is not one of the line's issues.
  const issues = steps.filter(
    (step) => (step.failed || step.refused) && !recovered?.has(step.id),
  ).length;
  // Said beside what the run did, unless the line itself already says every step was interrupted.
  const interrupted = steps.every((step) => step.interrupted)
    ? 0
    : steps.filter((step) => step.interrupted).length;
  const asides = [
    issues ? plural(issues, "issue", "issues") : null,
    interrupted ? `${interrupted} ${cutOffWord}` : null,
  ].filter(Boolean);
  /*
   * WHAT IS HAPPENING NOW, UNDER THE FOLDED LINE. FOUND ON OPENBOT CLOUD, in a phone's browser: a
   * Bot gave each row of a table to a subtask, and for minutes the conversation showed one folded
   * line and nothing moving, which reads the same as a Bot that has stopped. While the group works,
   * each step under way is a line of its own beneath it: the Bot's own, and each subtask with what it
   * was asked, the step it is on and how many it has taken. Opened, the group lists everything.
   */
  /*
   * A RUN OF APP STEPS IS ITS APPS' LINE, RUNNING OR DONE. While it ran, a run of Google Calendar
   * steps was listed open, one row each, and folded into "Used Google Calendar" only once every step
   * had its answer. Now it is that line from the start, "Using Google Calendar…", shimmering while a
   * step is under way, and opened, it lists the steps as it does once they are done.
   */
  const apps = [
    ...new Set(
      rows.map((step) => (step.kind === "connector" ? step.connector : null)),
    ),
  ];
  const appsOnly = apps.every(Boolean);
  const using =
    appsOnly && apps.length === 1
      ? `Using ${apps[0]}…`
      : `Using ${plural(apps.length, "connector", "connectors")}…`;
  /*
   * ONLY WHAT THE LINE CAN'T SAY IS DRAWN UNDER IT WHILE IT RUNS: a subtask's progress, and the
   * command running now. A Bot that called Gmail, Fireflies and Google Calendar at once drew each
   * of them, icon and words, under the folded line, two or three or four rows that came and went
   * beneath a line that was meant to be folded; and a read of an answer's next part was named on
   * the line and again under it. The line names the steps; opened, it lists them.
   */
  const live = running
    ? rows.filter(
        (step) =>
          step.pending &&
          !step.interrupted &&
          (step.kind === "subtask" || step.terminal !== undefined),
      )
    : [];
  const list = (
    // One size wherever it is opened: a folded line's own body is drawn smaller, a "Worked for"
    // line's isn't, and the same steps read at two sizes in one conversation.
    <ol className="space-y-2 py-1 text-sm" aria-label="Tool steps">
      {rows.map((step) => (
        // The chevron's room is kept whether or not any row here opens: a list of one step that
        // doesn't sits beside lists whose steps do, and their marks and words line up.
        <StepRow key={step.id} step={step} active={active} chevronRoom />
      ))}
    </ol>
  );
  // What waits on the person here stays out of the line: an approval's card, and the Bot's computer asking them to
  // take over on one of these steps (`BrowserWaitFor`).
  const approvals = (
    <>
      <PendingApprovals
        toolCallIds={group.steps.map((step) => step.toolCall.id)}
      />
      <BrowserWaitFor steps={group.steps} />
    </>
  );
  if (expanded) {
    return (
      <>
        {list}
        {approvals}
      </>
    );
  }
  // The folded line draws its own steps, so a waiting approval gets its card beside it, not inside.
  return (
    <>
      <ToolLine
        bare
        // Its steps are drawn once it is opened: a long turn's run thousands. See `useDrawnOnceOpened`.
        drawnWhenOpened
        icon={<IconStack marks={steps} />}
        openKey={group.id}
        live={
          live.length && !appsOnly ? <WorkingNow steps={live} /> : undefined
        }
        label={
          thinking
            ? thinking
            : running && working
              ? working === 1
                ? "Working on a subtask…"
                : `Working on ${working} subtasks…`
              : running && appsOnly
                ? using
                : running && current
                  ? `${current.label}…`
                  : summarise(steps, recovered, cutOffWord)
        }
        detail={asides.length ? asides.join(" · ") : undefined}
        running={running || thinking !== undefined}
        announce={thinking !== undefined}
        cutOff={!running && steps.some((step) => step.interrupted)}
      >
        {list}
      </ToolLine>
      {approvals}
    </>
  );
}
