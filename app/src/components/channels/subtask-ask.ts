import { createContext } from "react";

/**
 * The message a subtask's thread starts with, when the transcript draws a subtask's thread
 * (`SubtaskView`): what the Bot asked the subagent, drawn as sent from that Bot, as a task's brief
 * is (`SentFromBot`), and never as something the person typed.
 *
 * A context rather than a reading of the text: the words that frame a subagent's task are the
 * server's to change, and the view already knows which message it put there.
 */
export const SubtaskAskContext = createContext<{
  /** The id of the message that carries the task. */
  messageId: string;
  /** The Bot that asked, by name. */
  from: string;
} | null>(null);
