import type { Attachment } from "@copilotkit/react-core/v2";
import {
  chip,
  getChipsByTrigger,
  isSegmentsEmpty,
  mergeAdjacentTextSegments,
  type Segment,
  segmentsToPlainText,
  text,
} from "prompt-area/helpers";
import {
  botLinkRuns,
  botsTagged,
  botTag,
} from "@/lib/shared-conversations/mention-parts";

/**
 * Pure boundary between prompt-area segments and OpenBot's message draft model.
 */

export const AGENT_TRIGGER = "@";

/**
 * What an `@` chip's value starts with when it names a person, in a shared conversation's one list
 * of Bots and people (Slack's and Teams' `@`): the rest is their user id. A Bot's chip is its id.
 */
export const PERSON_MENTION = "person:";
export const COMMAND_TRIGGER = "/";

export type ComposerDraft = {
  /**
   * Plain text, with chips flattened back to `@Agent` / `/command`.
   *
   * A `/` chip shows a skill's name in the box, but flattens to its command (`/standup`, not
   * `/Standup notes`): the command never changes, while a skill can be renamed, so a message keeps
   * naming the skill it ran, and the transcript can find the skill again to draw its badge.
   */
  text: string;
  /**
   * The single agent this message is addressed to, or `null` to let the channel pick its default.
   *
   * Exactly one responding agent per message, which is enforced on the
   * way in by `enforceSingleAgent` rather than validated here.
   */
  agentId: string | null;
  /** Commands that survive into the sent message, in the order they were typed. */
  /** Every Bot named with a chip, in the order written, each once (a shared conversation's ask). */
  agentIds?: string[];
  /** Every person named with a chip, each once: a shared conversation notifies them. */
  personIds?: string[];
  commandIds: string[];
  isEmpty: boolean;
  attachments: Attachment[];
};

/**
 * A Bot's chip as the words carry it where a message is sent with `botTags`: `[@Sales](openbot://bot/<id>)`
 * (shared/mention-words.ts `botTag`), so the Bot picked is the one the server reaches, whatever its name
 * and however many Bots share it. A person's chip stays `@Name`: whom it names travels in `personIds`.
 */
function taggedById(segments: Segment[]): Segment[] {
  return segments.map((segment) =>
    segment.type === "chip" &&
    segment.trigger === AGENT_TRIGGER &&
    !segment.value.startsWith(PERSON_MENTION)
      ? text(botTag({ id: segment.value, name: segment.displayText }))
      : segment,
  );
}

/**
 * EVERY BOT THE WORDS TAG, AS THE SERVER AND THE DESIGN READ A TAG: each chip picked from the @ list,
 * in the order written, then each `@Name` typed by hand that exactly one of the Bots `@` offers here is
 * called (`botsTagged`, shared/mention-words.ts, the rule the server reads a sent message by). A name
 * two of them share tags nobody: which one was meant is the person's to say, never a guess.
 *
 * FOUND IN THE DESIGN (prototype `tagsIn`, `mentionParts`): "@Knowledge" typed in a subthread brings
 * Knowledge in, as picked from the list does. Read from chips alone, a typed name was an ordinary
 * message to the subthread's own Bot: Knowledge was never added and never answered.
 */
export function taggedBotIds(
  draft: Pick<ComposerDraft, "text" | "agentIds">,
  bots: readonly { id: string; name: string }[],
): string[] {
  const picked = draft.agentIds ?? [];
  const typed = botsTagged(
    draft.text,
    bots.filter((bot) => !bot.id.startsWith(PERSON_MENTION)),
  ).ids;
  return [...new Set([...picked, ...typed])];
}

/**
 * Words going back into the box (a failed send, a kept first message): every Bot link is the chip it
 * was written from again, so the message that goes next still names that Bot by its id.
 */
export function wordsToSegments(words: string): Segment[] {
  return botLinkRuns(words).map((run) =>
    "words" in run
      ? text(run.words)
      : chip({ trigger: AGENT_TRIGGER, value: run.id, displayText: run.name }),
  );
}

export function toDraft(
  segments: Segment[],
  attachments: Attachment[] = [],
  { botTags = false }: { botTags?: boolean } = {},
): ComposerDraft {
  const mentionChips = getChipsByTrigger(segments, AGENT_TRIGGER);
  const agentChips = mentionChips.filter(
    (chip) => !chip.value.startsWith(PERSON_MENTION),
  );
  const personIds = [
    ...new Set(
      mentionChips.flatMap((chip) =>
        chip.value.startsWith(PERSON_MENTION)
          ? [chip.value.slice(PERSON_MENTION.length)]
          : [],
      ),
    ),
  ];
  const commandChips = getChipsByTrigger(segments, COMMAND_TRIGGER);

  const spaced = spacedAfterChips(
    segments.map((segment) =>
      segment.type === "chip" && segment.trigger === COMMAND_TRIGGER
        ? { ...segment, displayText: segment.value }
        : segment,
    ),
  );
  return {
    text: segmentsToPlainText(botTags ? taggedById(spaced) : spaced).trim(),
    agentId: agentChips.at(-1)?.value ?? null,
    agentIds: [...new Set(agentChips.map((chip) => chip.value))],
    ...(personIds.length > 0 ? { personIds } : {}),
    commandIds: commandChips.map((chip) => chip.value),
    isEmpty: isSegmentsEmpty(segments),
    attachments,
  };
}

