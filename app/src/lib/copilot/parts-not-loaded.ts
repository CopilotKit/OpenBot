import { type AbstractAgent, EventType } from "@copilotkit/react-core/v2";
import {
  OTHER_PART,
  PARTS_NOT_LOADED,
  type PartNotLoadedRead,
  readPartsNotLoaded,
  samePart,
} from "@openbot/shared/parts-not-loaded";
import { useEffect, useState } from "react";

/**
 * The parts of a Bot that didn't load as a run started, said where it happened.
 *
 * A run goes on without an optional part of its Bot that failed to load or took too long (its
 * instructions, memory, skills, apps, computer, what it knows about the person, other tools), so the
 * Bot still answers. The run says which in plain AG-UI, so any Bot can (api/asyncapi.yaml,
 * `AgUiEvent`): `CUSTOM` named `openbot.parts-not-loaded`, `{ parts: [{ part, reason }] }`, before
 * anything the Bot says. Read with the one reader the server shares (`readPartsNotLoaded`).
 *
 * The leaders, searched 17 Dec 2026, all go on without the part and say briefly which one, with the
 * way to fix it: Claude Code marks an MCP server that failed to connect in `/mcp` with Reconnect, and
 * "the run continues without the server's tools" (code.claude.com/docs/en/mcp); Gemini CLI says "MCP
 * issues detected. Run /mcp list for status"; Cursor marks the server red in Settings and runs on.
 *
 * Drawn above what the Bot said next, as a model switch is (`model-fallback.ts`): the event is
 * stored with the run's others and replayed in order when the conversation opens again, so the same
 * note is drawn in the same place after a reload. A run that said nothing after it draws none: the
 * turn's own notice says why it ended.
 */
export type PartsNotLoaded = readonly PartNotLoadedRead[];

/** How a part is named in the note's sentence, and whether that is one thing or several. */
const PART_WORDS: Record<
  PartNotLoadedRead["part"],
  { words: string; plural: boolean }
> = {
  instructions: { words: "your instructions", plural: true },
  memory: { words: "your memory", plural: false },
  skills: { words: "its skills", plural: true },
  apps: { words: "its connectors", plural: true },
  computer: { words: "its computer", plural: false },
  profile: { words: "what it knows about you", plural: false },
  tools: { words: "some of its tools", plural: true },
  [OTHER_PART]: { words: "part of what it usually has", plural: false },
};

