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
  answersTheModel,
  connectorName,
  ownToolAttempt,
  ownToolFailedLabel,
  ownToolLabel,
  readToolName,
} from "@openbot/shared/tool-name";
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
import {
  appVendorLogo,
  appVendorMark,
  PluginLogo,
} from "@/components/plugins/plugin-logo";
import { settingsToolCardFor } from "@/components/settings-tools/settings-tool-card";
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
import {
  RESEARCH_RESULTS_LABELS,
  type ResearchSource,
  readResearchSources,
} from "@/lib/plugins/research-results";
import {
  asText,
  CUT_OFF_SENTENCE,
  cutOffStep,
  forDisplay,
  REFUSAL_MARKER,
  refusalOf,
  toolResultFailed,
  UNOFFERED_TOOL_SENTENCE,
  unofferedTool,
} from "@/lib/plugins/tool-result";
import { readTeamBotConsent } from "@/lib/team-bots";
import { queryClient as appQueryClient } from "@/query-client";
import {
  awaitingFreshLook,
  browserStepDetails,
  isBrowserStep,
} from "./browser-activity";
import type { VisibleChatItem } from "./chat-messages";
import { codingOutcome, lookStep } from "./coding-tool-cards";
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
 * other commands and plan keep their own rows, as they do there. A single call on its own keeps its own line; one browser step is still a group, as it
 * always was, so the row does not change shape when the second step arrives.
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
  if (settingsToolCardFor(name)) return false;
  return !asksThePerson(item.result);
}

const NOTHING_DRAWN: readonly { name: string }[] = [];

/**
 * Whether the app draws a tool itself, read from CopilotKit's own renderer registry.
 *
 * Read from the registry rather than kept as a list here, because every `useRenderTool` and
 * `useFrontendTool` already registers its name there, and a list would fall behind the first tool
 * added without it. Taken from the context directly, not through `useCopilotKit`, because that
 * throws outside a provider and the transcript is drawn without one in places. With no provider
 * nothing is drawn. A `*` renderer draws every tool it is asked about, so nothing outside MCP folds.
 */
export function useDrawnTool(): ((name: string) => boolean) & {
  /** Any renderer is in: until then a card the app draws can't be told from a step it folds. */
  known: boolean;
} {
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
    const drawn = names.has("*")
      ? () => true
      : (name: string) => names.has(name);
    return Object.assign(drawn, { known: names.size > 0 });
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
    /** Null while it works, after a turn that stopped before it answered, or when it was refused. */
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
  return detailsOf(step, new Map());
}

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

