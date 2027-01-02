/**
 * A SUBTHREAD'S JOB, AS THE PHONE'S CONVERSATION READS IT, by the web app's rule (../shared-copy/job-end.ts, copied
 * from shared/job-end.ts): whether its Bot still drives, how it ended while that end stands, the strip's word, and where
 * each line it ended on sits among the messages. Drawn by ./job-ended.tsx and ../../app/conversation.tsx.
 *
 * FOUND ON 1.5: the phone never read the job, so a job the person stopped kept "{Bot} is driving" with Take over, and
 * its subthread ended on its last step with nothing saying how it ended. Reported on 1.5 too, on the web: once the
 * person wrote in the subthread again, the old end ("{Bot} · Stopped") stayed under the new exchange, and the line the
 * job ended on went from the history.
 */
import type { ConversationMessage, Task } from "../api/generated/model";
import { stoppedLabel } from "../routines";
import {
  endingPlaces,
  type JobEnd,
  jobEnded,
  jobEndings,
  jobEndStands,
  jobKeepsItsBotDriving,
  runStopSaid,
  type SaidLine,
  stoppedByYou,
  subthreadJob,
} from "../shared-copy/job-end";
import {
  JOB_COULD_NOT_FINISH_WORD,
  JOB_DONE_WORD,
  JOB_STOPPED_WORD,
} from "../shared-copy/job-end-words";

/** A subthread's job, as its screen reads it (`useMainChat`). */
export type SubthreadJob = {
  /** Its Bot still drives the subthread: the job is under way, or there is none. */
  driving: boolean;
  /** The person stopped it: the step their Stop cut off says stopped. */
  stoppedByYou: boolean;
  /** How it ended, while that is where the subthread stands; null once it moved on. */
  end: JobEnd | null;
  /** The strip's word for `end`. */
  label: string | null;
  /** The job's Bot, or the subthread's own before its job is read. */
  botId: string;
  /** Each line it ended on, oldest first, with the message it sits above (null: under the last thing said). */
  endings: readonly { text: string; at: string; before: string | null }[];
  /**
   * Whether a run stopped here, and not by the person's Stop on this screen, is said as stopped (`runStopSaid`): never
   * for a run a take over ended, with the job held or handed back.
   */
  runStopSaid: boolean;
};

/**
 * How a job ended, in a word or two, as the web app's strip says it (`jobEndedLabel`): the shared words, and one
 * OpenBot stopped says why ("Stopped at the step limit").
 */
export function jobEndWord(
  end: JobEnd,
  stopReason: string | null | undefined,
): string {
  switch (end) {
    case "done":
      return JOB_DONE_WORD;
    case "stopped":
      return JOB_STOPPED_WORD;
    case "stopped_short":
      return stoppedLabel(stopReason);
    case "failed":
      return JOB_COULD_NOT_FINISH_WORD;
  }
}

/**
 * The job of the subthread `conversationId`, from the person's tasks (undefined until read) and the messages read there
 * (newest first, as the API answers them). The same live and after a reload: read from the job's state and the messages'
 * own times. `takenOver`: the subthread was taken over since its job was handed out (its `run` above 0), or is now.
 */
export function readSubthreadJob(
  read: readonly Task[] | undefined,
  conversationId: string,
  messages: readonly ConversationMessage[],
  lead: string,
  takenOver = false,
): SubthreadJob {
  const tasks = read ?? [];
  const { latest } = subthreadJob(
    tasks.filter((task) => task.conversationId === conversationId),
  );
  // Oldest first, as the rules read them: everything said here, and when.
  const said: SaidLine[] = messages
    .filter(
      (message) =>
        message.role === "person" ||
        message.role === "bot" ||
        message.role === "tool",
    )
    .map((message) => ({
      id: message.id,
      person: message.role === "person",
      ...(message.createdAt ? { at: message.createdAt } : {}),
    }))
    .reverse();
  const endings = jobEndings(latest);
  const end = jobEndStands(latest, said) ? jobEnded(latest) : null;
  return {
    driving: jobKeepsItsBotDriving(latest),
    stoppedByYou: stoppedByYou(latest),
    end,
    label: end ? jobEndWord(end, latest?.stopReason) : null,
    botId: latest?.botId ?? lead,
    endings: endingPlaces(endings, said).map((before, at) => ({
      text: endings[at]?.text ?? "",
      at: endings[at]?.at ?? "",
      before,
    })),
    // Until the job is read, a subthread that was taken over says no stop, so a held job never flashes one.
    runStopSaid:
      read === undefined ? !takenOver : runStopSaid(latest, takenOver),
  };
}

/**
 * The rows read, newest first (as an inverted list draws them), with a row for each line the job ended on at its
 * moment: above the row holding the message that came after it (`holds`), or in front of them all when nothing read
 * has come since. One whose message is not read yet (an older page) waits for it.
 */
export function placeEndings<Row>(
  read: readonly Row[],
  endings: SubthreadJob["endings"],
  holds: (row: Row, messageId: string) => boolean,
  rowOf: (ending: SubthreadJob["endings"][number], index: number) => Row,
): readonly Row[] {
  if (endings.length === 0) return read;
  const out = [...read];
  const atEnd: Row[] = [];
  endings.forEach((ending, index) => {
    const row = rowOf(ending, index);
    const before = ending.before;
    if (before === null) {
      atEnd.unshift(row);
      return;
    }
    const at = out.findIndex((one) => holds(one, before));
    if (at !== -1) out.splice(at + 1, 0, row);
  });
  return [...atEnd, ...out];
}
