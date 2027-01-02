import type { Message } from "@ag-ui/core";
import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
import {
  type ConnectorResult,
  type ConnectorResultKind,
  connectorResultOf,
  eventsAskedFrom,
  isAppCall,
  unreadAppAnswer,
} from "@openbot/shared/connector-results";
import { readSubagentResult, SUBAGENT_TOOL } from "@openbot/shared/subagent";
import { wholeToolName } from "@openbot/shared/tool-name";
import { useQueries } from "@tanstack/react-query";
import {
  type ComponentType,
  createContext,
  useContext,
  useEffect,
  useMemo,
} from "react";
import { useAppName } from "@/components/channels/tool-activity";
import { reportAppError } from "@/lib/error-reporting";
import { subagentStepsQueryOptions } from "@/lib/subagents/queries";
import { ContactsCard } from "./contacts-card";
import { EmailsCard } from "./emails-card";
import { EventsCard } from "./events-card";
import { FilesCard } from "./files-card";
import { MessagesCard } from "./messages-card";
import { PagesCard } from "./pages-card";
import { TasksCard } from "./tasks-card";

/**
 * AN APP'S ANSWER IS DRAWN AS ITS CARD, BY THE APP, WHICHEVER BOT ASKED AND WHEREVER IT RAN.
 *
 * SEEN IN REAL USE: "is Saturday free?" read three PTO entries from Google Calendar on
 * Claude and on GPT, and the answer was words alone; the events were a folded step's raw JSON. No card
 * drew an app's answer: a Bot had to choose to draw one itself, and neither model did. Then, once the
 * app drew them, a Bot that handed the read to a helper still showed none: not in the helper's thread,
 * whose calendar answered in a shape the reader didn't know, and not in the conversation the person
 * asked in, where the helper's steps never are.
 *
 * As the leaders do it (MCP Apps, used by Claude and ChatGPT; ChatGPT's apps guidelines), the host
 * draws a connector's card from the tool's result, keyed on the call and never left to the model, and
 * the Bot's words beside it stay short. The kind is read from the answer's shape
 * (`@openbot/shared/connector-results`), so every app that answers in its vendor's shape is drawn, and
 * a Bot connected over AG-UI calling the same tools is drawn exactly as a built-in one.
 *
 * Every place a call's answer reaches the person draws it here: a turn's steps, a task's thread, a
 * subtask's steps with the turn that started it (`ConnectorResultCards`), and a task's result in the
 * conversation that asked for it (`ThreadAppCards`). Every kind has its card here: a kind added to
 * the shared list with no card is a type error.
 */
type CardProps<K extends ConnectorResultKind> = {
  appId: string;
  appName: string;
  items: Extract<ConnectorResult, { kind: K }>["items"];
  changed: boolean;
  /** When the reads asked their records from (a calendar's window), where a call said. */
  from?: string | undefined;
};

export const CONNECTOR_CARDS: {
  [K in ConnectorResultKind]: ComponentType<CardProps<K>>;
} = {
  events: EventsCard,
  emails: EmailsCard,
  messages: MessagesCard,
  files: FilesCard,
  pages: PagesCard,
  tasks: TasksCard,
  contacts: ContactsCard,
};

/**
 * Inside a turn's folded "Worked for" line: its steps draw no card there, since the line draws its
 * steps' cards once, under itself, where they stay in view (`chat-transcript.tsx`).
 */
export const InWorkFold = createContext(false);

export type Call = {
  toolCall: { id: string; function: { name: string; arguments?: string } };
  result?: string;
};

/**
 * What each answer reads as, kept by the answer's text: a conversation is drawn again at every event
 * of a turn streaming, and an answer already read is not parsed again. The oldest go first.
 */
const read = new Map<string, ConnectorResult | null>();
const MOST_KEPT = 256;

function resultOf(text: string): ConnectorResult | null {
  const kept = read.get(text);
  if (kept !== undefined) return kept;
  const result = connectorResultOf(text);
  if (read.size >= MOST_KEPT) {
    const oldest = read.keys().next().value;
    if (oldest !== undefined) read.delete(oldest);
  }
  read.set(text, result);
  return result;
}

