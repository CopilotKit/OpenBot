import { getConversationRun } from "@/lib/api/generated/conversations/conversations";
import { organizationId } from "@/lib/api/request";
import {
  BOT_ENGINE_UNAVAILABLE,
  stoppedReason,
  type TurnEnding,
} from "./stopped-turn";

/**
 * WHY A RUN THIS BROWSER NEVER HEARD END FAILED, as the conversation said it when it did.
 *
 * FOUND ON OPENBOT CLOUD, 22 DEC 2026. A model's provider refused each of a conversation's runs. Live,
 * the turn said why. Opened again on a slow link, the join ran past its deadline before it heard the
 * run's end, and the same turn said only "The Bot stopped before it finished", with Continue, which
 * sent the same conversation to be refused again.
 *
 * So wherever the server says a run failed and its end was not heard here, the server is asked why
 * (getConversationRun's `failure`), and the turn ends in those words, drawn as it was live: with
 * Continue only where the words ask for it, and the way to a Bot's key where its key was refused.
 *
 * Null when the server has no reason (a server from before it gave one, or a run it can't read
 * back): the caller then says the turn stopped part way, as before. `refused` when the server keeps
 * the turn as a refused one, which is drawn under its own message and not said again.
 */
export async function askRunFailure(
  conversationId: string,
  runId: string,
  read: (
    conversationId: string,
    runId: string,
    signal: AbortSignal,
  ) => Promise<{
    run: { failure?: { message: string; code: string | null } };
  }> = (id, run, signal) =>
    getConversationRun(organizationId(), id, run, { signal }),
): Promise<TurnEnding | "refused" | null> {
  try {
    const { run } = await read(
      conversationId,
      runId,
      AbortSignal.timeout(RUN_FAILURE_ANSWER_MS),
    );
    if (!run.failure) return null;
    const { message, code } = run.failure;
    if (code === BOT_ENGINE_UNAVAILABLE) return "refused";
    return {
      message: stoppedReason(message),
      ending: code === "declined" ? "declined" : "failed",
      // The refusal's kind where a model or its provider refused the run, else the event's own code.
      ...(code ? { code, refusalKind: code } : {}),
      ofRun: runId,
    };
  } catch {
    // Not answered: the turn still stopped, and is said to have.
    return null;
  }
}

/** How long the server is given to say why. It gives itself five seconds to read the reason back. */
const RUN_FAILURE_ANSWER_MS = 8_000;
