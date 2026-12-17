import { type AbstractAgent, EventType } from "@copilotkit/react-core/v2";
import {
  OTHER_PART,
  PARTS_NOT_LOADED,
  type PartNotLoadedRead,
  readPartsNotLoaded,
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

/** How a part is named in the note's sentence. */
const PART_WORDS: Record<PartNotLoadedRead["part"], string> = {
  instructions: "your instructions",
  memory: "your memory",
  skills: "its skills",
  apps: "its apps",
  computer: "its computer",
  profile: "what it knows about you",
  tools: "some of its tools",
  [OTHER_PART]: "part of what it usually has",
};

/** "a", "a and b", "a, b and c". */
function listed(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/**
 * The note's words: what the Bot answered without, and why. "The Bot answered without your memory
 * and its apps, because they didn't load." Took too long, when every part was slow.
 */
export function partsNotLoadedLine(parts: PartsNotLoaded): string {
  const what = listed(parts.map(({ part }) => PART_WORDS[part]));
  const they = parts.length === 1 ? "it" : "they";
  const why = parts.every(({ reason }) => reason === "slow")
    ? "took too long to load"
    : "didn't load";
  return `The Bot answered without ${what}, because ${they} ${why}.`;
}

/** Where a part is set up: the screen the note links to, and its button's words. */
export type PartFix = { label: string; to: string };

const FIXES: Partial<Record<PartNotLoadedRead["part"], PartFix>> = {
  instructions: { label: "Open Settings", to: "/settings" },
  profile: { label: "Open Settings", to: "/settings" },
  memory: { label: "Open Memory", to: "/memory" },
  skills: { label: "Open Skills", to: "/skills" },
  apps: { label: "Open Apps", to: "/connections" },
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
          if (!pending.some(({ part }) => part === read.part))
            pending.push(read);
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
