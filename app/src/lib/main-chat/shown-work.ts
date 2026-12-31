import type { WorkTag } from "./work-tags";

/**
 * EACH PIECE OF WORK SHOWS ONCE.
 *
 * A Bot's main chat mentions a job many times: the acknowledgement when it starts, progress, the
 * question it asks, the result. Drawn as they came, the same job would carry a live link in four
 * places, stale "working on it" lines would stay after the result, and a question answered somewhere
 * else would still look open. So the transcript keeps the dialogue but shows each job's live state in
 * one place only:
 *
 * - only the latest mention of a job is a live link; every earlier mention is a quiet citation, or
 *   nothing at all;
 * - a progress line that a newer mention of the same job has replaced is hidden;
 * - a question that a newer mention replaced, and nobody answered, is hidden; one that was answered
 *   stays where it was, as history, without its controls;
 * - anything untagged is always shown, as it is: a missing tag never hides a message.
 *
 * The rules are the handoff's (its turn rendering and its main-chat replies); the facts come from the
 * server's tags (`work-tags.ts`) and the jobs' own state, never from the words.
 */

export type WorkEntry = {
  id: string;
  /** Who sent it: the person (or another person in the chat) or a Bot. */
  from: "person" | "bot";
  tag: WorkTag | null;
};

export type ShownWork = {
  /** Left out of the transcript. */
  hidden: boolean;
  /** Jobs this message links to live: open work, and this is its latest mention. */
  live: readonly string[];
  /** Jobs this message names only as a quiet citation. */
  cited: readonly string[];
  /** An answered question, kept as history: its words stay, its controls don't. */
  historic: boolean;
  /** Whether this message may carry its job's request inline (answer, approve). */
  controls: boolean;
};

const PLAIN: ShownWork = Object.freeze({
  hidden: false,
  live: [],
  cited: [],
  historic: false,
  controls: false,
});

const HIDDEN: ShownWork = Object.freeze({ ...PLAIN, hidden: true });

/**
 * How each message of a main chat shows its work, by message id.
 *
 * `isOpen(jobId)` says whether a job is open work: running and driven by its Bot, or waiting on the
 * person (a question, an approval, a pause, a failure). A job taken over by a person, saved for later,
 * archived or dismissed is not open: its earlier mentions stay citations even if it runs again.
 *
 * `isAnswered(requestId)` says whether a request was answered anywhere (its card, the dock, another
 * device, by the requests API). A person's scoped reply (a message tagged with the request) never
 * counts: it is a message to the job, and the request stays open until it is decided.
 */
export function shownWork(
  entries: readonly WorkEntry[],
  isOpen: (jobId: string) => boolean,
  isAnswered: (requestId: string) => boolean = () => false,
): Map<string, ShownWork> {
  /* The latest message about each job. */
  const latest = new Map<string, string>();
  /* Requests a person replied to in this chat (a scoped reply). A reply never decides the request:
   * it keeps the question in view, as what the person replied to, and nothing more. */
  const repliedTo = new Set<string>();
  for (const { id, from, tag } of entries) {
    if (!tag) continue;
    if (from === "person") {
      if (tag.requestId) repliedTo.add(tag.requestId);
      continue;
    }
    for (const job of tag.jobIds) latest.set(job, id);
  }
  const answered = (requestId: string | undefined) =>
    requestId !== undefined && isAnswered(requestId);
  const replied = (requestId: string | undefined) =>
    requestId !== undefined && repliedTo.has(requestId);

  const shown = new Map<string, ShownWork>();
  for (const { id, from, tag } of entries) {
    if (!tag?.kind || from === "person" || tag.jobIds.length === 0) {
      shown.set(id, PLAIN);
      continue;
    }
    const jobs = tag.jobIds;
    const current = jobs.filter((job) => latest.get(job) === id);
    const live = current.filter(isOpen);
    const cited = jobs.filter((job) => !live.includes(job));

    switch (tag.kind) {
      case "ack":
        // The words stay: they are what the Bot said it would do. Only the link moves on.
        shown.set(id, { ...PLAIN, live });
        break;
      case "progress":
        shown.set(id, current.length === 0 ? HIDDEN : { ...PLAIN, live });
        break;
      case "question": {
        const decided = answered(tag.requestId);
        /* Superseded, undecided and nobody replied to it: hidden (the dock holds what is still open).
         * Without a request id the answer can't be known, so it stays, as history, rather than risk
         * hiding something the person replied to. */
        if (
          current.length === 0 &&
          !decided &&
          !replied(tag.requestId) &&
          tag.requestId
        ) {
          shown.set(id, HIDDEN);
          break;
        }
        const historic = decided || current.length === 0;
        shown.set(id, {
          hidden: false,
          live,
          cited,
          historic,
          controls: !historic && live.length > 0,
        });
        break;
      }
      case "result":
        // A result is a source, never a live link: the work it reports is done.
        shown.set(id, { ...PLAIN, cited: jobs });
        break;
    }
  }
  return shown;
}

/** The ids `shownWork` leaves out, for the transcript to skip. */
export function hiddenIds(shown: ReadonlyMap<string, ShownWork>): Set<string> {
  const hidden = new Set<string>();
  for (const [id, work] of shown) if (work.hidden) hidden.add(id);
  return hidden;
}
