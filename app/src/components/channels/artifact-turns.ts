import { isArtifactTool } from "@openbot/shared/artifacts/tools";
import { artifactToolView } from "@/lib/artifacts/tool-view";
import type { VisibleChatItem } from "./chat-messages";
import { startsAPlan } from "./plan-turns";

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/** The arguments a call was made with, or nothing when they don't read as an object. */
function given(args: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(args);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The artifact and version an answered call draws as the artifact's own card (`ArtifactCard`), or
 * null when it draws anything else: a call still on its way, a refusal, a rename, a search, a
 * history, a share, an export. Read through the same `artifactToolView` the card is drawn from, so
 * what counts as a card here is what is drawn as one.
 */
function cardOf(item: ToolItem): { id: string; version: number } | null {
  const { name, arguments: args } = item.toolCall.function;
  if (!isArtifactTool(name) || item.result === undefined) return null;
  const view = artifactToolView({
    name,
    given: given(args),
    result: item.result,
    arriving: false,
  });
  return view.view === "card"
    ? { id: view.artifact.id, version: view.artifact.version }
    : null;
}

/**
 * One card per artifact in a turn: the first card the turn drew for an artifact keeps its place and
 * shows the newest version the turn reached.
 *
 * FOUND IN DOGFOODING (1.2.14, OpenBot Desktop on Cloud): a Bot made a decision brief, said "The
 * brief is ready. I'm checking the saved version before handing it over.", and read it back with
 * `artifact_read`. The read drew the artifact's card again, so the turn showed the same "Document ·
 * v1" card twice, and it read as the brief being sent twice. Every write and every read draws the
 * artifact's card, so the same happened to a Bot that made an artifact and then edited it, fixed a
 * page's build warnings, or read it before changing it: a card for each call, one under the other.
 *
 * Claude updates an artifact in place and keeps its versions behind a version selector; ChatGPT's
 * canvas and Gemini's Canvas are one document the assistant edits, with earlier versions a step
 * back. None draws the same document again for each change, or for reading it. So here, as a plan
 * is drawn once per job (`latestPlanPerTurn`) and an app's card once per reply
 * (`dropRepeatedAppCards`):
 *
 * - The first card a turn draws for an artifact stays where it was drawn, under the same row key.
 * - A later call in the turn that would draw the same artifact's card is left out. When it reached a
 *   newer version (an edit, a rewrite, a patch, a restore, or a read of a version someone else made
 *   meanwhile), the first card is drawn from its answer, so it shows that version and what changed.
 *   A read of the version already shown changes nothing, and the card keeps the note its write gave.
 * - A later call still on its way keeps its own line ("Editing an artifact"), so the person sees the
 *   work while it runs; once answered, it is the card above.
 * - Everything else stays as it was drawn: a refusal or a failed edit, a rename, a share, the
 *   versions, an export, a search. Those say something the card does not.
 *
 * Per turn, where `startsAPlan` says one starts, so a later turn that changes the artifact again has
 * its own card, and the earlier one says it has been updated since. Read from the stored messages
 * alone, so a conversation opened again draws what the turn drew, whichever Bot made the calls: the
 * server answers every artifact tool alike for a built-in Bot and a connected one.
 */
export function oneCardPerArtifact(
  items: readonly VisibleChatItem[],
): VisibleChatItem[] {
  const out: VisibleChatItem[] = [];
  /** Where each artifact's card is in `out`, and the version it shows, for the turn under way. */
  let drawn = new Map<string, { at: number; version: number }>();
  for (const item of items) {
    if (startsAPlan(item)) {
      drawn = new Map();
      out.push(item);
      continue;
    }
    const card = item.kind === "tool" ? cardOf(item) : null;
    if (!card || item.kind !== "tool") {
      out.push(item);
      continue;
    }
    const first = drawn.get(card.id);
    if (!first) {
      drawn.set(card.id, { at: out.length, version: card.version });
      out.push(item);
      continue;
    }
    if (card.version <= first.version) continue;
    // The first card, drawn from the newer answer: its row and its call keep their ids.
    const kept = out[first.at] as ToolItem;
    out[first.at] = {
      ...kept,
      toolCall: {
        ...kept.toolCall,
        function: {
          ...kept.toolCall.function,
          arguments: item.toolCall.function.arguments,
        },
      },
      result: item.result,
    };
    first.version = card.version;
  }
  return out;
}
