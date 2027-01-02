import type { ConversationMessage } from "./api/generated/model";
import { isMadeForTheModel } from "./shared-copy/app-note";
import { personsAnswer } from "./shared-copy/person-answer";
import {
  latestSteers,
  readTaskReport,
  supersededAcknowledgements,
  withoutOpenBotNotes,
} from "./shared-copy/tool-name";

/**
 * The messages a conversation shows: everything but `system`. A run records its system messages beside the reply
 * (the Bot's instructions and what it was told about its apps), and they are written for the model, not for the
 * person. The web app's chat shows none of them either (app/src/components/channels/chat-messages.ts keeps only
 * the person's words, the Bot's replies and activity).
 *
 * Nor one OpenBot made for the Bot's model in the person's role (a picture a step returned, a reminder), which the
 * server leaves out and one from before that may still send (`isMadeForTheModel`, shared/app-note.ts).
 *
 * A step's answer is shown without the notes OpenBot wrote onto it for the model (`withoutOpenBotNotes`,
 * shared/openbot-notes.ts), as the web app reads it (`toolResultText`): every reader of a stored step starts here, so
 * none of them reads a note as the answer. A message with no note is the same object.
 *
 * A job's Stop is one message, as on the web: its receipt ("I got your Stop…") gives way to its outcome once that is
 * said (`supersededAcknowledgements`, shared/orchestration.ts). What the person told a job in its thread is shown
 * once per job, at the latest thing they told it, where they said it (`latestSteers`, drawn as "You told it" by
 * `isSteerLine`). The messages are newest first, as the API answers.
 */
export function shownMessages(
  messages: readonly ConversationMessage[],
): ConversationMessage[] {
  // The rules read the conversation in the order it was said; the phone's messages are newest first.
  const said = messages.map((message) => message.id).reverse();
  const superseded = supersededAcknowledgements(said);
  const steers = latestSteers(said);
  return messages.flatMap((message) => {
    if (message.role === "system") return [];
    if (superseded.has(message.id)) return [];
    if (isSteerLine(message) && !steers.has(message.id)) return [];
    if (message.role === "person") {
      if (
        isMadeForTheModel({
          role: "user",
          id: message.id,
          content: message.text,
        })
      )
        return [];
      // An answer to a Bot's question shows only what the person said: the question it quotes and
      // the line naming a file they gave are for the Bot (shared/person-answer.ts). The file is drawn
      // from `files`; a server from before it served them names it only in that line, so a file
      // given alone then shows its name. The question it answers comes with it (`question`), so a
      // question of any length is cut exactly; without it, at the first blank line.
      const said = personsAnswer(message.id, message.text, message.question);
      if (!said) return [message];
      const text =
        said.words || (message.files?.length ? "" : (said.file?.name ?? ""));
      return [{ ...message, text }];
    }
    if (message.role !== "tool") return [message];
    const text = withoutOpenBotNotes(message.text);
    return [text === message.text ? message : { ...message, text }];
  });
}

/**
 * What the person told a job in its thread, said back in the chat that asked for it: their words, drawn as "You told
 * it", never as the Bot's (the web app's `TaskSteer`).
 */
export function isSteerLine(message: ConversationMessage): boolean {
  return (
    message.role === "bot" && readTaskReport(message.id)?.kind === "steer"
  );
}
