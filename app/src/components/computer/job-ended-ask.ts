import { createContext } from "react";
import type { JobEnd } from "@/lib/tasks/queries";

/**
 * HOW THIS CONVERSATION'S JOB ENDED, FOR EVERY STEP IN IT THAT ASKED THE PERSON AT THE BOT'S BROWSER.
 *
 * A Bot's request for the person to take over its browser (or to type a secret into it) is open while
 * its call has no answer and its computer still says it waits. A job can end with both still true: it
 * was taken over and handed back, and the Bot finished without the call ever getting its answer.
 * FOUND ON STAGING (1.5): the job read Done, and its subthread still said "needs you", with Control
 * computer and Cancel request, and "A browser task is paused in this conversation. Resume task".
 *
 * One rule now: once the job has ended, however it ended, no step of it asks anything. The server
 * withdraws the request with why (the computer reads it cancelled); the conversation's screen reads
 * the job's end from the job itself, so a tab that has not heard the computer yet, or a reload, draws
 * the same. Set by the conversation's screen from the job's state (`jobEnded`); null where the
 * conversation is not a job's, or its job is under way or held by the person.
 */
export const JobEndedHere = createContext<JobEnd | null>(null);

/** What a request the job's end closed says: a title, and a line on how the job ended. */
export function askClosedByJobEnd(end: JobEnd): {
  title: string;
  done: boolean;
  ending: "run_ended" | "stopped";
  detail: string;
} {
  switch (end) {
    case "done":
      return {
        title: "No longer needed",
        done: true,
        ending: "run_ended",
        detail: "The job is done.",
      };
    case "failed":
      return {
        title: "No longer needed",
        done: false,
        ending: "run_ended",
        detail: "The job couldn't finish.",
      };
    case "stopped":
      return {
        title: "No longer needed",
        done: false,
        ending: "stopped",
        detail: "You stopped the job.",
      };
    case "stopped_short":
      return {
        title: "No longer needed",
        done: false,
        ending: "stopped",
        detail: "OpenBot stopped the job.",
      };
  }
}
