import {
  type ConnectorResult,
  type ConnectorResultKind,
  connectorResultOf,
  isAppCall,
} from "@openbot/shared/connector-results";
import { type ComponentType, createContext, useContext, useMemo } from "react";
import { useAppName } from "@/components/channels/tool-activity";
import { ContactsCard } from "./contacts-card";
import { EmailsCard } from "./emails-card";
import { EventsCard } from "./events-card";
import { FilesCard } from "./files-card";
import { MessagesCard } from "./messages-card";
import { PagesCard } from "./pages-card";
import { TasksCard } from "./tasks-card";

/**
 * AN APP'S ANSWER IS DRAWN AS ITS CARD, BY THE APP, WHICHEVER BOT ASKED.
 *
 * SEEN IN REAL USE: "is Saturday free?" read three PTO entries from Google Calendar on
 * Claude and on GPT, and the answer was words alone; the events were a folded step's raw JSON. No card
 * drew an app's answer: a Bot had to choose to draw one itself, and neither model did.
 *
 * As the leaders do it (MCP Apps, used by Claude and ChatGPT; ChatGPT's apps guidelines), the host
 * draws a connector's card from the tool's result, keyed on the call and never left to the model, and
 * the Bot's words beside it stay short. The kind is read from the answer's shape
 * (`@openbot/shared/connector-results`), so every app that answers in its vendor's shape is drawn, and
 * a Bot connected over AG-UI calling the same tools is drawn exactly as a built-in one.
 *
 * Every kind has its card here: a kind added to the shared list with no card is a type error.
 */
type CardProps<K extends ConnectorResultKind> = {
  appId: string;
  appName: string;
  items: Extract<ConnectorResult, { kind: K }>["items"];
  changed: boolean;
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

type Call = {
  toolCall: { id: string; function: { name: string } };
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
};

/**
 * The cards a run of calls draws: one per app and kind, its calls' records together, each once. Two
 * reads of two calendars for one question are one agenda, as the person asked one thing. Only an
 * app's calls (`mcp__<app>__…`, `isAppCall`, as the server reads them to tell the Bot), never
 * OpenBot's own (Routines, settings: cards of their own) nor a web search, and only an answer: a
 * call still running, refused or failed draws none.
 */
export function connectorCardsOf(calls: readonly Call[]): ConnectorCard[] {
  const cards = new Map<string, ConnectorCard & { seen: Set<string> }>();
  for (const call of calls) {
    const name = call.toolCall.function.name;
    if (!name.startsWith("mcp__") || typeof call.result !== "string") continue;
    const [, appId = "", ...tool] = name.split("__");
    if (!isAppCall(appId, tool.join("__"))) continue;
    const result = resultOf(call.result);
    if (!result) continue;
    const key = `${appId}\u0001${result.kind}\u0001${result.changed}`;
    const card = cards.get(key) ?? {
      key: `${call.toolCall.id}:${result.kind}`,
      appId,
      result: { ...result, items: [] } as ConnectorResult,
      seen: new Set<string>(),
    };
    for (const item of result.items) {
      const same = item.link ?? JSON.stringify(item);
      if (card.seen.has(same)) continue;
      card.seen.add(same);
      (card.result.items as unknown[]).push(item);
    }
    cards.set(key, card);
  }
  return [...cards.values()].map(({ seen: _seen, ...card }) => card);
}

/** The cards of a run of calls, in the order their apps answered. */
export function ConnectorResultCards({ calls }: { calls: readonly Call[] }) {
  const folded = useContext(InWorkFold);
  const appName = useAppName();
  // Read again only when a call is added or answered: a call's answer arrives once and stays.
  const answers = calls
    .map((call) => `${call.toolCall.id}\u0001${call.result?.length ?? -1}`)
    .join("\u0002");
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on what the cards are drawn from.
  const cards = useMemo(() => connectorCardsOf(calls), [answers]);
  if (folded || cards.length === 0) return null;
  return (
    <div className="flex flex-col" data-slot="connector-cards">
      {cards.map((card) => (
        <ConnectorResultCard
          appId={card.appId}
          appName={appName(card.appId)}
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
}: {
  appId: string;
  appName: string;
  result: ConnectorResult;
}) {
  const Card = CONNECTOR_CARDS[result.kind] as ComponentType<
    CardProps<ConnectorResultKind>
  >;
  return (
    <Card
      appId={appId}
      appName={appName}
      changed={result.changed}
      items={result.items}
    />
  );
}