function detailsOf(
  step: ToolItem,
  folders: FolderNames,
  live = true,
  appName: AppName = connectorName,
): StepDetails {
  if (cutOffStep(step.result)) {
    // Read as the step it was while under way, then marked: what the Bot was told is not shown.
    const { result: _told, ...underWay } = step;
    // Nor what a command printed: it has no answer, and its terminal would say it is still running.
    const {
      subtask: _subtask,
      terminal: _terminal,
      ...details
    } = detailsOf(underWay, folders, true, appName);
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
  // A tool whose answer is for the model, not the person; see `ServerToolLine`.
  const own = answersTheModel(name);
  // A tool the Bot was never offered: the runtime's answer lists every tool it has, for the model.
  const unoffered = unofferedTool(step.result);
  const outcome = {
    id: step.id,
    pending: step.result === undefined,
    failed: !refused && (unoffered || toolResultFailed(step.result)),
    refused,
    // Neither what it was given nor what it said: both were for the model (a tool search's query
    // and limit), so the line says what it did and does not open.
    inputs: own ? [] : inputs,
    ...(body && !own && folderStepBody(name, body)
      ? {
          output: unoffered
            ? UNOFFERED_TOOL_SENTENCE
            : (folderStepBody(name, body) ?? ""),
        }
      : {}),
  };
  // A folder step names its file and folder ("todo.txt in share"), never a grant id.
  const folderSubject = folderStepSubject(name, args, folders);
  // Not a connector: one of this deployment's own tools, or one an external agent runs itself.
  // Named in words, never as an identifier.
  if (name === READ_RESULT_PART) {
    // The app's own answer, read on: its step is the app's, as the app's read is ("Used Fireflies").
    const app = appOfRead(args);
    // Its app is its logo (`AppMark`), as on every app step: "List events, part 2 of 3".
    const detail = partRead(args, part, appName, false);
    return {
      ...outcome,
      label: readToolName(name, outcome.pending).label,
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
  if (!name.startsWith("mcp__"))
    return {
      ...outcome,
      kind: "tool",
      // Beside "Blocked", what was tried: "Save a file", not "Saved a file", which did not happen.
      // So too beside "Didn't work", for a step that then did not happen: "Draw an interface".
      label:
        (refused || (outcome.failed && ownToolFailedLabel(name))
          ? ownToolAttempt(name)
          : null) ?? readToolName(name, outcome.pending).label,
      ...(folderSubject ? { detail: folderSubject } : {}),
      ...(name === RECALL_EARLIER_RESULTS ? { rereads: 1 } : {}),
      pages: 0,
    };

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
    return {
      ...base,
      kind: "fetch",
      ...(first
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
  const refused = answer?.startsWith(REFUSAL_MARKER) ?? false;
  const result =
    answer === undefined || refused ? null : readSubagentResult(answer);
  const output = refused
    ? answer?.slice(REFUSAL_MARKER.length).trim()
    : result && "answer" in result
      ? result.answer
      : result && "error" in result
        ? result.error
        : undefined;
  return {
    id: step.id,
    kind: "subtask",
    label: "Subtask",
    ...(task ? { detail: task } : {}),
    pending: answer === undefined,
    failed:
      !refused &&
      answer !== undefined &&
      (result === null || "error" in result),
    refused,
    pages: 0,
    inputs: [],
    ...(output ? { output } : {}),
    subtask: {
      toolCallId: step.toolCall.id,
      ...(task ? { task } : {}),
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
 * What a group of steps did, as one phrase: "Searched the web and read 2 pages".
 *
 * Counted by kind rather than listed, because the list is what the line opens to. Research is
 * never attributed to a provider; a connector is named, because which system was reached is the
 * person's own fact.
 */
export function summarise(all: readonly StepDetails[]): string {
  // A step cut off under way is not something the run did. The line counts it beside this.
  const steps = all.filter((step) => !step.interrupted);
  if (steps.length === 0 && all.length > 0)
    return all.length === 1
      ? "1 step interrupted"
      : `${all.length} steps interrupted`;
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
    phrases.push(`used ${plural(connectors.length, "app", "apps")}`);
  const subtasks = of("subtask").length;
  if (subtasks)
    phrases.push(subtasks === 1 ? "ran a subtask" : `ran ${subtasks} subtasks`);
  const rereads = steps.reduce((sum, step) => sum + (step.rereads ?? 0), 0);
  const tools = of("tool").filter((step) => !step.rereads).length;
  if (tools) phrases.push(`used ${plural(tools, "tool", "tools")}`);
  if (rereads) phrases.push(rereadsPhrase(rereads, false));
  const sentence = joinPhrases(phrases);
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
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
    const logo = app?.logo || appVendorLogo(appId);
    const Brand = appVendorMark(appId);
    return (
      <span
        aria-hidden
        className={`flex ${size} shrink-0 items-center justify-center [&_img]:size-full`}
      >
        {logo || !Brand ? (
          <PluginLogo logo={logo} name={app?.title ?? connectorName(appId)} />
        ) : (
          <Brand className="size-full" />
        )}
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
  /*
   * EVERY APP'S LOGO FETCHED ONCE THE LIST IS IN, before a step needs it. A turn's line shows the
   * logo of the app it is using the moment the step starts ("Using Google Calendar…"), and a logo
   * fetched only then left the mark's square empty for a beat beside the words.
   */
  useEffect(() => {
    if (typeof Image === "undefined") return;
    for (const app of data ?? []) {
      if (!app.logo) continue;
      const image = new Image();
      image.referrerPolicy = "no-referrer";
      image.src = app.logo;
    }
  }, [data]);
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
   * ONE MARK STYLE: A BARE 16PX ICON OR LOGO. A step on no app was drawn in a gray disc ("Looking
   * for a tool"), while the app step after it drew its logo bare, so the same line changed shape
   * between one step and the next. One mark is drawn bare, whatever it is; only marks stacked on
   * each other sit on a ring of the page, so each is told from the one behind it.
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
        const shape = `relative flex size-5 items-center justify-center rounded-full bg-background ring-2 ring-background ${
          index > 0 ? "-ml-1" : ""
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

/** Where each of several apps' logos sits in one mark's square: two corner to corner, more in a grid. */
const CLUSTER = {
  2: ["left-0 top-0 z-10 size-[11px]", "bottom-0 right-0 size-[11px]"],
  4: [
    "left-0 top-0 size-[7px]",
    "right-0 top-0 size-[7px]",
    "bottom-0 left-0 size-[7px]",
    "bottom-0 right-0 size-[7px]",
  ],
} as const;

/**
 * The apps a turn's line worked on, as its mark: one app's logo, or several apps' logos in the room
 * of one.
 *
 * THE SAME ROOM HOWEVER MANY APPS. Several apps' logos side by side were wider than the one mark the
 * line had while it worked ("Using Gmail…"), so when it ended the words beside them moved over. Two
 * logos now sit corner to corner in one mark's square, and three or four in its corners, each named
 * on hover; opened, every row draws its own app's logo full size.
 */
export function WorkAppIcons({ names }: { names: string[] }) {
  const appName = useAppName();
  const apps = [...new Set(names)];
  if (apps.length <= 1)
    return (
      <IconStack marks={names.map((appId) => ({ kind: "connector", appId }))} />
    );
  const places = apps.length === 2 ? CLUSTER[2] : CLUSTER[4];
  return (
    <span className="relative block size-4 shrink-0">
      {apps.slice(0, places.length).map((appId, index) => (
        <Tooltip key={appId}>
          <TooltipTrigger
            render={
              <span
                aria-label={appName(appId)}
                className={`absolute flex ${places[index]}`}
                role="img"
              />
            }
          >
            <StepIcon appId={appId} kind="connector" size="size-full" />
          </TooltipTrigger>
          <TooltipContent>{appName(appId)}</TooltipContent>
        </Tooltip>
      ))}
    </span>
  );
}

export function StepStatus({
  step,
  active,
}: {
  step: StepDetails;
  active: boolean;
}) {
  if (step.pending || step.stopped)
    return (
      <span className="shrink-0 text-muted-foreground">
        {active && step.pending ? "In progress" : "Not completed"}
      </span>
    );
  if (step.interrupted)
    return <span className="shrink-0 text-muted-foreground">Interrupted</span>;
  if (step.refused)
    return <span className="shrink-0 text-destructive">Blocked</span>;
  if (step.failed)
    return <span className="shrink-0 text-warning">Didn't work</span>;
  return null;
}

/**
 * The one app a folded line already shows ("Used Google Calendar", or "Google Calendar  Worked
 * through 2 steps" beside its logo). Its steps on that app don't draw its logo again.
 *
 * ONE LOGO FOR ONE APP. Opened, "Used Google Calendar" listed three steps, each beside the Google
 * Calendar logo the line above them had just drawn: the same mark four times, telling nothing the
 * first didn't. Where the steps are on several apps, each still draws its own, since that is how
 * they are told apart.
 */
export const LineShowsApp = createContext<string | undefined>(undefined);

/**
 * The columns every row inside one turn's line keeps, worked out over all its steps at once
 * (`foldGrid`): the chevron's, and whether a row that doesn't open draws its mark in it.
 *
 * ONE GRID PER LINE. Opened, a turn's line lists the runs of steps the Bot's words had split apart,
 * and each run worked out its own columns: "Looked for a tool" drew its wrench where "Find free
 * slots" below it drew its chevron, so the two marks, and the two labels, sat a column apart.
 */
export const FoldGrid = createContext<Grid | undefined>(undefined);

type Grid = { chevronRoom: boolean; markInChevron: boolean };

/*
 * THE SAME OBJECT FOR THE SAME COLUMNS. Worked out afresh on every render, the grid was a new
 * context value each time, and every finished row inside a turn's line drew again on each word of
 * the reply streaming under it.
 */
const GRIDS: Record<string, Grid> = {
  none: { chevronRoom: false, markInChevron: false },
  chevron: { chevronRoom: true, markInChevron: false },
  markInChevron: { chevronRoom: true, markInChevron: true },
};

/** The columns for the rows of one turn's line (`FoldGrid`), from every step in it. */
export function foldGrid(
  items: readonly TranscriptItem[],
  folders: FolderNames,
  appName: AppName,
): Grid {
  const details = stepDetailsIn(folders, false, appName);
  const steps = items.flatMap((item) =>
    item.kind === "tools" ? foldRereads(item.steps.map(details)) : [],
  );
  const shown = onlyApp(items);
  if (!steps.some(stepOpens)) return GRIDS.none as Grid;
  return (
    steps.some((step) => stepOpens(step) && drawsMark(step, shown))
      ? GRIDS.chevron
      : GRIDS.markInChevron
  ) as Grid;
}

/**
 * The one app the steps in `items` are on, leaving out steps on no app ("Looked for a tool"); none
 * if they are on several apps, or on none.
 *
 * ONE RULE FOR THE LINE AND ITS ROWS. A turn that looked for a tool, then listed events, read
 * "Google Calendar  Worked through 2 steps", and opened to "List events" beside the Google
 * Calendar logo again: the line named the one app among its logos, the rows asked whether every
 * step was on it. Both now ask this.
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

/** Whether a step's row draws a mark: every step does, but one on the app its line shows (`shown`). */
export function drawsMark(
  step: StepDetails,
  shown: string | undefined,
): boolean {
  return !(step.kind === "connector" && step.appId && step.appId === shown);
}

/**
 * A step's mark: an app's logo named on hover (`AppMark`), or the icon for its kind of step. None for
 * a step on the app the line above it already shows (`LineShowsApp`).
 */
function StepMark({ step }: { step: StepDetails }) {
  const shown = useContext(LineShowsApp);
  if (!drawsMark(step, shown)) return null;
  return <BareStepMark step={step} />;
}

/** A step's mark wherever it is drawn: its app's logo, named on hover, or the icon for its kind. */
export function BareStepMark({ step }: { step: StepDetails }) {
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
 * What a line says while `steps` are under way: the one app they are on ("Using Google Calendar…"),
 * how many subtasks are working, or the step itself ("Looking for a tool…"). The words a folded run
 * of steps says while it runs (`ToolActivity`), for a turn's line too.
 */
export function underWayLabel(steps: readonly StepDetails[]): string {
  const subtasks = steps.filter((step) => step.kind === "subtask").length;
  if (subtasks)
    return subtasks === 1
      ? "Working on a subtask…"
      : `Working on ${subtasks} subtasks…`;
  const apps = [
    ...new Set(
      steps.map((step) => (step.kind === "connector" ? step.connector : null)),
    ),
  ];
  if (apps.length && apps.every(Boolean))
    return apps.length === 1
      ? `Using ${apps[0]}…`
      : `Using ${plural(apps.length, "app", "apps")}…`;
  return `${steps[0]?.label ?? "Working"}…`;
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
  markInChevron = false,
}: {
  step: StepDetails;
  active: boolean;
  /**
   * Another row in its list opens (`stepOpens`): a row that doesn't keeps the chevron's room, so its
   * mark and words line up with theirs.
   */
  chevronRoom?: boolean;
  /**
   * The rows in its list that open draw no mark (their app is the line's): a row that doesn't open
   * draws its mark where their chevron is, so its words start where theirs do.
   */
  markInChevron?: boolean;
}) {
  const shown = useContext(LineShowsApp);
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
  const lineWith = (mark: ReactNode) => (
    // Spaced as a line of its own is (`ToolLine`), so a step and a lone call line up in one list.
    <span className="flex min-w-0 items-center gap-1.5">
      {mark}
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
  const line = lineWith(<StepMark step={step} />);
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
  if (!stepOpens(step)) {
    /*
     * THE MARK IN THE CHEVRON'S COLUMN. Under "Google Calendar  Worked through 2 steps", "List
     * events" is its chevron and its words, no logo; "Looked for a tool" kept the chevron's room and
     * drew its wrench after it, so its words started a mark further in. Where the rows that open
     * draw no mark, this one's stands where their chevron does, as wide, and its words start where
     * theirs do.
     */
    const inChevron = markInChevron && drawsMark(step, shown);
    return (
      <li className={chevronRoom && !inChevron ? "min-w-0 pl-5" : "min-w-0"}>
        {inChevron
          ? lineWith(
              <span className="flex w-3.5 shrink-0 justify-center">
                <StepMark step={step} />
              </span>,
            )
          : line}
        {reason}
      </li>
    );
  }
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
            <StepOutput output={step.output} verbatim={step.verbatim} />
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
}: {
  output: string;
  verbatim?: boolean;
}) {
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
      className="space-y-1 pl-5 text-xs text-muted-foreground"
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

export function ToolActivity({
  group,
  active,
  expanded,
}: {
  group: ToolGroup;
  /** This is the newest row of a turn still in flight, so a step without a result is running. */
  active: boolean;
  expanded?: boolean;
}) {
  const folders = useContext(FolderNamesContext);
  // A command with no answer runs while its turn does, whichever row it is in.
  const inFlight = useContext(TurnInFlightContext);
  const lineShows = useContext(LineShowsApp);
  const appName = useAppName();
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
  const issues = steps.filter((step) => step.failed || step.refused).length;
  // Said beside what the run did, unless the line itself already says every step was interrupted.
  const interrupted = steps.every((step) => step.interrupted)
    ? 0
    : steps.filter((step) => step.interrupted).length;
  const asides = [
    issues ? plural(issues, "issue", "issues") : null,
    interrupted ? `${interrupted} interrupted` : null,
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
      : `Using ${plural(apps.length, "app", "apps")}…`;
  const live = running
    ? rows.filter((step) => step.pending && !step.interrupted)
    : [];
  const oneApp = appsOnly && apps.length === 1 ? rows[0]?.appId : undefined;
  // The app the line above these rows shows: their own line's, or, drawn open, the one around them.
  const shown = expanded ? lineShows : oneApp;
  // Drawn open inside a turn's line, the rows keep the line's columns, worked out over all its steps.
  const grid = useContext(FoldGrid);
  const chevronRoom =
    expanded && grid ? grid.chevronRoom : rows.some(stepOpens);
  const markInChevron =
    expanded && grid
      ? grid.markInChevron
      : chevronRoom &&
        !rows.some((step) => stepOpens(step) && drawsMark(step, shown));
  const rowsList = (
    // One size wherever it is opened: a folded line's own body is drawn smaller, a "Worked for"
    // line's isn't, and the same steps read at two sizes in one conversation.
    // Inside a turn's line, its rows keep the line's one gap: no room above or below a run of them.
    <ol
      className={`space-y-2 text-sm ${expanded && grid ? "" : "py-1"}`}
      aria-label="Tool steps"
    >
      {rows.map((step) => (
        <StepRow
          key={step.id}
          step={step}
          active={active}
          chevronRoom={chevronRoom}
          markInChevron={markInChevron}
        />
      ))}
    </ol>
  );
  // Folded, its own line shows its app; drawn open, the line it sits under does (`LineShowsApp`).
  const list = expanded ? (
    rowsList
  ) : (
    <LineShowsApp.Provider value={oneApp}>{rowsList}</LineShowsApp.Provider>
  );
  const approvals = (
    <PendingApprovals
      toolCallIds={group.steps.map((step) => step.toolCall.id)}
    />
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
          running && working
            ? working === 1
              ? "Working on a subtask…"
              : `Working on ${working} subtasks…`
            : running && appsOnly
              ? using
              : running && current
                ? `${current.label}…`
                : summarise(steps)
        }
        detail={asides.length ? asides.join(" · ") : undefined}
        running={running}
      >
        {list}
      </ToolLine>
      {approvals}
    </>
  );
}
