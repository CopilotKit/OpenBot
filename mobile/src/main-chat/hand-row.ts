import type { ConversationMessage, Task } from "../api";
import { listWords } from "../shared-copy/inbox-words";
import { type JobStanding, jobStanding } from "../shared-copy/job-end";
import {
  JOB_COULD_NOT_FINISH_WORD,
  JOB_DONE_WORD,
  JOB_HELD_LABEL,
  JOB_STOPPED_WORD,
} from "../shared-copy/job-end-words";
import type { ShownWork } from "./shown-work";
import type { WorkTag } from "./work-tags";

/**
 * WHERE A BOT HANDED WORK OUT, IN A MAIN CHAT OR A SUBTHREAD: ONE ROW UNDER ITS REPLY, AS ON THE WEB.
 *
 * The design's live work reference (its `.linkedWork`, drawn in the phone captures of "Delegation in
 * progress"): the Bot's orb with the other Bot's tucked under it, the work's subject, and the way into
 * the work. The phone drew a hand-off as a count of the Bot's tool calls ("1 tool"), so the person
 * never saw which Bot the work went to, or reached it from the chat.
 *
 * Read from what the server says, never from the words: the message's work tag says it took a job on
 * (`acknowledgement`), `shownWork` says which of its mentions is the job's live one, and the task says
 * who works on it. The other Bot is the one the task reached (`with`), whenever it joined the person's
 * Bots and whether or not the person tagged it, else the agent the Bot handed it to (`agent`), as on
 * the web app's row (app/src/components/tasks/hand-row.tsx).
 */

/** Where the work stands, as the row says it: the one rule every surface reads (`jobStanding`). */
export type HandRowState = JobStanding;

/** In the web app's words for each (app/src/components/tasks/task-thread.tsx `STATE`). */
const STATE_WORDS: Record<HandRowState, string> = {
  working: "Working",
  needs: listWords(true).input,
  // The person took the job over: theirs, never a stop and never still the Bot's work.
  held: JOB_HELD_LABEL,
  done: JOB_DONE_WORD,
  failed: JOB_COULD_NOT_FINISH_WORD,
  stopped: JOB_STOPPED_WORD,
  stopped_short: JOB_STOPPED_WORD,
};

/**
 * Where the job stands, by the rule the web app's row reads (`cardState` is shared/job-end.ts
 * `jobStanding`), from its generated copy here, never a second hand copy. FOUND IN 1.5 (staging, 2
 * Jan 2027): a job the person took over read "Working" on the phone's row, where the web's said
 * "You took over": the phone kept its own copy of the rule, from before the web learned `held`.
 */
export function handRowState(
  task: Pick<Task, "status" | "jobState" | "stoppedAt"> | undefined,
): HandRowState {
  return jobStanding(task);
}

/** A Bot as the row draws it: its orb from its seed and finish; neutral where there is no record. */
export type RowBot = {
  id: string;
  name: string;
  seed: string | null;
  finish: string | null | undefined;
};

export type HandRowShown = {
  /** The work's subject, which leads into it. */
  title: string;
  lead: RowBot;
  /** The other Bot (or agent) the work went to, once the server says it reached one. */
  partner: RowBot | null;
  /** Who works on it and where it stands: "Growth Analyst and Sales · Working". */
  said: string;
  state: HandRowState;
  /** The work's own conversation, with its Bot. */
  opens: { channelId: string; agentId: string };
};

/** The row for a task, with each Bot from the person's list (`botOf`). */
export function handRowOf(
  task: Task,
  botOf: (id: string) => RowBot | undefined,
): HandRowShown {
  const lead = botOf(task.botId) ?? {
    id: task.botId,
    name: "Bot",
    seed: null,
    finish: null,
  };
  const other = task.with ?? task.agent ?? null;
  const partner = other
    ? (botOf(other.id) ?? {
        id: other.id,
        name: other.name,
        seed: null,
        finish: null,
      })
    : null;
  const state = handRowState(task);
  const names = partner ? `${lead.name} and ${partner.name}` : lead.name;
  return {
    title: task.title,
    lead,
    partner,
    said: `${names} · ${STATE_WORDS[state]}`,
    state,
    opens: { channelId: task.conversationId, agentId: task.botId },
  };
}

/**
 * The rows under one message, and whether its tool count goes. A Bot's message that took a job on
 * carries the job's row where it is the job's live mention (`shownWork`); a later mention moves the row
 * on. Its call alone, with no words, draws no count: the row under its words, or under this message,
 * says what the call did.
 */
export function handRowsUnder(
  message: Pick<ConversationMessage, "role" | "text">,
  tag: WorkTag | null,
  shown: ShownWork | undefined,
): { jobs: readonly string[]; noCount: boolean } {
  if (message.role !== "bot" || tag?.kind !== "ack")
    return { jobs: [], noCount: false };
  return { jobs: shown?.live ?? [], noCount: !message.text };
}