/**
 * ONE SPACE AFTER A CHIP, NONE BEFORE PUNCTUATION. Picking a name or a skill puts a space after its
 * chip so the person can type on, as Slack and Element do; a person who types their own space as
 * well sent "@Sales  plan" with two, and one who types a comma sent "@Sales , plan". So the words
 * right after a chip start with one space at most, and with none before punctuation (the design's
 * `mentionHTML`: "The picker adds a separating space for typing. Punctuation sits against the
 * chip."). Only the words right after a chip: every other space is the person's own.
 */
export function spacedAfterChips(segments: Segment[]): Segment[] {
  return segments.map((segment, index) => {
    const before = segments[index - 1];
    if (segment.type !== "text" || before?.type !== "chip") return segment;
    const spaced = segment.text
      .replace(/^ {2,}/, " ")
      .replace(/^ +(?=[.,!?;:)\]}’])/, "");
    return spaced === segment.text ? segment : { ...segment, text: spaced };
  });
}

/**
 * A pasted screenshot with no text is the whole feature: `isEmpty` only answers "is there text",
 * so an attachment alone must be enough to unlock Send rather than riding on top of it. An
 * upload still in flight holds the gate either way, since sending would race the file that has
 * not finished becoming a source yet.
 */
export function canSendDraft(draft: ComposerDraft): boolean {
  if (
    draft.attachments.some((attachment) => attachment.status === "uploading")
  ) {
    return false;
  }

  return draft.attachments.length > 0 || !draft.isEmpty;
}

/** Collapse multiple agent mentions to the most recent one while preserving identity on no-op. */
export function enforceSingleAgent(
  segments: Segment[],
  options: { several?: boolean } = {},
): Segment[] {
  const agentChipCount = getChipsByTrigger(segments, AGENT_TRIGGER).length;
  if (options.several || agentChipCount <= 1) {
    return segments;
  }

  let remaining = agentChipCount;
  const kept = segments.filter((segment) => {
    if (segment.type !== "chip" || segment.trigger !== AGENT_TRIGGER) {
      return true;
    }
    remaining -= 1;
    return remaining === 0;
  });

  return mergeAdjacentTextSegments(kept);
}

/**
 * What a `/command` does once it has been picked from the dropdown.
 *
 * - `chip` keeps the chip in the message, so the runtime receives it as structured data.
 * - `prompt` expands into editable text, for the channel's seeded suggested prompts.
 * - `action` runs client-side and never reaches the runtime.
 *
 * prompt-area always resolves a dropdown selection into a chip, so `prompt` and `action` are
 * applied here on the next change instead of being special-cased inside the editor.
 */
export type CommandKind = "chip" | "prompt" | "action";

export type CommandOption = {
  id: string;
  name: string;
  description?: string;
  /** Defaults to `chip`. */
  kind?: CommandKind;
  /** Text substituted for the command when `kind` is `prompt`. */
  prompt?: string;
  /** Side effect run when `kind` is `action`. */
  run?: () => void;
};

export type AppliedCommands = {
  segments: Segment[];
  /** Actions to run after the new segments are committed to state. */
  actions: (() => void)[];
};

/**
 * Rewrites `prompt` and `action` command chips, leaving `chip` commands (and everything else)
 * alone. Side effects are returned rather than run so the transform stays pure and testable.
 */
export function applyCommandChips(
  segments: Segment[],
  commands: readonly CommandOption[],
): AppliedCommands {
  const byId = new Map(commands.map((command) => [command.id, command]));
  const actions: (() => void)[] = [];
  let changed = false;

  const rewritten = segments.flatMap<Segment>((segment) => {
    if (segment.type !== "chip" || segment.trigger !== COMMAND_TRIGGER) {
      return [segment];
    }

    const command = byId.get(segment.value);
    const kind = command?.kind ?? "chip";

    if (kind === "prompt") {
      changed = true;
      return command?.prompt ? [text(command.prompt)] : [];
    }

    if (kind === "action") {
      changed = true;
      if (command?.run) {
        actions.push(command.run);
      }
      return [];
    }

    return [segment];
  });

  return {
    segments: changed ? mergeAdjacentTextSegments(rewritten) : segments,
    actions,
  };
}
