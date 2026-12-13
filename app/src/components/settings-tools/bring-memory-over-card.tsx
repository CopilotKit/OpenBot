import { Badge } from "@/components/gallery/frame";
import { CopyButton } from "@/components/copy-button";
import { IconBrain, IconListCheck } from "@/components/icons";
import { PromptBlock } from "@/components/imports/prompt-block";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { CardRows } from "./admin-card-parts";
import { MemoryRow, memoryOf } from "./manage-memory-card";
import { counted, isObject, Labelled, text } from "./skills-card-parts";

/**
 * Bringing memory over from another assistant, in the conversation: `manage_memory`'s `get_prompt`
 * and `bring_over`, drawn as Memory's Bring memory from another assistant draws the same steps.
 *
 * - The prompt: the memory prompt whole, with its Copy button, as the screen's "Copy this prompt".
 * - While the person decides: each memory the answer holds, as a row of Memory, marked New or
 *   Already known, and the instructions it adds to standing instructions.
 * - Once added: what came over, in the screen's own sentence, and each memory it added as Memory
 *   lists it.
 *
 * Read only from the tool's structured output and the call's arguments, so the card is the same live
 * and after a reload. Stacked for the chat column: one row under the next, never side by side.
 */

/** What the answer holds, and once added, what was kept. */
export type BringOver = {
  assistant: string;
  memories: { content: string; known: boolean }[];
  instructions: string[];
  kept: NonNullable<ReturnType<typeof memoryOf>>[];
  added: number | null;
  unchanged: number | null;
  skipped: number | null;
  instructionsOutcome: string | null;
  notes: string[];
};

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(text).filter(Boolean) : [];

/** What a result or a preview says it brings over, or null when it says nothing. */
export function bringOverOf(value: unknown): BringOver | null {
  if (!isObject(value)) return null;
  const memories = Array.isArray(value.memories)
    ? value.memories.flatMap((memory) =>
        isObject(memory) && text(memory.content)
          ? [{ content: text(memory.content), known: memory.known === true }]
          : [],
      )
    : [];
  const instructions = strings(value.instructions);
  if (!memories.length && !instructions.length) return null;
  return {
    assistant: text(value.assistant) || "another assistant",
    memories,
    instructions,
    kept: Array.isArray(value.kept)
      ? value.kept.flatMap((memory) => memoryOf(memory) ?? [])
      : [],
    added: count(value.added),
    unchanged: count(value.unchanged),
    skipped: count(value.skipped),
    instructionsOutcome: text(value.instructionsOutcome) || null,
    notes: strings(value.notes),
  };
}

/** The memories listed one by one; the rest are counted in a last line. */
const SHOWN = 8;

/**
 * What came over, in the words the screen says it in: "6 memories: 6 new. Its instructions are in
 * your standing instructions now."
 */
export function broughtSaid(brought: BringOver): string {
  const added = brought.added ?? 0;
  const unchanged = brought.unchanged ?? 0;
  const skipped = brought.skipped ?? 0;
  const facts = added + unchanged + skipped;
  const parts = [
    added ? `${added} new` : null,
    unchanged ? `${unchanged} already known` : null,
    skipped ? `${skipped} left out` : null,
  ].filter(Boolean);
  const about = facts
    ? `${counted(facts, "memory", "memories")}: ${parts.join(", ")}.`
    : null;
  const instructions =
    brought.instructionsOutcome === "added"
      ? "Its instructions are in your standing instructions now."
      : brought.instructionsOutcome === "unchanged"
        ? "Its instructions were already in your standing instructions."
        : null;
  return [about, instructions].filter(Boolean).join(" ") || "Nothing new.";
}