export type ConnectorCard = {
  key: string;
  appId: string;
  result: ConnectorResult;
  /** The earliest moment the card's reads asked from, where they said (`eventsAskedFrom`). */
  from?: string;
};

/** An app's answer no reader knew: which app and tool, and the answer's own keys, never its content. */
export type UnreadAnswer = { appId: string; tool: string; keys: string[] };

/**
 * The cards a run of calls draws: one per app and kind, its calls' records together, each once. Two
 * reads of two calendars for one question are one agenda, as the person asked one thing. Only an
 * app's calls (`mcp__<app>__…`, `isAppCall`, as the server reads them to tell the Bot), never
 * OpenBot's own (Routines, settings: cards of their own) nor a web search, and only an answer: a
 * call still running, refused or failed draws none. With them, each app's answer of a card's kind
 * that no reader knew (`unreadAppAnswer`), so it is said rather than passed over.
 */
export function readAppCalls(calls: readonly Call[]): {
  cards: ConnectorCard[];
  unread: UnreadAnswer[];
} {
  const cards = new Map<string, ConnectorCard & { seen: Set<string> }>();
  const unread: UnreadAnswer[] = [];
  for (const call of calls) {
    const name = call.toolCall.function.name;
    if (!name.startsWith("mcp__") || typeof call.result !== "string") continue;
    const [, appId = "", ...rest] = name.split("__");
    const tool = rest.join("__");
    if (!isAppCall(appId, tool)) continue;
    const result = resultOf(call.result);
    if (!result) {
      // A name cut short for the wire reads by the whole name it stands for (`wholeToolName`).
      const whole = wholeToolName(name).split("__").slice(2).join("__");
      const keys = unreadAppAnswer(whole || tool, call.result);
      if (keys) unread.push({ appId, tool: whole || tool, keys });
      continue;
    }
    const key = `${appId}\u0001${result.kind}\u0001${result.changed}`;
    const card = cards.get(key) ?? {
      key: `${call.toolCall.id}:${result.kind}`,
      appId,
      result: { ...result, items: [] } as ConnectorResult,
      seen: new Set<string>(),
    };
    const from =
      result.kind === "events"
        ? eventsAskedFrom(call.toolCall.function.arguments)
        : undefined;
    if (
      from !== undefined &&
      (card.from === undefined || Date.parse(from) < Date.parse(card.from))
    )
      card.from = from;
    for (const item of result.items) {
      const same = item.link ?? JSON.stringify(item);
      if (card.seen.has(same)) continue;
      card.seen.add(same);
      (card.result.items as unknown[]).push(item);
    }
    cards.set(key, card);
  }
  return {
    cards: [...cards.values()].map(({ seen: _seen, ...card }) => card),
    unread,
  };
}

/** The cards a run of calls draws (`readAppCalls`). */
export function connectorCardsOf(calls: readonly Call[]): ConnectorCard[] {
  return readAppCalls(calls).cards;
}

/**
 * The calls in a thread's messages, each with its answer: how a helper's thread (a task's, a
 * subtask's) is read for the cards its apps answered.
 */
export function callsOfMessages(messages: readonly Message[]): Call[] {
  const answers = new Map<string, string>();
  for (const message of messages)
    if (message.role === "tool")
      answers.set(
        message.toolCallId,
        typeof message.content === "string"
          ? message.content
          : JSON.stringify(message.content),
      );
  const calls: Call[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const toolCall of message.toolCalls ?? []) {
      const result = answers.get(toolCall.id);
      calls.push({
        toolCall: {
          id: toolCall.id,
          function: {
            name: toolCall.function.name,
            arguments: toolCall.function.arguments,
          },
        },
        ...(result !== undefined ? { result } : {}),
      });
    }
  }
  return calls;
}