/** "a", "a and b", "a, b and c". */
function listed(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/**
 * The note's words: what the Bot went on without, and why. "The Bot went on without its skills,
 * because they didn't load." Took too long, when every part was slow. "Went on", because the note is
 * drawn while the Bot is still working and stays there once it has answered: it is true at both.
 *
 * An app that didn't answer a call during the run is named, as claude.ai says "Couldn't reach the
 * MCP server" (claude.com/docs/connectors/building/troubleshooting, read 17 Dec 2026): "The Bot
 * couldn't reach Notion, so it went on without it." Or "Notion didn't answer in time", when every
 * named app was slow. A sentence of its own after the parts' one.
 */
export function partsNotLoadedLine(parts: PartsNotLoaded): string {
  const unnamed = parts.filter(({ name }) => !name);
  const named = parts.filter(
    (each): each is PartNotLoadedRead & { name: string } => Boolean(each.name),
  );
  const said: string[] = [];
  if (unnamed.length > 0) {
    const each = unnamed.map(({ part }) => PART_WORDS[part]);
    const what = listed(each.map(({ words }) => words));
    const they =
      each.length > 1 || each.some(({ plural }) => plural) ? "they" : "it";
    const why = unnamed.every(({ reason }) => reason === "slow")
      ? "took too long to load"
      : "didn't load";
    said.push(`The Bot went on without ${what}, because ${they} ${why}.`);
  }
  if (named.length > 0) {
    const apps = listed(named.map(({ name }) => name));
    const them = named.length === 1 ? "it" : "them";
    said.push(
      named.every(({ reason }) => reason === "slow")
        ? `${apps} didn't answer in time, so the Bot went on without ${them}.`
        : `The Bot couldn't reach ${apps}, so it went on without ${them}.`,
    );
  }
  return said.join(" ");
}

/**
 * The note's end: when it is tried again, and whether there is anything to do. Nothing is tried
 * until the person sends another message, so it says that. A connector, named or not, can be waiting
 * for the person to renew its sign-in, which a run can't always tell from one that is down, so the
 * note says where to look if it goes on. Every other part is OpenBot's own to read.
 */
export function partsNotLoadedNext(parts: PartsNotLoaded): string {
  return parts.some(({ part }) => part === "apps")
    ? "It tries again with your next message. If this keeps happening, check the connection in Connectors."
    : "It tries again with your next message, so there's nothing you need to do.";
}

/** Where a part is set up: the screen the note links to, and its button's words. */
export type PartFix = { label: string; to: string };

const FIXES: Partial<Record<PartNotLoadedRead["part"], PartFix>> = {
  instructions: { label: "Open Settings", to: "/settings" },
  profile: { label: "Open Settings", to: "/settings" },
  memory: { label: "Open Memory", to: "/memory" },
  skills: { label: "Open Skills", to: "/skills" },
  apps: { label: "Open Connectors", to: "/connections" },
  computer: { label: "Open Computer", to: "/settings/computer" },
};

/** The screens that set the parts up, each once, in the parts' order. None for other tools. */
export function partsNotLoadedFixes(parts: PartsNotLoaded): PartFix[] {
  const fixes: PartFix[] = [];
  for (const { part } of parts) {
    const fix = FIXES[part];
    if (fix && !fixes.some(({ to }) => to === fix.to)) fixes.push(fix);
  }
  return fixes;
}

/** A CUSTOM event's name, when it is one. */
function customName(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const { type, name } = event as { type?: unknown; name?: unknown };
  if (type !== EventType.CUSTOM) return null;
  return typeof name === "string" ? name : "";
}

/** The ids what the Bot said next goes by, as `model-fallback.ts` reads them. */
function saidIds(event: unknown): string[] {
  if (!event || typeof event !== "object") return [];
  const { type, messageId, toolCallId, parentMessageId } = event as Record<
    string,
    unknown
  >;
  const ids =
    type === EventType.TEXT_MESSAGE_START ||
    type === EventType.TEXT_MESSAGE_CHUNK
      ? [messageId]
      : type === EventType.TOOL_CALL_START || type === EventType.TOOL_CALL_CHUNK
        ? [toolCallId, parentMessageId]
        : [];
  return ids.filter((id): id is string => typeof id === "string" && id !== "");
}

/**
 * Tells `onChange` the parts each run said didn't load, by the ids of what the Bot said next, as
 * each is placed. Live and replayed alike. A run that says more parts before it speaks has them all
 * in one note. Returns the function that stops.
 */
export function watchPartsNotLoaded(
  agent: Pick<AbstractAgent, "subscribe">,
  onChange: (notes: ReadonlyMap<string, PartsNotLoaded>) => void,
): () => void {
  const placed = new Map<string, PartsNotLoaded>();
  // Said, and nothing after it yet.
  let pending: PartNotLoadedRead[] = [];
  const subscription = agent.subscribe({
    onRunInitialized: () => {
      pending = [];
    },
    onEvent: ({ event }) => {
      if (customName(event) === PARTS_NOT_LOADED) {
        for (const read of readPartsNotLoaded(
          (event as { value?: unknown }).value,
        ))
          if (!pending.some((kept) => samePart(kept, read))) pending.push(read);
        return;
      }
      if (pending.length === 0) return;
      const ids = saidIds(event);
      if (ids.length === 0) return;
      const note: PartsNotLoaded = pending;
      for (const id of ids) placed.set(id, note);
      pending = [];
      onChange(new Map(placed));
    },
    onRunFinalized: () => {
      pending = [];
    },
    onRunFailed: () => {
      pending = [];
    },
  });
  return () => subscription.unsubscribe();
}

const NONE: ReadonlyMap<string, PartsNotLoaded> = new Map();

/** Every note this agent's runs have said, by the ids of what came after (`watchPartsNotLoaded`). */
export function usePartsNotLoaded(
  agent: Pick<AbstractAgent, "subscribe">,
): ReadonlyMap<string, PartsNotLoaded> {
  const [notes, setNotes] = useState(NONE);
  useEffect(() => {
    setNotes(NONE);
    return watchPartsNotLoaded(agent, setNotes);
  }, [agent]);
  return notes;
}