/** The memory prompt, with its Copy button: what the person pastes into the other assistant. */
export function MemoryPromptBody({ prompt }: { prompt: string }) {
  return (
    <div className="flex flex-col gap-3" data-bring-over="prompt">
      <div className="flex items-start justify-between gap-3">
        <p className="text-muted-foreground text-sm">
          Paste it into a new chat in ChatGPT, Claude, Gemini or Grok, then
          paste its whole answer here.
        </p>
        <CopyButton label="Copy the prompt" text={prompt} />
      </div>
      <PromptBlock label="The memory prompt" prompt={prompt} />
    </div>
  );
}

/** One memory the answer holds, before it is added: its words, and whether it is new. */
function ProposedRow({ memory }: { memory: BringOver["memories"][number] }) {
  return (
    <Item data-memory size="sm">
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none w-auto whitespace-pre-wrap break-words">
          {memory.content}
        </ItemTitle>
      </ItemContent>
      <ItemActions>
        <Badge tone={memory.known ? "neutral" : "positive"}>
          {memory.known ? "Already known" : "New"}
        </Badge>
      </ItemActions>
    </Item>
  );
}

function More({ more }: { more: number }) {
  if (more <= 0) return null;
  return (
    <>
      <Separator />
      <p className="px-3 py-2.5 text-muted-foreground text-xs">
        And {counted(more, "more memory", "more memories")}.
      </p>
    </>
  );
}

/** The instructions the answer adds to standing instructions, one per line. */
function InstructionRows({ instructions }: { instructions: string[] }) {
  return (
    <Labelled label="Added to your standing instructions">
      <CardRows>
        {instructions.map((line, index) => (
          <div data-instruction key={line}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconListCheck />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="line-clamp-none w-auto whitespace-pre-wrap break-words font-normal">
                  {line}
                </ItemTitle>
              </ItemContent>
            </Item>
          </div>
        ))}
      </CardRows>
    </Labelled>
  );
}

/**
 * What the answer would add, while the person decides: each memory, new or already known, and the
 * instructions.
 */
export function BringOverProposal({ brought }: { brought: BringOver }) {
  // New first: those are what the person is asked about.
  const ordered = [
    ...brought.memories.filter((memory) => !memory.known),
    ...brought.memories.filter((memory) => memory.known),
  ];
  const shown = ordered.slice(0, SHOWN);
  return (
    <div className="flex flex-col gap-3" data-bring-over="proposal">
      {shown.length ? (
        <Labelled label={`From ${brought.assistant}`}>
          <CardRows>
            {shown.map((memory, index) => (
              <div key={memory.content}>
                {index > 0 ? <Separator /> : null}
                <ProposedRow memory={memory} />
              </div>
            ))}
            <More more={ordered.length - shown.length} />
          </CardRows>
        </Labelled>
      ) : null}
      {brought.instructions.length ? (
        <InstructionRows instructions={brought.instructions} />
      ) : null}
    </div>
  );
}

/** What was added, once the person allowed it: the screen's sentence, and each memory as Memory lists it. */
export function BringOverResult({ brought }: { brought: BringOver }) {
  const shown = brought.kept.slice(0, SHOWN);
  return (
    <div className="flex flex-col gap-3" data-bring-over="result">
      <p className="text-sm" role="status">
        {broughtSaid(brought)}
      </p>
      {shown.length ? (
        <Labelled label="Added to memory">
          <CardRows>
            {shown.map((memory, index) => (
              <div key={memory.content}>
                {index > 0 ? <Separator /> : null}
                <MemoryRow memory={memory} />
              </div>
            ))}
            <More more={brought.kept.length - shown.length} />
          </CardRows>
        </Labelled>
      ) : (
        <CardRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconBrain />
            </ItemMedia>
            <ItemContent>
              <ItemTitle className="w-auto">
                Your Bots already know everything in that answer.
              </ItemTitle>
            </ItemContent>
          </Item>
        </CardRows>
      )}
      {brought.instructionsOutcome === "added" &&
      brought.instructions.length ? (
        <InstructionRows instructions={brought.instructions} />
      ) : null}
      {brought.notes.length ? (
        <ul className="flex flex-col gap-1 text-muted-foreground text-xs">
          {brought.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