/**
 * Each answer no reader knew, told to OpenBot once per app and tool in this page, as an error the
 * app caught would be: by its keys alone (`unreadAppAnswer`), so the shape is read the day it lands.
 */
const told = new Set<string>();

/** The error an unread answer is told as, named for what it is. */
export class UnreadAppAnswer extends Error {
  override name = "UnreadAppAnswer";
}

function tellUnread(unread: readonly UnreadAnswer[]): void {
  for (const { appId, tool, keys } of unread) {
    const which = `${appId}/${tool}`;
    if (told.has(which)) continue;
    told.add(which);
    reportAppError(
      "window_error",
      new UnreadAppAnswer(
        `No card could be read from ${which}'s answer (keys: ${keys.join(", ")})`,
      ),
    );
  }
}

/**
 * The calls a subtask made in its own thread, for each finished subtask among `calls`: a subtask is
 * the same Bot run on part of the work, and what its apps answered is part of the answer its turn
 * gives. Read once it has finished, with the read its row makes once opened (the same query), and
 * only one level down: a subtask's own subtasks are its business, as its row's steps are.
 */
function useSubtaskCalls(calls: readonly Call[], enabled: boolean): Call[] {
  const chat = useCopilotChatConfiguration();
  const subtasks = enabled
    ? calls.flatMap((call) => {
        if (
          call.toolCall.function.name !== SUBAGENT_TOOL ||
          typeof call.result !== "string"
        )
          return [];
        const result = readSubagentResult(call.result);
        return result && "answer" in result
          ? [{ toolCallId: call.toolCall.id, threadId: result.threadId }]
          : [];
      })
    : [];
  const threads = useQueries({
    queries: subtasks.map((subtask) =>
      subagentStepsQueryOptions({
        toolCallId: subtask.toolCallId,
        parentThreadId: chat?.threadId,
        threadId: subtask.threadId,
        agentId: chat?.agentId ?? "default",
        live: false,
      }),
    ),
  });
  return threads.flatMap((thread) =>
    thread.data?.availability === "ready"
      ? callsOfMessages(thread.data.messages)
      : [],
  );
}

/** The cards of a run of calls, and of its finished subtasks' calls, in the order their apps answered. */
export function ConnectorResultCards({ calls }: { calls: readonly Call[] }) {
  const folded = useContext(InWorkFold);
  const inner = useSubtaskCalls(calls, !folded);
  return folded ? null : <AppCards calls={[...calls, ...inner]} />;
}

/** The cards of the calls a thread holds: a task's, drawn with its result where it was asked for. */
export function ThreadAppCards({ messages }: { messages: readonly Message[] }) {
  const calls = useMemo(() => callsOfMessages(messages), [messages]);
  return <AppCards calls={calls} />;
}

function AppCards({ calls }: { calls: readonly Call[] }) {
  const appName = useAppName();
  // Read again only when a call is added or answered: a call's answer arrives once and stays.
  const answers = calls
    .map((call) => `${call.toolCall.id}\u0001${call.result?.length ?? -1}`)
    .join("\u0002");
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on what the cards are drawn from.
  const { cards, unread } = useMemo(() => readAppCalls(calls), [answers]);
  useEffect(() => tellUnread(unread), [unread]);
  if (cards.length === 0) return null;
  return (
    <div className="flex flex-col" data-slot="connector-cards">
      {cards.map((card) => (
        <ConnectorResultCard
          appId={card.appId}
          appName={appName(card.appId)}
          from={card.from}
          key={card.key}
          result={card.result}
        />
      ))}
    </div>
  );
}

/** One app's answer as its card. */
export function ConnectorResultCard({
  appId,
  appName,
  result,
  from,
}: {
  appId: string;
  appName: string;
  result: ConnectorResult;
  from?: string | undefined;
}) {
  const Card = CONNECTOR_CARDS[result.kind] as ComponentType<
    CardProps<ConnectorResultKind>
  >;
  return (
    <Card
      appId={appId}
      appName={appName}
      changed={result.changed}
      from={from}
      items={result.items}
    />
  );
}
